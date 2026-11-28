// Library search I/O: Gemini embeddings, and the Supabase REST calls the search
// routes make as the signed-in user (row-level security applies to every one).
//
// Embedding model, per https://ai.google.dev/gemini-api/docs/embeddings
// (checked 2026-11-29):
// - `gemini-embedding-2` is the recommended (stable) model; `gemini-embedding-001`
//   remains available for text. Their vector spaces are incompatible, so the model
//   id is part of each source's content hash and a switch re-indexes on next use.
// - gemini-embedding-2 takes no taskType: the task goes in the text, as
//   "task: search result | query: {content}" for queries and
//   "title: {title} | text: {content}" for documents ("title: none" without one).
//   gemini-embedding-001 takes taskType RETRIEVAL_QUERY / RETRIEVAL_DOCUMENT.
// - output_dimensionality picks the size (128-3072; 768 recommended). Embedding 2
//   normalizes truncated vectors itself, 001 does not; every vector is
//   normalized here anyway, which is a no-op for one already of unit length.
// Override with GEMINI_EMBED_MODEL (Vercel env) without a code change.

import { normalizeVector } from './searchText.js';
import { consumeQuota } from './security.js';

export const EMBED_DIMENSIONS = 768; // must match source_search_chunks.embedding
const DEFAULT_EMBED_MODEL = 'gemini-embedding-2';
const EMBED_TIMEOUT_MS = 30_000;
// batchEmbedContents takes a bounded number of requests per call.
const BATCH_SIZE = 50;

export const embedModel = () => process.env.GEMINI_EMBED_MODEL || DEFAULT_EMBED_MODEL;
export const googleApiKey = () => process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY || '';

// Models before Gemini Embedding 2 take the task as a field instead of a prefix.
const usesTaskType = model => /^(?:models\/)?(?:gemini-embedding-001|text-embedding-|embedding-)/.test(model);

/**
 * One batchEmbedContents request entry, in the form the model expects.
 * @param {'query'|'document'} kind
 */
export function embedRequest(model, kind, text, title = '') {
  const entry = { model: `models/${model}`, output_dimensionality: EMBED_DIMENSIONS };
  if (usesTaskType(model)) {
    entry.content = { parts: [{ text }] };
    entry.taskType = kind === 'query' ? 'RETRIEVAL_QUERY' : 'RETRIEVAL_DOCUMENT';
    if (kind === 'document' && title) entry.title = title;
  } else {
    const prefixed = kind === 'query'
      ? `task: search result | query: ${text}`
      : `title: ${title || 'none'} | text: ${text}`;
    entry.content = { parts: [{ text: prefixed }] };
  }
  return entry;
}

export class EmbedError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'EmbedError';
    this.status = status;
  }
}

/**
 * Unit-length embeddings of `texts`, in order.
 * @param {string[]} texts
 * @param {{ kind: 'query'|'document', title?: string, signal?: AbortSignal, fetchImpl?: typeof fetch }} options
 * @returns {Promise<number[][]>}
 */
export async function embedTexts(texts, { kind, title = '', signal, fetchImpl = fetch } = {}) {
  const key = googleApiKey();
  if (!key) throw new EmbedError('Google API key not configured', 500);
  const model = embedModel();
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:batchEmbedContents`;
  const out = [];
  for (let start = 0; start < texts.length; start += BATCH_SIZE) {
    const batch = texts.slice(start, start + BATCH_SIZE);
    const timeout = AbortSignal.timeout(EMBED_TIMEOUT_MS);
    const response = await fetchImpl(url, {
      method: 'POST',
      // Header rather than ?key= so the key never lands in URL/proxy logs.
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ requests: batch.map(text => embedRequest(model, kind, text, title)) }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new EmbedError(`embed ${response.status}: ${data?.error?.message || ''}`.trim(), response.status);
    const embeddings = Array.isArray(data?.embeddings) ? data.embeddings : [];
    if (embeddings.length !== batch.length) throw new EmbedError('embed: wrong number of vectors', 502);
    for (const embedding of embeddings) {
      // A model that ignores output_dimensionality would send more; the leading
      // values are the reduced embedding (Matryoshka), renormalized.
      const vector = normalizeVector((embedding?.values || []).slice(0, EMBED_DIMENSIONS));
      if (!vector || vector.length !== EMBED_DIMENSIONS) throw new EmbedError('embed: bad vector', 502);
      out.push(vector);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Supabase REST as the user

export class RestError extends Error {
  constructor(message, status, code) {
    super(message);
    this.name = 'RestError';
    this.status = status;
    this.code = code;
  }
}

/**
 * PostgREST call with the user's own JWT, so row-level security scopes it.
 * @returns {Promise<any>} parsed JSON (null for an empty body)
 */
export async function userRest(user, path, { method = 'GET', body, prefer, signal } = {}) {
  const base = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const anon = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;
  if (!base || !anon) throw new RestError('Supabase not configured', 500);
  const headers = { apikey: anon, Authorization: `Bearer ${user.token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (prefer) headers.Prefer = prefer;
  const timeout = AbortSignal.timeout(15_000);
  const response = await fetch(`${base}/rest/v1/${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!response.ok) throw new RestError(`${method} ${path.split('?')[0]} ${response.status}: ${data?.message || ''}`.trim(), response.status, data?.code);
  return data;
}

/**
 * consumeQuota without answering the request, for a route that can still serve
 * a reduced result (exact-only search) when the paid part is not available.
 * @returns {Promise<boolean>}
 */
export async function tryConsumeQuota(user, kind, amount, limit) {
  const sink = { status: () => sink, json: () => sink, setHeader: () => sink };
  return consumeQuota(sink, user, kind, amount, limit);
}
