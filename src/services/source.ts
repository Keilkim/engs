import { supabase, uploadStorageObject } from './supabase';
import type { Source, OcrData, YouTubeData, CaptionsData, CaptionSegment } from '../types';
import { apiFetch } from './apiFetch';
import { readBlobAsDataURL } from '../utils/abort';
import { createCaptionCache } from './captionCache';
import { classifyMediaUrl } from '../lib/mediaUrl.js';
import { captureSessionScope, assertSessionScope, subscribeSessionScope } from './sessionScope';
import { noteSourceChange, noteSourceCreated, noteSourceDeleted } from './homeCache';
import { SEARCH_TEXT_COLUMNS } from '../utils/searchIndex.js';

const STORAGE_BUCKET = 'sources';
type SessionScope = Awaited<ReturnType<typeof captureSessionScope>>;

/**
 * Resolve the current user's id from the locally cached session (no network round-trip).
 * Throws a user-facing auth error when the session is missing/expired so callers can
 * surface a "please sign in again" message instead of a raw TypeError.
 */
export async function requireUserId(): Promise<string> {
  const { data: { session }, error } = await supabase.auth.getSession();
  if (error) throw error;
  const userId = session?.user?.id;
  if (!userId) {
    throw new Error('로그인이 만료되었습니다. 다시 로그인한 후 시도해 주세요.');
  }
  return userId;
}

/**
 * Extract the storage object path from a public URL so it can be removed later.
 * Returns null when the URL is not a Supabase public-object URL for this bucket
 * (e.g. YouTube thumbnails or raw web URLs stored in file_path for other source types).
 */
export function storagePathFromPublicUrl(
  fileUrl: string | null | undefined,
  bucket = STORAGE_BUCKET
): string | null {
  if (!fileUrl) return null;
  try {
    const url = new URL(fileUrl);
    const { data: { publicUrl } } = supabase.storage.from(bucket).getPublicUrl('');
    const root = new URL(publicUrl);
    if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname)) return null;
    const path = decodeURIComponent(url.pathname.slice(root.pathname.length));
    if (!path || path.split('/').some(part => !part || part === '.' || part === '..')) return null;
    return path;
  } catch {
    return null;
  }
}

// The API caps every response (1000 rows by default), so one unbounded select silently
// drops whatever falls past it. List reads go in stable pages until a short page arrives.
const LIST_PAGE = 500;

async function readAllRows<T>(query: () => any): Promise<T[]> {
  const rows: T[] = [];
  for (let offset = 0; ; offset += LIST_PAGE) {
    const { data, error } = await query().range(offset, offset + LIST_PAGE - 1);
    if (error) throw error;
    rows.push(...((data || []) as T[]));
    if (!data || data.length < LIST_PAGE) return rows;
  }
}

/**
 * One row of the library list: text only. Previews come separately and only for
 * the rows a screen has not cached (getSourceThumbnails), so listing never pulls
 * an inline image. file_path lets the grid recognise video links (e.g. Instagram
 * posts saved as 'url'); video_id gives a YouTube card its still without a read.
 */
export interface SourceListRow {
  id: number;
  title: string;
  type: Source['type'];
  pinned: boolean;
  created_at: string;
  last_accessed: string | null;
  file_path: string | null;
  video_id: string | null;
  /** Present only when the list was read with `withThumbnails`. */
  thumbnail?: string | null;
}

export const SOURCE_LIST_COLUMNS = 'id, title, type, pinned, created_at, last_accessed, file_path, video_id:youtube_data->>video_id';

// Older manual bookmarks predate stored lengths. Normally the scalar metadata
// provides the length without transferring any page images, OCR words or captions.
export async function getBookmarkDimensions(sourceId: string | number, kind: string, rememberedPages?: number) {
  const scope = await captureSessionScope();
  const { data, error } = await supabase.from('sources')
    .select('duration:youtube_data->>duration, page_count:ocr_data->>sourcePageCount, last_page:ocr_data->pages->-1->>pageIndex')
    .eq('id', sourceId).eq('user_id', scope.userId).abortSignal(scope.signal).maybeSingle();
  assertSessionScope(scope);
  if (error) throw error;
  const row = data as { duration?: string, page_count?: string, last_page?: string } | null;
  let pages = Number(row?.page_count) || (row?.last_page != null ? Number(row.last_page) + 1 : rememberedPages);
  if (data && kind === 'document' && pages == null) {
    // Pre-OCR imports stored their only page count in the serialized page array.
    // A null array is the viewer's single-image format (including URL screenshots).
    const legacy = await supabase.from('sources').select('pages')
      .eq('id', sourceId).eq('user_id', scope.userId).abortSignal(scope.signal).maybeSingle();
    assertSessionScope(scope);
    if (legacy.error) throw legacy.error;
    if (legacy.data) {
      const images = legacy.data.pages == null ? [] : JSON.parse(legacy.data.pages);
      if (Array.isArray(images)) pages = Math.max(1, images.length);
    }
  }
  return { pages, duration: Number(row?.duration) || undefined };
}

// Home and the discovery shelf ask for the list at the same moment; one request serves both.
let listing: { userId: string; withThumbnails: boolean; promise: Promise<SourceListRow[]> } | null = null;

/**
 * `withThumbnails` also reads the thumbnail column. Only callers that know no inline
 * previews are left (Home, once its backfill has finished) ask for it, so the list
 * never pulls an inline image. A request already in flight is shared when it carries
 * at least what the caller needs.
 */
export async function getSources({ withThumbnails = false }: { withThumbnails?: boolean } = {}): Promise<SourceListRow[]> {
  const scope = await captureSessionScope();
  assertSessionScope(scope);
  if (listing?.userId === scope.userId && (listing.withThumbnails || !withThumbnails)) return listing.promise;
  const request = {
    userId: scope.userId,
    withThumbnails,
    promise: readAllRows<SourceListRow>(() => supabase
      .from('sources')
      .select(withThumbnails ? `${SOURCE_LIST_COLUMNS}, thumbnail` : SOURCE_LIST_COLUMNS)
      .eq('user_id', scope.userId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .abortSignal(scope.signal))
      .then(rows => { assertSessionScope(scope); return rows; }),
  };
  listing = request;
  request.promise.then(
    () => { if (listing === request) listing = null; },
    () => { if (listing === request) listing = null; },
  );
  return request.promise;
}

// After a write, a list read already in flight may predate it: the next caller
// starts a new one instead of sharing it.
function dropListing() {
  listing = null;
}

const THUMBNAIL_BATCH = 50;

/**
 * Card previews for the given ids, by id: the stored thumbnail, else (rows saved
 * before thumbnails were files) the inline screenshot, else null. Ids that no
 * longer exist are absent from the result.
 */
export async function getSourceThumbnails(ids: Array<string | number>): Promise<Record<string, string | null>> {
  const wanted = [...new Set(ids.map(String))];
  if (wanted.length > THUMBNAIL_BATCH) throw new Error(`At most ${THUMBNAIL_BATCH} previews per request`);
  if (!wanted.length) return {};
  const scope = await captureSessionScope();
  assertSessionScope(scope);
  const read = async (columns: string, list: string[]) => {
    const { data, error } = await supabase.from('sources').select(columns)
      .eq('user_id', scope.userId).in('id', list).abortSignal(scope.signal);
    assertSessionScope(scope);
    if (error) throw error;
    return (data || []) as unknown as Array<Record<string, any>>;
  };
  const found: Record<string, string | null> = {};
  const missing: string[] = [];
  for (const row of await read('id, thumbnail', wanted)) {
    if (row.thumbnail) found[String(row.id)] = row.thumbnail;
    else missing.push(String(row.id));
  }
  if (missing.length) {
    for (const row of await read('id, screenshot', missing)) found[String(row.id)] = row.screenshot || null;
  }
  return found;
}

// Build the set of discovery candidate-ids the user ALREADY has in their library,
// so the discovery shelf never recommends something already saved. Keys match the
// discover-core candidateId() format: yt:<video_id>, web:<hash>, pdf:<hash>.
export async function getSavedExternalKeys(sources?: SourceListRow[]): Promise<Set<string>> {
  const { candidateId } = await import('../lib/discover-core/rank');
  const data = sources ?? await getSources();

  const keys = new Set<string>();
  for (const row of data) {
    if (row.type === 'youtube') {
      const vid = row.video_id;
      if (vid) keys.add(candidateId({ kind: 'youtube', videoId: vid }));
      continue;
    }
    const fp = row.file_path;
    if (!fp || !/^https?:\/\//i.test(fp)) continue; // only external URLs can collide with candidates
    // A video saved as a page (legacy screenshot) is still that video for dedup.
    const media = classifyMediaUrl(fp);
    if (media?.provider === 'youtube') keys.add(candidateId({ kind: 'youtube', videoId: media.id }));
    else if (row.type === 'pdf') keys.add(candidateId({ kind: 'pdf', url: fp }));
    else keys.add(candidateId({ kind: 'web', url: fp })); // url / screenshot
  }
  return keys;
}

// Skip page images, OCR and thumbnails for video links (including legacy screenshots).
export const VIDEO_SOURCE_COLUMNS = 'id, title, type, file_path, youtube_data, captions_data';

export async function getSource(id: string, columns = '*', signal?: AbortSignal): Promise<Source> {
  signal?.throwIfAborted();
  const warm = takeWarmSource(id, columns);
  if (warm) {
    const cancel = () => warm.controller.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    const row = await warm.promise.catch(() => null).finally(() => signal?.removeEventListener('abort', cancel));
    signal?.throwIfAborted();
    if (row) return row;
  }
  const query = supabase.from('sources').select(columns).eq('id', id);
  if (signal) query.abortSignal(signal);
  const { data, error } = await query.single();

  if (error) throw error;
  return data as unknown as Source;
}

// Opening a source starts reading it on press, so the viewer's own read (a moment
// later, after navigation and its code load) finds the row already on its way.
// Only the latest press can become the next navigation. A cancelled press
// must not retain a multi-megabyte row for the lifetime of the tab.
const WARM_SOURCE_MS = 15_000;
let warmSource: {
  key: string; columns: string; at: number; promise: Promise<Source>;
  controller: AbortController; timer: ReturnType<typeof setTimeout>;
} | null = null;

function takeWarmSource(id: string | number, columns: string) {
  const entry = warmSource;
  if (!entry || entry.key !== String(id)) return null;
  clearTimeout(entry.timer);
  warmSource = null;
  if (Date.now() - entry.at < WARM_SOURCE_MS && (entry.columns === '*' || entry.columns === columns)) return entry;
  entry.controller.abort();
  return null;
}

function dropWarmSource(id?: string | number) {
  if (!warmSource || (id != null && warmSource.key !== String(id))) return;
  clearTimeout(warmSource.timer);
  warmSource.controller.abort();
  warmSource = null;
}

export function prefetchSource(id: string | number, columns = '*'): void {
  const key = String(id);
  if (warmSource?.key === key && warmSource.columns === columns && Date.now() - warmSource.at < WARM_SOURCE_MS) return;
  dropWarmSource();
  const controller = new AbortController();
  const warm = {
    key, columns, controller,
    at: Date.now(),
    timer: setTimeout(() => dropWarmSource(key), WARM_SOURCE_MS),
    promise: (async () => {
      const scope = await captureSessionScope();
      controller.signal.throwIfAborted();
      const { data, error } = await supabase.from('sources').select(columns)
        .eq('id', key).eq('user_id', scope.userId).abortSignal(AbortSignal.any([scope.signal, controller.signal])).single();
      assertSessionScope(scope);
      if (error) throw error;
      return data as unknown as Source;
    })(),
  };
  warm.promise.catch(() => { if (warmSource === warm) dropWarmSource(); });
  warmSource = warm;
}

/**
 * Best-effort "last opened" stamp for Home's 이어서 학습하기 card. Writes one column
 * and asks for nothing back; never throws, so a failed stamp can't disturb a viewer.
 */
export async function touchSource(id: string | number): Promise<void> {
  try {
    const scope = await captureSessionScope();
    assertSessionScope(scope);
    const lastAccessed = new Date().toISOString();
    const { error } = await supabase
      .from('sources')
      .update({ last_accessed: lastAccessed })
      .eq('id', id)
      .eq('user_id', scope.userId)
      .abortSignal(scope.signal);
    if (error) throw error;
    dropListing();
    noteSourceChange(scope.userId, id, { last_accessed: lastAccessed });
  } catch (err) {
    console.warn('[source] last_accessed update failed:', err);
  }
}

// Captions can be large (word-level Whisper timings for the whole video), so the
// review list query deliberately omits them. When a review card needs the exact
// sentence boundaries for scene playback we fetch just this one column, once per
// source, with bounded retention within the current authenticated session.
const captionsCache = createCaptionCache();
const captionLoads = new Map<string, { promise: Promise<CaptionsData | null> | null }>();

export function clearSourceCaptionsCache() {
  captionsCache.clear();
  captionLoads.clear();
  dropWarmSource();
  listing = null;
}

function invalidateSourceCaptions(id: string | number) {
  captionsCache.delete(String(id));
  captionLoads.delete(String(id));
  dropWarmSource(id);
}

subscribeSessionScope(clearSourceCaptionsCache);

// Re-imports can use the learner's own timed captions even if YouTube is unavailable.
export async function getSavedYouTubeCaptions(videoId: string, lang = 'en') {
  const scope = await captureSessionScope();
  const { data, error } = await supabase.from('sources')
    .select('captions_data, youtube_data')
    .eq('user_id', scope.userId).eq('type', 'youtube').eq('youtube_data->>video_id', videoId)
    .eq('captions_data->>language', lang).not('captions_data->segments->0', 'is', null)
    .order('id', { ascending: false }).limit(1)
    .abortSignal(AbortSignal.any([scope.signal, AbortSignal.timeout(2500)])).maybeSingle();
  assertSessionScope(scope);
  if (error || !data?.captions_data?.segments?.length) return null;
  const { originalSegments: _bookmarkedRows, ...currentCaptions } = data.captions_data;
  return {
    ...currentCaptions,
    durationSec: data.youtube_data?.duration || currentCaptions.duration || 0,
    channelId: data.youtube_data?.channel_id || null,
  };
}

export async function getSourceCaptions(id: string | number): Promise<CaptionsData | null> {
  const scope = await captureSessionScope();
  assertSessionScope(scope);
  const key = String(id);
  const cached = captionsCache.get(key);
  if (cached !== undefined) return cached;
  const pending = captionLoads.get(key);
  if (pending) return pending.promise!;
  const request = { promise: null as Promise<CaptionsData | null> | null };
  captionLoads.set(key, request);
  request.promise = (async () => {
    try {
      const { data, error } = await supabase
        .from('sources')
        .select('captions_data')
        .eq('id', id)
        .eq('user_id', scope.userId)
        .abortSignal(scope.signal)
        .single();
      assertSessionScope(scope);
      if (captionLoads.get(key) !== request) throw new DOMException('Captions changed', 'AbortError');
      if (error) throw error;
      const captions = (data?.captions_data ?? null) as CaptionsData | null;
      captionsCache.set(key, captions);
      return captions;
    } finally {
      if (captionLoads.get(key) === request) captionLoads.delete(key);
    }
  })();
  return request.promise;
}

/**
 * Attach Whisper word-level timings to a source NON-destructively: the original
 * `captions_data.segments` array is left byte-identical (so legacy annotations
 * that index it stay valid), and the word data lands in an additive `whisper`
 * block. Also invalidates the session `captionsCache` so review scene-playback,
 * which reads the stored column via getSourceCaptions(), stays coherent.
 */
export async function attachWhisperTimings(
  id: string | number,
  current: CaptionsData | null,
  result: { segments: CaptionSegment[]; language: string; duration?: number }
): Promise<Source> {
  const base: CaptionsData = current || { segments: [], language: result.language, source: 'youtube' };
  const merged: CaptionsData = {
    ...base,
    whisper: {
      version: 1,
      createdAt: new Date().toISOString(),
      model: 'whisper-1',
      language: result.language,
      duration: result.duration ?? null,
      segments: result.segments,
    },
  };
  // The YouTube viewer replaces its source with this row, so ask for all of it.
  const row = await updateSource(String(id), { captions_data: merged }, undefined, '*', base);
  return row;
}

interface CreateSourceInput {
  captions_data?: CaptionsData | null;
  title: string;
  type: string;
  file_path: string;
  // Card preview: a Storage URL (uploadThumbnail), or a small inline image when that upload failed.
  thumbnail?: string | null;
  screenshot?: string | null;
  pages?: string | null;
  ocr_data?: OcrData | null;
  content?: string | null;
  // When added from the discovery shelf, mark provenance so we can later measure
  // (privately, via DB) whether discovery actually feeds the decode loop.
  to_read?: boolean;
}

// Returns only the new id: echoing the inserted row back would re-download every
// inline page image right after uploading it.
export async function createSource(source: CreateSourceInput, sessionScope?: SessionScope): Promise<Pick<Source, 'id'>> {
  const scope = sessionScope || await captureSessionScope();
  assertSessionScope(scope);
  const userId = scope.userId;

  const { data, error } = await supabase
    .from('sources')
    .insert({
      ...source,
      user_id: userId,
    })
    .select('id')
    .single();

  if (error) {
    console.error('[DB] Error creating source:', error);
    throw error;
  }
  dropListing();
  noteSourceCreated();
  return data as Pick<Source, 'id'>;
}

export async function deleteSource(id: string, sessionScope?: SessionScope): Promise<void> {
  const scope = sessionScope || await captureSessionScope();
  assertSessionScope(scope);
  invalidateSourceCaptions(id);
  const { data: row, error: lookupError } = await supabase
    .from('sources')
    .select('type, file_path, thumbnail')
    .eq('id', id)
    .eq('user_id', scope.userId)
    .maybeSingle();
  assertSessionScope(scope);
  if (lookupError) throw lookupError;
  if (!row) {
    dropListing();
    noteSourceDeleted(scope.userId, id);
    return;
  }

  // Keep the row/paths available for a retry if Storage fails. Once removed, the
  // inline pages remain usable until the database deletion completes.
  const paths = sourceStoragePaths(row, scope.userId);
  if (paths.length) await removeUploadedFiles(paths, STORAGE_BUCKET, scope);
  assertSessionScope(scope);

  // Remove chat logs tied to this source. chat_logs.source_id is ON DELETE SET NULL,
  // so without this they would linger as orphaned rows in the general chat history.
  const { error: chatError } = await supabase.from('chat_logs').delete()
    .eq('source_id', id).eq('user_id', scope.userId);
  assertSessionScope(scope);
  if (chatError) throw chatError;

  const { error } = await supabase
    .from('sources')
    .delete()
    .eq('id', id)
    .eq('user_id', scope.userId);

  assertSessionScope(scope);
  if (error) throw error;
  invalidateSourceCaptions(id);
  dropListing();
  noteSourceDeleted(scope.userId, id);
}

/**
 * The Storage objects a source row owns: its uploaded file (pdf/image only; other
 * types keep an external link in file_path) and its card thumbnail. Only paths in
 * this account's own folder qualify, so a foreign or lookalike URL is never sent
 * to remove().
 */
export function sourceStoragePaths(
  row: { type?: string | null; file_path?: string | null; thumbnail?: string | null },
  userId: string
): string[] {
  const own = (path: string | null) => (path && path.startsWith(`${userId}/`) ? path : null);
  const file = row.type === 'pdf' || row.type === 'image' ? storagePathFromPublicUrl(row.file_path) : null;
  const thumbnail = own(storagePathFromPublicUrl(row.thumbnail));
  return [...new Set([file, thumbnail].filter((path): path is string => !!path))];
}

// `columns` is what the caller reads back (default just the id): a pin toggle must
// not download the row's pages, OCR and captions.
export async function updateSource(id: string, updates: Partial<Source>, signal?: AbortSignal, columns = 'id', expectedCaptions?: CaptionsData) {
  const scope = await captureSessionScope();
  signal?.throwIfAborted();
  assertSessionScope(scope);
  const abortSignal = signal ? AbortSignal.any([signal, scope.signal]) : scope.signal;
  // A replaced card thumbnail is a file of its own: note which one it was, so it does
  // not stay behind in Storage once the row points at the new one (any caller: a
  // recovered web capture, a re-made preview).
  let previousThumbnail: string | null = null;
  if ('thumbnail' in updates) {
    const { data: before } = await supabase
      .from('sources')
      .select('thumbnail')
      .eq('id', id)
      .eq('user_id', scope.userId)
      .abortSignal(abortSignal)
      .maybeSingle();
    signal?.throwIfAborted();
    assertSessionScope(scope);
    previousThumbnail = (before as { thumbnail?: string | null } | null)?.thumbnail ?? null;
  }
  invalidateSourceCaptions(id);
  let query = supabase.from('sources').update(updates).eq('id', id).eq('user_id', scope.userId);
  if (expectedCaptions) {
    // A repair and a word-timing upgrade can finish in different tabs.
    const version = expectedCaptions.timingVersion;
    query = version == null ? query.is('captions_data->>timingVersion', null) : query.eq('captions_data->>timingVersion', String(version));
    const upgradedAt = expectedCaptions.whisper?.createdAt;
    query = upgradedAt ? query.eq('captions_data->whisper->>createdAt', upgradedAt) : query.is('captions_data->whisper->>createdAt', null);
  }
  const { data, error } = await query
    .select(columns)
    .abortSignal(abortSignal)
    .single();

  signal?.throwIfAborted();
  assertSessionScope(scope);
  if (expectedCaptions && error?.code === 'PGRST116') throw new Error('저장된 자막이 변경됐어요. 영상을 다시 열어 주세요.');
  if (error) throw error;
  invalidateSourceCaptions(id);
  dropListing();
  noteSourceChange(scope.userId, id, updates);
  // New text to search by (recognised pages, a transcript, a recovered capture):
  // the search index catches up in the background. Unchanged text costs nothing
  // there (same content hash), and a failure only waits for Home's back-fill.
  if (SEARCH_TEXT_COLUMNS.some(column => column in updates)) {
    import('./search').then(search => search.refreshSourceIndex(id)).catch(() => {});
  }
  const replaced = previousThumbnail !== updates.thumbnail ? storagePathFromPublicUrl(previousThumbnail) : null;
  // Only a file in this account's thumbnail folder: a row's uploaded image itself is never removed here.
  if (replaced && replaced.startsWith(`${scope.userId}/thumbnails/`)) {
    removeUploadedFile(replaced, STORAGE_BUCKET, scope).catch(() => {});
  }
  return data as unknown as Source;
}

export async function removeUploadedFile(path: string, bucket = STORAGE_BUCKET, sessionScope?: SessionScope) {
  await removeUploadedFiles([path], bucket, sessionScope);
}

async function removeUploadedFiles(paths: string[], bucket = STORAGE_BUCKET, sessionScope?: SessionScope) {
  const scope = sessionScope || await captureSessionScope();
  assertSessionScope(scope);
  const { error } = await supabase.storage.from(bucket).remove(paths);
  assertSessionScope(scope);
  if (error) throw error;
}

const USER_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const THUMBNAIL_EXT: Record<string, string> = { 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/png': 'png' };

/**
 * Where a card thumbnail lives: inside the account's own folder (the Storage
 * policies only accept a first folder equal to auth.uid()), in a subfolder so
 * thumbnails never mix with uploaded documents, under a name nobody can guess.
 */
export function thumbnailStoragePath(userId: string, contentType: string, now = Date.now(), nonce: string = crypto.randomUUID()): string {
  if (!USER_ID_RE.test(userId)) throw new Error('Invalid account ID');
  const ext = THUMBNAIL_EXT[contentType];
  if (!ext) throw new Error('Unsupported thumbnail type');
  if (!/^[\w-]+$/.test(nonce)) throw new Error('Invalid thumbnail name');
  return `${userId}/thumbnails/${now}-${nonce}.${ext}`;
}

/** Upload a card thumbnail; returns its Storage path and public URL. */
export async function uploadThumbnail(blob: Blob, signal?: AbortSignal, sessionScope?: SessionScope) {
  const scope = sessionScope || await captureSessionScope();
  assertSessionScope(scope);
  const path = thumbnailStoragePath(scope.userId, blob.type);
  const file = new File([blob], path.split('/').pop()!, { type: blob.type });
  const combined = signal ? AbortSignal.any([signal, scope.signal]) : scope.signal;
  try {
    // Thumbnail paths are unique and never overwritten, so they can be cached for a year.
    await uploadStorageObject(STORAGE_BUCKET, path, file, combined, scope.userId, 31536000);
    combined.throwIfAborted();
  } catch (error) {
    // The server may have stored it just before the connection closed; never keep a stray copy.
    await removeUploadedFile(path, STORAGE_BUCKET, scope).catch(() => {});
    throw error;
  }
  const { data: { publicUrl } } = supabase.storage.from(STORAGE_BUCKET).getPublicUrl(path);
  return { path, url: publicUrl };
}

// ---- Legacy preview backfill (rows whose card image is still inline) ----

/**
 * Ids of rows whose preview is still an inline image: a data-URL thumbnail, or no
 * thumbnail but an inline screenshot. Reads ids only (the filters run in the
 * database), newest first.
 */
export async function findLegacyThumbnailIds(limit = 20): Promise<string[]> {
  const scope = await captureSessionScope();
  assertSessionScope(scope);
  const base = () => supabase.from('sources').select('id').eq('user_id', scope.userId)
    .order('id', { ascending: false }).limit(limit).abortSignal(scope.signal);
  const [inlineThumbs, inlineScreens] = await Promise.all([
    base().like('thumbnail', 'data:%'),
    base().is('thumbnail', null).like('screenshot', 'data:%'),
  ]);
  assertSessionScope(scope);
  if (inlineThumbs.error) throw inlineThumbs.error;
  if (inlineScreens.error) throw inlineScreens.error;
  const ids = [...(inlineThumbs.data || []), ...(inlineScreens.data || [])].map(row => String(row.id));
  return [...new Set(ids)].sort((a, b) => Number(b) - Number(a)).slice(0, limit);
}

/** The one inline image a legacy row's card shows, read column by column. */
export async function readLegacyPreview(id: string | number): Promise<{ from: 'thumbnail' | 'screenshot'; image: string } | null> {
  const scope = await captureSessionScope();
  const one = async (column: 'thumbnail' | 'screenshot') => {
    const { data, error } = await supabase.from('sources').select(column)
      .eq('id', id).eq('user_id', scope.userId).abortSignal(scope.signal).maybeSingle();
    assertSessionScope(scope);
    if (error) throw error;
    return (data as Record<string, string | null> | null)?.[column] ?? null;
  };
  const thumbnail = await one('thumbnail');
  if (thumbnail) return /^data:image\//i.test(thumbnail) ? { from: 'thumbnail', image: thumbnail } : null;
  const screenshot = await one('screenshot');
  return screenshot && /^data:image\//i.test(screenshot) ? { from: 'screenshot', image: screenshot } : null;
}

/**
 * Upload a downscaled preview and point the row at it, only if the row still
 * shows the inline image it was made from (compare-and-set: another device may
 * have replaced it meanwhile). Returns the URL, or null when the row moved on;
 * the uploaded file never outlives a write that did not land.
 */
export async function replaceLegacyThumbnail(id: string | number, from: 'thumbnail' | 'screenshot', blob: Blob, signal?: AbortSignal) {
  const scope = await captureSessionScope();
  assertSessionScope(scope);
  const uploaded = await uploadThumbnail(blob, signal, scope);
  let landed = false;
  try {
    let query = supabase.from('sources').update({ thumbnail: uploaded.url })
      .eq('id', id).eq('user_id', scope.userId);
    query = from === 'thumbnail' ? query.like('thumbnail', 'data:%') : query.is('thumbnail', null);
    const { data, error } = await query.select('id').abortSignal(scope.signal).maybeSingle();
    assertSessionScope(scope);
    if (error) throw error;
    landed = !!data;
  } finally {
    if (!landed) await removeUploadedFile(uploaded.path, STORAGE_BUCKET, scope).catch(() => {});
  }
  if (!landed) return null;
  invalidateSourceCaptions(id);
  noteSourceChange(scope.userId, id, { thumbnail: uploaded.url });
  return uploaded.url;
}

export async function uploadFile(file: File, bucket = STORAGE_BUCKET, signal?: AbortSignal, sessionScope?: SessionScope) {
  const scope = sessionScope || await captureSessionScope();
  assertSessionScope(scope);
  const userId = scope.userId;
  signal = signal ? AbortSignal.any([signal, scope.signal]) : scope.signal;
  signal?.throwIfAborted();
  const fileExt = file.name.split('.').pop();
  // Per-user folder + timestamp + random suffix: avoids enumeration and collisions
  // when two uploads land in the same millisecond. Bucket stays public (getPublicUrl works).
  const filePath = `${userId}/${Date.now()}-${crypto.randomUUID()}.${fileExt}`;

  try {
    await uploadStorageObject(bucket, filePath, file, signal, userId);
    signal?.throwIfAborted();
  } catch (error) {
    // The server may have accepted the object just before the connection closed.
    // Cleanup uses a fresh request, never the cancelled upload signal.
    try {
      assertSessionScope(scope);
      await removeUploadedFile(filePath, bucket, scope);
    } catch {
      throw new Error('업로드를 중단했지만 남은 파일을 정리하지 못했어요. 연결을 확인해 주세요.');
    }
    throw error;
  }

  const { data: { publicUrl } } = supabase.storage
    .from(bucket)
    .getPublicUrl(filePath);

  return { path: filePath, url: publicUrl };
}

interface CreateYouTubeSourceInput {
  title: string;
  youtubeData: YouTubeData;
  captionsData: CaptionsData | null;
  // When the add originated from the Home "next to decode" shelf, mark the source
  // so we can later tell (privately, via DB) whether the shelf actually feeds the
  // decode loop — the real success metric, not clicks.
  toRead?: boolean;
}

export async function createYouTubeSource({ title, youtubeData, captionsData, toRead = false }: CreateYouTubeSourceInput, sessionScope?: SessionScope): Promise<Pick<Source, 'id'>> {
  const scope = sessionScope || await captureSessionScope();
  assertSessionScope(scope);
  const userId = scope.userId;

  console.log('[DB] Creating YouTube source:', {
    videoId: youtubeData.video_id,
    segmentsCount: captionsData?.segments?.length || 0,
    captionSource: youtubeData.caption_source,
  });

  const { data, error } = await supabase
    .from('sources')
    .insert({
      title: title || 'YouTube Video',
      type: 'youtube',
      screenshot: youtubeData.thumbnail_url,
      youtube_data: youtubeData,
      captions_data: captionsData,
      source_language: 'en',
      to_read: toRead,
      user_id: userId,
    })
    .select('id')
    .single();

  if (error) {
    console.error('[DB] Error creating YouTube source:', error);
    throw error;
  }
  dropListing();
  noteSourceCreated();
  return data as Pick<Source, 'id'>;
}

export interface YouTubeSourceMeta {
  id: number;
  youtube_data: YouTubeData | null;
  pinned: boolean;
}

// Light query for the Home shelf: the main getSources() list deliberately omits
// youtube_data, but the shelf needs each source's channel + video_id + pin state.
export async function getYouTubeSourceMeta(): Promise<YouTubeSourceMeta[]> {
  return readAllRows<YouTubeSourceMeta>(() => supabase
    .from('sources')
    .select('id, youtube_data, pinned')
    .eq('type', 'youtube')
    .order('id', { ascending: true }));
}

// Merge a resolved channel_id (and duration) into a source's youtube_data WITHOUT
// clobbering the rest of the JSONB object — spread the existing object, never
// replace it blind. Best-effort backfill so the shelf stops re-resolving this video.
export async function backfillYoutubeChannelId(
  id: number,
  currentYoutubeData: YouTubeData | null,
  channelId: string,
  duration?: number | null
): Promise<void> {
  const merged = { ...(currentYoutubeData || {}), channel_id: channelId } as YouTubeData;
  if (duration && !merged.duration) merged.duration = duration;
  await updateSource(String(id), { youtube_data: merged });
}

export async function captureWebpageScreenshot(url: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  // Call server-side API route (keeps APIFlash key secure)
  const response = await apiFetch('/api/screenshot', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
    signal,
  });

  if (!response.ok) {
    // Quota and "this is a video" refusals carry a message meant for the user.
    const body = await response.json().catch(() => ({}));
    const told = (response.status === 422 || response.status === 429) && body.error;
    throw new Error(told || '웹페이지를 캡처하지 못했어요. 잠시 후 다시 시도해 주세요.');
  }

  const data = await response.json();

  // Download the screenshot image and convert to base64
  const imgResponse = await fetch(data.imageUrl, { signal });
  if (!imgResponse.ok) {
    throw new Error('웹페이지 이미지를 내려받지 못했어요. 다시 시도해 주세요.');
  }
  const blob = await imgResponse.blob();
  if (!blob.type.startsWith('image/') || blob.size === 0) {
    throw new Error('웹페이지 캡처 결과가 올바른 이미지가 아니에요. 다시 시도해 주세요.');
  }
  const base64 = await readBlobAsDataURL(blob, signal);

  return { image: base64, title: url };
}
