// Vercel Serverless Function - search the learner's own library.
//
// POST { query, offset?, pinnedOnly?, semantic?, queryVector? } with the user's Bearer token
// -> { results: [{ sourceId, exact, score, snippet }], hasMore, semantic, terms, words, queryVector? }
// terms: the query as typed, matched anywhere; words: its base form, matched as a
// whole word only (the client highlights both the same way).
//
// Exact matches (the query in a title, AI title, keyword or the text, or its base
// form as a whole word there) come first, newest first, then sources whose text
// means something close to the query (embedding similarity). When the embedding
// cannot be made (quota, upstream error) the first page still answers with exact
// matches only (semantic: false).
//
// Paging ("더 찾기", offset > 0): the client sends back the first page's
// `semantic` and `queryVector`, so every page ranks the same list the same way and
// only the first page spends an embedding.
/* global process */

import { handleCors, requireUser, QUOTAS } from './_lib/security.js';
import { EMBED_DIMENSIONS, embedTexts, googleApiKey, tryConsumeQuota, userRest } from './_lib/embedding.js';
import {
  MAX_QUERY_LENGTH, decodeQueryVector, encodeQueryVector, searchTerms, vectorLiteral,
} from './_lib/searchText.js';

const PAGE_SIZE = 4;
// Deeper than this the list ends (100 pages of "더 찾기").
const MAX_OFFSET = 400;

// Below this cosine similarity a merely-similar source is not shown. Results
// come back ordered (exact first, then by similarity), so cutting at the first
// weak one keeps offset paging consistent. Tune with SEARCH_MIN_SIMILARITY.
function minSimilarity() {
  const value = Number(process.env.SEARCH_MIN_SIMILARITY);
  return Number.isFinite(value) && value >= -1 && value <= 1 ? value : 0.5;
}

const fail = (res, status, code, error) => res.status(status).json({ error, code });

async function embedQuery(user, query) {
  if (!googleApiKey() || !(await tryConsumeQuota(user, 'embed', 1, QUOTAS.embed))) return null;
  try {
    const [embedding] = await embedTexts([query], { kind: 'query' });
    return embedding;
  } catch (err) {
    console.error('[search] embed failed, exact only:', err.message);
    return null;
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (handleCors(req, res, 'POST')) return;
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const user = await requireUser(req, res);
  if (!user) return;

  const query = String(req.body?.query ?? '').replace(/\s+/g, ' ').trim();
  if (!query) return fail(res, 400, 'empty_query', '찾을 말을 입력해 주세요.');
  if (query.length > MAX_QUERY_LENGTH) return fail(res, 400, 'query_too_long', `검색어는 ${MAX_QUERY_LENGTH}자까지 쓸 수 있어요.`);
  const offset = Math.max(0, Math.trunc(Number(req.body?.offset)) || 0);
  const pinnedOnly = req.body?.pinnedOnly === true;
  const { terms, words } = searchTerms(query);
  if (offset >= MAX_OFFSET) {
    return res.status(200).json({ results: [], hasMore: false, semantic: req.body?.semantic === true, terms, words });
  }

  let embedding = null;
  if (offset === 0) {
    embedding = await embedQuery(user, query);
  } else if (req.body?.semantic === true) {
    // The first page's vector; a lost one is made again (same query, same vector).
    embedding = decodeQueryVector(req.body?.queryVector, EMBED_DIMENSIONS) || await embedQuery(user, query);
    // Ranked without it, this page would page over a different list than the first.
    if (!embedding) return fail(res, 503, 'busy', '지금은 더 찾지 못했어요. 잠시 후 다시 시도해 주세요.');
  }

  try {
    const rows = await userRest(user, 'rpc/search_sources', {
      method: 'POST',
      body: {
        p_terms: terms,
        p_words: words,
        p_embedding: embedding ? vectorLiteral(embedding) : null,
        // One extra row says whether another page exists.
        p_limit: PAGE_SIZE + 1,
        p_offset: offset,
        p_pinned_only: pinnedOnly,
      },
    });
    const floor = minSimilarity();
    const relevant = (Array.isArray(rows) ? rows : [])
      .filter(row => row.exact || (Number.isFinite(row.score) && row.score >= floor));
    const results = relevant.slice(0, PAGE_SIZE).map(row => ({
      sourceId: Number(row.source_id),
      exact: Boolean(row.exact),
      score: Number.isFinite(row.score) ? Number(row.score.toFixed(4)) : 0,
      snippet: row.snippet || '',
    }));
    const body = {
      results,
      hasMore: relevant.length > PAGE_SIZE && offset + PAGE_SIZE < MAX_OFFSET,
      semantic: Boolean(embedding),
      terms,
      words,
    };
    if (embedding && offset === 0) body.queryVector = encodeQueryVector(embedding);
    return res.status(200).json(body);
  } catch (err) {
    if (res.headersSent || res.destroyed) return;
    console.error('[search]', err.message);
    return fail(res, 502, 'search_failed', '검색하지 못했어요. 잠시 후 다시 시도해 주세요.');
  }
}
