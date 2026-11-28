import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chunkText, cleanTitle, contentHash, decideTitle, excerptForSummary, htmlToText, likePattern,
  normalizeVector, searchTerms, sourceText, vectorLiteral, CHUNK_MAX, MAX_CHUNKS, NEW_IMPORT_MS, TITLE_MAX,
  decodeQueryVector, encodeQueryVector, INDEX_VERSION,
} from '../../../api/_lib/searchText.js';
import { EMBED_DIMENSIONS, embedRequest, embedTexts } from '../../../api/_lib/embedding.js';

// ---------------------------------------------------------------------------
// HTML -> text

test('htmlToText keeps paragraphs and drops markup, scripts and styles', () => {
  const html = '<html><head><title>x</title></head><body><style>p{}</style><h1>Title</h1><p>One <b>bold</b> line.</p><script>alert(1)</script><ul><li>A</li><li>B</li></ul><!-- note --></body></html>';
  assert.equal(htmlToText(html), 'Title\nOne bold line.\nA\nB');
});

test('htmlToText decodes entities, including numeric ones, and survives bad code points', () => {
  assert.equal(htmlToText('<p>Tom &amp; Jerry &#8217;s &#x1F600; &hellip;</p>'), 'Tom & Jerry ’s 😀 …');
  assert.equal(htmlToText('<p>a &#1114112; b &#xD800; c</p>'), 'a b c');
  assert.equal(htmlToText('<p>&unknown; stays</p>'), '&unknown; stays');
});

test('htmlToText passes plain text through, squashing blank lines', () => {
  assert.equal(htmlToText('first line\n\n\n  second   line  '), 'first line\nsecond line');
  assert.equal(htmlToText(null), '');
});

// ---------------------------------------------------------------------------
// Source text

test('sourceText reads page text layers, falling back to OCR words', () => {
  const { title, body } = sourceText({
    title: ' My  PDF ',
    type: 'pdf',
    ocr_data: { pages: [{ text: 'Layer text.', words: [{ text: 'ignored' }] }, { words: [{ text: 'OCR' }, { text: 'words.' }] }, { words: [] }] },
  });
  assert.equal(title, 'My PDF');
  assert.equal(body, 'Layer text.\n\nOCR words.');
});

test('sourceText reads captions, a stored description, and article HTML; ocr_data may be a JSON string', () => {
  const video = sourceText({
    title: 'Talk', type: 'youtube',
    youtube_data: { video_id: 'x', description: 'About cats.' },
    captions_data: { segments: [{ text: 'hello' }, { text: ' world ' }] },
  });
  assert.equal(video.body, 'About cats.\n\nhello world');
  assert.equal(sourceText({ title: 'A', type: 'url', content: '<p>Para one.</p><p>Para two.</p>' }).body, 'Para one.\nPara two.');
  assert.equal(sourceText({ title: 'S', type: 'image', ocr_data: JSON.stringify({ pages: [{ words: [{ text: 'hi' }] }] }) }).body, 'hi');
  assert.deepEqual(sourceText(null), { title: '', body: '' });
});

test('sourceText reads a Whisper transcript when the video had no captions of its own', () => {
  const whisper = { segments: [{ text: 'Spoken words.' }] };
  assert.equal(sourceText({ title: 'V', type: 'youtube', captions_data: { segments: [], whisper } }).body, 'Spoken words.');
  assert.equal(sourceText({ title: 'V', type: 'youtube', captions_data: { whisper } }).body, 'Spoken words.');
  // Captions of its own win: the transcript only adds timings to the same speech.
  assert.equal(sourceText({ title: 'V', type: 'youtube', captions_data: { segments: [{ text: 'Own.' }], whisper } }).body, 'Own.');
});

// ---------------------------------------------------------------------------
// Chunking

const sentence = n => `This is sentence number ${n} of the test text.`;

test('chunkText packs whole sentences into chunks of about 1000 characters', () => {
  const text = Array.from({ length: 100 }, (_, i) => sentence(i)).join(' ');
  const chunks = chunkText(text);
  assert.ok(chunks.length > 1);
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 1000, `chunk of ${chunk.length}`);
    assert.match(chunk, /^This is sentence number \d+ .*test text\.$/); // starts and ends on a sentence
  }
  assert.equal(chunks.join(' '), text);
});

test('chunkText grows chunks for long texts and keeps the end within the cap', () => {
  const text = Array.from({ length: 20000 }, (_, i) => sentence(i)).join('\n');
  const chunks = chunkText(text);
  assert.equal(chunks.length, MAX_CHUNKS);
  for (const chunk of chunks) assert.ok(chunk.length <= CHUNK_MAX);
  assert.ok(chunks[0].startsWith(sentence(0)));
  assert.ok(chunks.at(-1).endsWith(sentence(19999)), 'the last sentence is still indexed');
});

test('chunkText fits a medium text without dropping any of it', () => {
  const text = Array.from({ length: 2500 }, (_, i) => sentence(i)).join(' '); // ~115k chars
  const chunks = chunkText(text);
  assert.ok(chunks.length <= MAX_CHUNKS);
  assert.equal(chunks.join(' '), text);
});

test('chunkText cuts an over-long sentence at spaces, and an unspaced run at the limit', () => {
  const long = Array.from({ length: 400 }, (_, i) => `word${i}`).join(' ');
  for (const chunk of chunkText(long)) assert.ok(chunk.length <= 1000);
  assert.equal(chunkText(long).join(' '), long);
  const unspaced = '가'.repeat(2500);
  const pieces = chunkText(unspaced);
  assert.deepEqual(pieces.map(piece => piece.length), [1000, 1000, 500]);
});

test('chunkText splits Korean sentences and ignores empty input', () => {
  const chunks = chunkText('안녕하세요. 반가워요!', { target: 8, max: 8 });
  assert.deepEqual(chunks, ['안녕하세요.', '반가워요!']);
  assert.deepEqual(chunkText(''), []);
  assert.deepEqual(chunkText('\n\n  \n'), []);
});

test('excerptForSummary samples across the whole source within budget', () => {
  const chunks = Array.from({ length: 60 }, (_, i) => `chunk-${i} ${'x'.repeat(900)}`);
  const excerpt = excerptForSummary(chunks, 8000);
  assert.ok(excerpt.length <= 8000 + 60 * 3);
  assert.match(excerpt, /^chunk-0 /);
  assert.match(excerpt, /chunk-59 /);
  assert.equal(excerptForSummary([]), '');
});

test('contentHash is stable and changes with text or embedding model', () => {
  const a = contentHash('body', { model: 'gemini-embedding-2', dimensions: 768 });
  assert.equal(a, contentHash('body', { model: 'gemini-embedding-2', dimensions: 768 }));
  assert.notEqual(a, contentHash('body!', { model: 'gemini-embedding-2', dimensions: 768 }));
  assert.notEqual(a, contentHash('body', { model: 'gemini-embedding-001', dimensions: 768 }));
  assert.match(a, /^[0-9a-f]{64}$/);
});

// ---------------------------------------------------------------------------
// Terms

test('searchTerms keeps the query as typed and adds its base form as a whole word', () => {
  assert.deepEqual(searchTerms('  Went '), { terms: ['went'], words: ['go'] });
  assert.deepEqual(searchTerms('is'), { terms: ['is'], words: ['be'] });
  assert.deepEqual(searchTerms('apples'), { terms: ['apples'], words: ['apple'] });
  assert.deepEqual(searchTerms('apple'), { terms: ['apple'], words: [] });
});

test('searchTerms keeps non-English and multi-word queries as typed', () => {
  assert.deepEqual(searchTerms('사과   먹기').terms, ['사과 먹기']);
  assert.deepEqual(searchTerms('100%_done').terms, ['100%_done']);
  assert.deepEqual(searchTerms('   '), { terms: [], words: [] });
  assert.equal(searchTerms('a'.repeat(500)).terms[0].length, 200);
});

test('likePattern escapes LIKE wildcards and the escape character', () => {
  assert.equal(likePattern('100%'), '%100\\%%');
  assert.equal(likePattern('a_b'), '%a\\_b%');
  assert.equal(likePattern('c:\\dir'), '%c:\\\\dir%');
  assert.equal(likePattern('plain'), '%plain%');
});

// ---------------------------------------------------------------------------
// Vectors

test('normalizeVector returns a unit vector, or null for unusable input', () => {
  const unit = normalizeVector([3, 4]);
  assert.deepEqual(unit, [0.6, 0.8]);
  const big = normalizeVector(Array.from({ length: 768 }, (_, i) => i + 1));
  assert.ok(Math.abs(Math.hypot(...big) - 1) < 1e-9);
  assert.equal(normalizeVector([0, 0]), null);
  assert.equal(normalizeVector([1, Number.NaN]), null);
  assert.equal(normalizeVector([]), null);
});

test('a query vector survives the round trip to the client and back; anything else is refused', () => {
  const vector = normalizeVector(Array.from({ length: 768 }, (_, i) => Math.sin(i)));
  const text = encodeQueryVector(vector);
  const back = decodeQueryVector(text, 768);
  assert.equal(back.length, 768);
  assert.ok(back.every((value, i) => Math.abs(value - vector[i]) < 1e-6));
  assert.equal(decodeQueryVector(text, 512), null);
  assert.equal(decodeQueryVector('not-a-vector', 768), null);
  assert.equal(decodeQueryVector(encodeQueryVector(new Array(768).fill(0)), 768), null);
  assert.equal(decodeQueryVector(undefined, 768), null);
});

test('vectorLiteral writes pgvector text form', () => {
  assert.equal(vectorLiteral([0.6, 0.8, 1 / 3]), '[0.6,0.8,0.3333333]');
});

// ---------------------------------------------------------------------------
// Title rule

const NOW = Date.parse('2026-11-29T12:00:00Z');
const fresh = new Date(NOW - 60 * 1000).toISOString();
const old = new Date(NOW - NEW_IMPORT_MS - 1000).toISOString();

test('YouTube titles are never changed', () => {
  for (const autoTitle of [true, false, undefined]) {
    assert.deepEqual(decideTitle({ type: 'youtube', title: 'Video', aiTitle: 'Better', autoTitle, createdAt: old, now: NOW }), { title: null, originalTitle: null });
  }
});

test('a new import without a typed title takes the AI title and remembers the original', () => {
  assert.deepEqual(decideTitle({ type: 'pdf', title: 'scan_0012.pdf', aiTitle: 'The Water Cycle', autoTitle: true, createdAt: fresh, now: NOW }),
    { title: 'The Water Cycle', originalTitle: 'scan_0012.pdf' });
});

test('a typed title on a new import is kept and recorded as decided', () => {
  assert.deepEqual(decideTitle({ type: 'pdf', title: 'My notes', aiTitle: 'Other', autoTitle: false, createdAt: fresh, now: NOW }),
    { title: null, originalTitle: 'My notes' });
});

test('a fresh source reached without autoTitle is left undecided (its add-time call may never have arrived)', () => {
  assert.deepEqual(decideTitle({ type: 'pdf', title: 'Ch.3 notes', aiTitle: 'Chapter Three', createdAt: fresh, now: NOW }),
    { title: null, originalTitle: null });
});

test('the index version comes from the shared module', () => {
  assert.equal(INDEX_VERSION, 1);
});

test('a back-fill of an older source without a recorded original takes the AI title', () => {
  for (const autoTitle of [undefined, false]) {
    assert.deepEqual(decideTitle({ type: 'url', title: 'example.com', aiTitle: 'Climate news', autoTitle, createdAt: old, now: NOW }),
      { title: 'Climate news', originalTitle: 'example.com' });
  }
});

test('once original_title is recorded the title is never replaced again', () => {
  assert.deepEqual(decideTitle({ type: 'pdf', title: 'AI title', aiTitle: 'Newer', autoTitle: true, originalTitle: 'scan.pdf', createdAt: old, now: NOW }),
    { title: null, originalTitle: 'scan.pdf' });
  assert.deepEqual(decideTitle({ type: 'pdf', title: 'Kept', aiTitle: 'Newer', originalTitle: '', createdAt: old, now: NOW }),
    { title: null, originalTitle: '' });
});

test('no AI title leaves the decision open; the same title is recorded as decided', () => {
  assert.deepEqual(decideTitle({ type: 'pdf', title: 'x', aiTitle: '  ', autoTitle: true, createdAt: fresh, now: NOW }), { title: null, originalTitle: null });
  assert.deepEqual(decideTitle({ type: 'pdf', title: 'Same', aiTitle: 'Same', autoTitle: true, createdAt: fresh, now: NOW }), { title: null, originalTitle: 'Same' });
});

test('cleanTitle trims quotes, whitespace and length', () => {
  assert.equal(cleanTitle('  "The  Title"  '), 'The Title');
  const long = cleanTitle('word '.repeat(40));
  assert.ok(long.length <= TITLE_MAX);
  assert.ok(long.endsWith('…'));
  assert.equal(cleanTitle(null), '');
});

// ---------------------------------------------------------------------------
// Embedding requests

test('gemini-embedding-2 gets the task as a text prefix; 001 gets taskType', () => {
  assert.deepEqual(embedRequest('gemini-embedding-2', 'query', 'cats'), {
    model: 'models/gemini-embedding-2', output_dimensionality: 768,
    content: { parts: [{ text: 'task: search result | query: cats' }] },
  });
  assert.equal(embedRequest('gemini-embedding-2', 'document', 'body', 'T').content.parts[0].text, 'title: T | text: body');
  assert.equal(embedRequest('gemini-embedding-2', 'document', 'body').content.parts[0].text, 'title: none | text: body');
  assert.deepEqual(embedRequest('gemini-embedding-001', 'document', 'body', 'T'), {
    model: 'models/gemini-embedding-001', output_dimensionality: 768,
    content: { parts: [{ text: 'body' }] }, taskType: 'RETRIEVAL_DOCUMENT', title: 'T',
  });
  assert.equal(embedRequest('gemini-embedding-001', 'query', 'q').taskType, 'RETRIEVAL_QUERY');
});

function withEnv(t, values) {
  const previous = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

test('embedTexts batches requests and returns unit vectors of the column size', async (t) => {
  withEnv(t, { GOOGLE_API_KEY: 'test-key', GEMINI_EMBED_MODEL: undefined });
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body, key: init.headers['x-goog-api-key'] });
    // Unnormalized and longer than asked for: both must be handled.
    return new Response(JSON.stringify({ embeddings: body.requests.map(() => ({ values: Array.from({ length: 1000 }, () => 2) })) }), { status: 200 });
  };
  const texts = Array.from({ length: 60 }, (_, i) => `t${i}`);
  const vectors = await embedTexts(texts, { kind: 'document', title: 'T', fetchImpl });
  assert.equal(vectors.length, 60);
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /\/v1beta\/models\/gemini-embedding-2:batchEmbedContents$/);
  assert.equal(calls[0].key, 'test-key');
  for (const vector of vectors) {
    assert.equal(vector.length, EMBED_DIMENSIONS);
    assert.ok(Math.abs(Math.hypot(...vector) - 1) < 1e-9);
  }
});

test('embedTexts honours GEMINI_EMBED_MODEL and fails on upstream errors or missing vectors', async (t) => {
  withEnv(t, { GOOGLE_API_KEY: 'k', GEMINI_EMBED_MODEL: 'gemini-embedding-001' });
  let seen = '';
  await assert.rejects(embedTexts(['a'], {
    kind: 'query',
    fetchImpl: async (url) => { seen = url; return new Response(JSON.stringify({ error: { message: 'quota' } }), { status: 429 }); },
  }), (err) => err.name === 'EmbedError' && err.status === 429);
  assert.match(seen, /gemini-embedding-001:batchEmbedContents/);
  await assert.rejects(embedTexts(['a', 'b'], {
    kind: 'query',
    fetchImpl: async () => new Response(JSON.stringify({ embeddings: [{ values: [1] }] }), { status: 200 }),
  }), /wrong number of vectors/);
});

test('embedTexts refuses to run without an API key', async (t) => {
  withEnv(t, { GOOGLE_API_KEY: undefined, GEMINI_API_KEY: undefined });
  await assert.rejects(embedTexts(['a'], { kind: 'query', fetchImpl: async () => assert.fail('no call') }), /not configured/);
});
