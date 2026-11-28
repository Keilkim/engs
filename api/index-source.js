// Vercel Serverless Function - index one source for library search.
//
// POST { sourceId, autoTitle? } with the user's Bearer token.
// Reads the source's own stored text (never fetches a URL), cuts it into chunks,
// asks Gemini for a title, summary and keywords, embeds the chunks and writes
// source_search_meta / source_search_chunks as the user (row-level security).
// An unchanged source (same content hash) costs nothing, except one Gemini call
// when its description failed before.
//
// autoTitle: true for a new import whose title the learner did not type, false
// for one they did; omitted for a back-fill. See decideTitle in _lib/searchText.js.

import { handleCors, requireUser, consumeQuota, QUOTAS } from './_lib/security.js';
import { buildGeminiRequest, upstreamSignal } from './_lib/gemini.js';
import {
  EMBED_DIMENSIONS, EmbedError, RestError, embedModel, embedTexts, googleApiKey, userRest,
} from './_lib/embedding.js';
import {
  INDEX_VERSION, chunkText, cleanTitle, contentHash, decideTitle, excerptForSummary, sourceText, vectorLiteral,
} from './_lib/searchText.js';

const SOURCE_COLUMNS = 'id,user_id,title,type,content,ocr_data,captions_data,youtube_data,source_language,created_at';
const META_COLUMNS = 'source_id,content_hash,ai_title,summary,keywords,original_title,index_version';
const MAX_KEYWORDS = 12;

const fail = (res, status, code, error) => res.status(status).json({ error, code });

function summaryPrompt({ title, excerpt, language }) {
  return [
    'You index a language learner\'s saved study material so they can find it again.',
    'Read the material and reply with JSON only:',
    '- "title": a short, specific title for this material in the material\'s own language (max 60 characters). Name what it is about, not its format. No quotes, no file names.',
    '- "summary": one or two sentences in Korean saying what the material covers.',
    `- "keywords": up to ${MAX_KEYWORDS} distinct search keywords: key topics, names and notable expressions, in the material's language, plus Korean equivalents for the main topics.`,
    '',
    `Saved title: ${title || '(none)'}`,
    language ? `Language code: ${language}` : '',
    '',
    'Material (excerpts):',
    excerpt,
  ].join('\n');
}

const META_SCHEMA = {
  type: 'OBJECT',
  properties: {
    title: { type: 'STRING' },
    summary: { type: 'STRING' },
    keywords: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['title', 'summary', 'keywords'],
};

// Title, summary and keywords; null when the model fails (indexing goes on without them).
async function describe(res, { title, excerpt, language }) {
  const request = buildGeminiRequest({
    contents: [{ role: 'user', parts: [{ text: summaryPrompt({ title, excerpt, language }) }] }],
    generationConfig: {
      temperature: 0.2,
      maxOutputTokens: 1024,
      responseMimeType: 'application/json',
      responseSchema: META_SCHEMA,
      thinkingConfig: { thinkingLevel: 'minimal' },
    },
  }, 'generateContent');
  request.init.headers['x-goog-api-key'] = googleApiKey();
  try {
    const response = await fetch(request.url, { ...request.init, signal: upstreamSignal(res, 45_000) });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(`gemini ${response.status}`);
    const text = (data?.candidates?.[0]?.content?.parts || []).map(part => part?.text || '').join('');
    const parsed = JSON.parse(text);
    const keywords = [...new Set((Array.isArray(parsed?.keywords) ? parsed.keywords : [])
      .map(keyword => String(keyword ?? '').replace(/\s+/g, ' ').trim().slice(0, 60))
      .filter(Boolean))].slice(0, MAX_KEYWORDS);
    return {
      aiTitle: cleanTitle(parsed?.title) || null,
      summary: String(parsed?.summary ?? '').replace(/\s+/g, ' ').trim().slice(0, 400) || null,
      keywords,
    };
  } catch (err) {
    console.error('[index-source] describe failed:', err.message);
    return null;
  }
}

const titleDecision = (source, { aiTitle, autoTitle, originalTitle }) => decideTitle({
  type: source.type, title: source.title, aiTitle, autoTitle, originalTitle, createdAt: source.created_at,
});

// Called only after meta holds original_title, so a replaced title can always be reverted.
async function writeTitle(user, source, decision) {
  if (!decision.title) return source.title;
  await userRest(user, `sources?id=eq.${source.id}`, { method: 'PATCH', body: { title: decision.title }, prefer: 'return=minimal' });
  return decision.title;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (handleCors(req, res, 'POST')) return;
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!googleApiKey()) return fail(res, 500, 'not_configured', '검색 준비 설정이 아직 안 됐어요.');

  const user = await requireUser(req, res);
  if (!user) return;

  const sourceId = Number(req.body?.sourceId);
  if (!Number.isSafeInteger(sourceId) || sourceId <= 0) return fail(res, 400, 'invalid_request', '자료를 찾지 못했어요.');
  const rawAuto = req.body?.autoTitle;
  const autoTitle = typeof rawAuto === 'boolean' ? rawAuto : undefined;

  try {
    const [sources, metas] = await Promise.all([
      userRest(user, `sources?id=eq.${sourceId}&select=${SOURCE_COLUMNS}`),
      userRest(user, `source_search_meta?source_id=eq.${sourceId}&select=${META_COLUMNS}`),
    ]);
    const source = sources?.[0];
    if (!source || source.user_id !== user.id) return fail(res, 404, 'not_found', '자료를 찾지 못했어요.');
    const meta = metas?.[0] || null;
    let originalTitle = meta?.original_title ?? null;
    const metaPath = `source_search_meta?source_id=eq.${sourceId}`;

    // A title the learner typed is recorded before anything can fail (quota, the
    // model, a timeout, a closed tab): from then on no later index replaces it,
    // even one that arrives without autoTitle. The stub has no hash, so the next
    // call still does the indexing itself.
    if (autoTitle === false && originalTitle == null) {
      const kept = titleDecision(source, { aiTitle: null, autoTitle, originalTitle });
      if (kept.originalTitle != null) {
        await userRest(user, 'source_search_meta?on_conflict=source_id', {
          method: 'POST',
          body: { source_id: sourceId, user_id: user.id, original_title: kept.originalTitle },
          prefer: 'resolution=merge-duplicates,return=minimal',
        });
        originalTitle = kept.originalTitle;
      }
    }

    const model = embedModel();
    const { title, body } = sourceText(source);
    const hash = contentHash(body, { model, dimensions: EMBED_DIMENSIONS });

    // Unchanged material: nothing is re-embedded. A description that failed last
    // time is asked for again (one Gemini call), then a pending title is applied.
    if (meta && meta.content_hash === hash) {
      let { ai_title: aiTitle, summary, keywords } = meta;
      const patch = {};
      if (summary == null && body) {
        if (!(await consumeQuota(res, user, 'gemini', 1, QUOTAS.gemini))) return;
        const described = await describe(res, {
          title, excerpt: excerptForSummary(chunkText(body)), language: source.source_language,
        });
        if (described) {
          ({ aiTitle, summary, keywords } = described);
          Object.assign(patch, { ai_title: aiTitle, summary, keywords });
        }
      }
      const decision = titleDecision(source, { aiTitle, autoTitle, originalTitle });
      if (decision.originalTitle !== meta.original_title) patch.original_title = decision.originalTitle;
      if (Object.keys(patch).length > 0) {
        await userRest(user, metaPath, { method: 'PATCH', body: patch, prefer: 'return=minimal' });
      }
      const newTitle = await writeTitle(user, source, decision);
      return res.status(200).json({
        sourceId, skipped: true, chunks: null, title: newTitle, originalTitle: decision.originalTitle,
        aiTitle: aiTitle ?? null, summary: summary ?? null, keywords: keywords || [],
      });
    }

    const chunks = chunkText(body);
    let described = null;
    let vectors = [];
    if (chunks.length > 0) {
      // The single Gemini unit first: when chat has used up that quota, the
      // chunks' embed units are not spent on an index that cannot finish.
      if (!(await consumeQuota(res, user, 'gemini', 1, QUOTAS.gemini))) return;
      if (!(await consumeQuota(res, user, 'embed', chunks.length, QUOTAS.embed))) return;
      const signal = upstreamSignal(res, 60_000);
      [described, vectors] = await Promise.all([
        describe(res, { title, excerpt: excerptForSummary(chunks), language: source.source_language }),
        embedTexts(chunks, { kind: 'document', title, signal }),
      ]);
    }

    // Chunks are replaced whole, then meta is written last: until it is, the next
    // call sees a stale hash and redoes the work instead of trusting half of it.
    await userRest(user, `source_search_chunks?source_id=eq.${sourceId}`, { method: 'DELETE', prefer: 'return=minimal' });
    if (chunks.length > 0) {
      await userRest(user, 'source_search_chunks', {
        method: 'POST',
        prefer: 'return=minimal',
        body: chunks.map((content, index) => ({
          source_id: sourceId, user_id: user.id, chunk_index: index, content, embedding: vectorLiteral(vectors[index]),
        })),
      });
    }

    const aiTitle = described?.aiTitle ?? null;
    const decision = titleDecision(source, { aiTitle, autoTitle, originalTitle });
    const row = {
      source_id: sourceId,
      user_id: user.id,
      ai_title: aiTitle,
      summary: described?.summary ?? null,
      keywords: described?.keywords ?? [],
      original_title: decision.originalTitle,
      // The chunks are in, so the hash is kept even when the description failed:
      // a NULL summary is what asks the next call (and Home's back-fill) to retry
      // just the description, without embedding everything again.
      content_hash: hash,
      index_version: INDEX_VERSION,
      indexed_at: new Date().toISOString(),
    };
    await userRest(user, 'source_search_meta?on_conflict=source_id', {
      method: 'POST', body: row, prefer: 'resolution=merge-duplicates,return=minimal',
    });
    const newTitle = await writeTitle(user, source, decision);

    return res.status(200).json({
      sourceId, skipped: false, chunks: chunks.length, title: newTitle, originalTitle: decision.originalTitle,
      aiTitle, summary: row.summary, keywords: row.keywords,
    });
  } catch (err) {
    if (res.headersSent || res.destroyed) return;
    console.error('[index-source]', err.message);
    if (err instanceof EmbedError) {
      return err.status === 429
        ? fail(res, 503, 'busy', '지금은 검색 준비가 밀려 있어요. 잠시 후 다시 시도할게요.')
        : fail(res, 502, 'embed_failed', '검색 준비를 마치지 못했어요. 잠시 후 다시 시도할게요.');
    }
    if (err instanceof RestError && err.status === 404) return fail(res, 404, 'not_found', '자료를 찾지 못했어요.');
    if (err.name === 'TimeoutError' || err.name === 'AbortError') return fail(res, 504, 'timeout', '검색 준비가 오래 걸려요. 잠시 후 다시 시도할게요.');
    return fail(res, 502, 'index_failed', '검색 준비를 마치지 못했어요. 잠시 후 다시 시도할게요.');
  }
}
