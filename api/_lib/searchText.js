// Library search: the text a source is searched by, cut into chunks to embed,
// plus the search terms and the auto-title rule. Pure functions (no I/O), shared
// by api/index-source.js and api/search.js and unit-tested in
// src/services/ai/sourceSearchIndex.test.mjs.

import { createHash } from 'node:crypto';
import { inferLemma } from '../../src/utils/lemma.js';
import { SEARCH_INDEX_VERSION, SEARCH_MAX_QUERY_LENGTH } from '../../src/utils/searchIndex.js';

// A chunk is about this long; long sources get longer chunks (up to the max) so
// the capped number of chunks still covers the whole text.
export const CHUNK_TARGET = 1000;
export const CHUNK_MAX = 3000;
export const MAX_CHUNKS = 60;
// Bump (in src/utils/searchIndex.js) when extraction, chunking or the embedding
// model changes: it is written to source_search_meta.index_version, and Home's
// back-fill re-indexes every source below it, once.
export const INDEX_VERSION = SEARCH_INDEX_VERSION;

const squash = value => String(value ?? '').replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------------------
// HTML -> text

// Block elements are where paragraphs break, so they become line breaks.
const BLOCK_TAG = /<\/?(?:p|div|br|li|ul|ol|dl|dt|dd|h[1-6]|tr|td|th|table|thead|tbody|section|article|aside|nav|main|header|footer|blockquote|pre|figure|figcaption|hr|caption|summary|details)\b[^>]*>/gi;
const ENTITY = /&(?:#(\d+)|#x([\da-f]+)|([a-z]+));/gi;
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', middot: '·' };

function decodeEntity(match, dec, hex, name) {
  const code = dec ? Number(dec) : hex ? parseInt(hex, 16) : NaN;
  if (Number.isFinite(code)) {
    // Out-of-range or surrogate code points would throw; drop them instead.
    return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : ' ';
  }
  return NAMED[name.toLowerCase()] ?? match;
}

/** Readable text of saved article HTML, one paragraph per line. Plain text passes through. */
export function htmlToText(html) {
  const raw = String(html ?? '');
  if (!/<[a-z!/][^>]*>/i.test(raw)) {
    return raw.replace(ENTITY, decodeEntity).split(/\n+/).map(squash).filter(Boolean).join('\n');
  }
  return raw
    .replace(/<(script|style|noscript|template|svg|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(BLOCK_TAG, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(ENTITY, decodeEntity)
    .split(/\n+/)
    .map(squash)
    .filter(Boolean)
    .join('\n');
}

// ---------------------------------------------------------------------------
// The source's own text

const asObject = value => {
  if (typeof value !== 'string') return value && typeof value === 'object' ? value : null;
  try { return JSON.parse(value); } catch { return null; }
};

// A PDF page's text layer is exact; OCR words are the fallback.
const pageText = page => squash(page?.text) || squash((page?.words || []).map(word => word?.text || '').join(' '));

/**
 * Everything a source can be searched by, from its own stored columns only (no
 * URL is ever fetched): SEARCH_TEXT_COLUMNS in src/utils/searchIndex.js, which
 * also re-index a source when the app writes them. `title` is the display title, `body` the material.
 * @param {object} source  sources row: title, type, content, ocr_data, captions_data, youtube_data
 */
export function sourceText(source) {
  if (!source) return { title: '', body: '' };
  const parts = [];
  const youtube = asObject(source.youtube_data);
  if (youtube) {
    if (youtube.title && squash(youtube.title) !== squash(source.title)) parts.push(squash(youtube.title));
    if (youtube.description) parts.push(htmlToText(youtube.description));
  }
  if (source.content) parts.push(htmlToText(source.content));
  const ocr = asObject(source.ocr_data);
  if (Array.isArray(ocr?.pages)) parts.push(...ocr.pages.map(pageText));
  const captions = asObject(source.captions_data);
  // The video's own captions; a Whisper transcript (captions_data.whisper) stands
  // in when there were none, which is exactly when it was made.
  const segments = Array.isArray(captions?.segments) && captions.segments.length > 0
    ? captions.segments
    : Array.isArray(captions?.whisper?.segments) ? captions.whisper.segments : [];
  if (segments.length > 0) {
    parts.push(squash(segments.map(segment => segment?.text || '').join(' ')));
  }
  return { title: squash(source.title), body: parts.filter(Boolean).join('\n\n') };
}

// ---------------------------------------------------------------------------
// Chunking

const sentenceSegmenter = typeof Intl?.Segmenter === 'function' ? new Intl.Segmenter('und', { granularity: 'sentence' }) : null;

function sentences(paragraph) {
  if (sentenceSegmenter) return [...sentenceSegmenter.segment(paragraph)].map(part => squash(part.segment)).filter(Boolean);
  return (paragraph.match(/[^.!?。！？…]+(?:[.!?。！？…]+["'”’)\]]*|$)/g) || []).map(squash).filter(Boolean);
}

// A sentence longer than a chunk is cut at spaces, and a run with no spaces
// (unspaced scripts, URLs) at the limit itself.
function pieces(sentence, size) {
  if (sentence.length <= size) return [sentence];
  const out = [];
  let run = '';
  for (const word of sentence.split(' ')) {
    for (let start = 0; start < word.length; start += size) {
      const part = word.slice(start, start + size);
      if (run && run.length + 1 + part.length > size) { out.push(run); run = ''; }
      run = run ? `${run} ${part}` : part;
    }
  }
  if (run) out.push(run);
  return out;
}

// Evenly spread picks over the whole list, always including the first and last.
function spread(n, count) {
  if (count >= n) return [...Array(n).keys()];
  if (count <= 1) return [0];
  return [...new Set(Array.from({ length: count }, (_, k) => Math.round((k * (n - 1)) / (count - 1))))];
}

/**
 * Sentence-aware chunks of about `target` characters. Sentences are never split
 * unless one alone is longer than a chunk. A long text gets larger chunks (up to
 * `max`) so `limit` chunks still cover it; past that, chunks are kept evenly
 * across the whole text, so the end of a long book is as findable as the start.
 * @returns {string[]}
 */
export function chunkText(text, { target = CHUNK_TARGET, max = CHUNK_MAX, limit = MAX_CHUNKS } = {}) {
  const paragraphs = String(text ?? '').split(/\n+/).map(squash).filter(Boolean);
  if (paragraphs.length === 0) return [];
  const total = paragraphs.reduce((sum, paragraph) => sum + paragraph.length + 1, 0);
  // Packing whole sentences leaves each chunk a little short of `size`; the
  // slack keeps a text that needs the largest chunks from losing any to sampling.
  const size = Math.min(max, Math.max(target, Math.ceil(total / (limit * 0.85))));

  const chunks = [];
  let current = '';
  for (const paragraph of paragraphs) {
    for (const sentence of sentences(paragraph)) {
      for (const part of pieces(sentence, size)) {
        if (current && current.length + 1 + part.length > size) { chunks.push(current); current = ''; }
        current = current ? `${current} ${part}` : part;
      }
    }
  }
  if (current) chunks.push(current);
  return spread(chunks.length, limit).map(index => chunks[index]);
}

/** Evenly spread excerpts of the chunks, for the title/summary prompt. */
export function excerptForSummary(chunks, budget = 8000) {
  if (!chunks.length) return '';
  const picks = spread(chunks.length, Math.max(1, Math.min(chunks.length, Math.floor(budget / 400))));
  const each = Math.floor(budget / picks.length);
  return picks.map(index => chunks[index].slice(0, each)).join('\n…\n');
}

/**
 * Changes whenever the indexed material, the chunker or the embedding space
 * changes, so an unchanged source is never re-embedded and a model switch is.
 * The title is left out: it is matched live in the database, and the auto-title
 * itself must not make the next call re-index.
 */
export function contentHash(body, { model, dimensions }) {
  return createHash('sha256').update(JSON.stringify([INDEX_VERSION, model, dimensions, body])).digest('hex');
}

// ---------------------------------------------------------------------------
// Search terms

export const MAX_QUERY_LENGTH = SEARCH_MAX_QUERY_LENGTH;

/**
 * What a query is matched by. `terms`: the query as typed, matched anywhere (so
 * "photo" still finds "photosynthesis"). `words`: its base form when it has one
 * ("went" -> "go"), matched only as a whole word: a short base form inside other
 * words ("go" in "good", "be" in "because") is not a match.
 * @returns {{ terms: string[], words: string[] }}
 */
export function searchTerms(query) {
  const typed = squash(query).slice(0, MAX_QUERY_LENGTH).toLowerCase();
  if (!typed) return { terms: [], words: [] };
  const { lemma } = inferLemma(typed);
  const base = squash(lemma).toLowerCase();
  return { terms: [typed], words: base && base !== typed ? [base] : [] };
}

/**
 * Escapes LIKE wildcards so a term only ever matches itself. The database
 * function (search_sources) applies the same rule; this mirrors it for tests
 * and for any caller that builds a pattern itself.
 */
export function likePattern(term) {
  return `%${String(term).replace(/[\\%_]/g, char => `\\${char}`)}%`;
}

// ---------------------------------------------------------------------------
// Vectors

/** Unit-length copy of `values` (cosine distance assumes unit vectors). */
export function normalizeVector(values) {
  const vector = Array.from(values || [], Number);
  if (vector.length === 0 || vector.some(value => !Number.isFinite(value))) return null;
  const norm = Math.hypot(...vector);
  if (!(norm > 0)) return null;
  return vector.map(value => value / norm);
}

/**
 * A query embedding as a compact string (float32, base64) the client hands back
 * with "더 찾기", so every page of one search ranks by the same vector and only
 * the first page spends an embedding. A forged one only reorders the caller's
 * own sources (search_sources is scoped to them).
 */
export function encodeQueryVector(values) {
  return Buffer.from(Float32Array.from(values).buffer).toString('base64');
}

/** The vector of encodeQueryVector, unit length, or null when it is not one of `dimensions`. */
export function decodeQueryVector(text, dimensions) {
  if (typeof text !== 'string' || text.length !== 4 * Math.ceil((dimensions * 4) / 3)) return null;
  const bytes = Buffer.from(text, 'base64');
  if (bytes.length !== dimensions * 4) return null;
  const floats = new Float32Array(new Uint8Array(bytes).buffer);
  const vector = normalizeVector(floats);
  return vector && vector.length === dimensions ? vector : null;
}

/** pgvector's text form, compact (float4 precision is all the column keeps). */
export const vectorLiteral = values => `[${values.map(value => Number(value.toPrecision(7))).join(',')}]`;

// ---------------------------------------------------------------------------
// Auto title

export const TITLE_MAX = 80;
// A source this young that arrives with autoTitle:false was just imported with a
// title the learner typed; an older one is being back-filled.
export const NEW_IMPORT_MS = 60 * 60 * 1000;

/** The model's title, one line, at most TITLE_MAX characters (cut at a space when possible). */
export function cleanTitle(title) {
  const line = squash(squash(title).replace(/^["'“‘「『]+|["'”’」』]+$/g, ''));
  if (line.length <= TITLE_MAX) return line;
  const cut = line.slice(0, TITLE_MAX - 1);
  const space = cut.lastIndexOf(' ');
  return `${space > TITLE_MAX * 0.6 ? cut.slice(0, space) : cut}…`;
}

/**
 * Whether indexing replaces the source's title with the AI title.
 * - YouTube titles are never changed.
 * - Once original_title is recorded, the decision is made: never again.
 * - autoTitle true: a new import whose title the learner did not type.
 * - autoTitle false on a fresh source: the learner typed it. Kept, and recorded
 *   as decided (original_title = title) so a later back-fill leaves it alone.
 * - autoTitle omitted on a fresh source: left undecided (see below).
 * - Otherwise (autoTitle omitted on an older source): a back-fill, replaced.
 * @returns {{ title: string|null, originalTitle: string|null }} `title` is the
 *   new title to write (null: leave it); `originalTitle` is what meta should hold.
 */
export function decideTitle({ type, title, aiTitle, autoTitle, originalTitle = null, createdAt, now = Date.now() }) {
  const keep = { title: null, originalTitle: originalTitle ?? null };
  if (type === 'youtube' || originalTitle != null) return keep;
  const current = String(title ?? '');
  const created = Date.parse(createdAt);
  const freshImport = Number.isFinite(created) && now - created < NEW_IMPORT_MS;
  if (autoTitle === false && freshImport) return { title: null, originalTitle: current };
  // A fresh source reached without autoTitle (a back-fill or a re-index) may be one
  // whose add-time call never arrived: whether the learner typed its title is not
  // known, so it is left alone and undecided.
  if (autoTitle === undefined && freshImport) return keep;
  const next = cleanTitle(aiTitle);
  if (!next) return keep; // nothing to offer yet; a later index can still decide
  if (next === squash(current)) return { title: null, originalTitle: current };
  return { title: next, originalTitle: current };
}
