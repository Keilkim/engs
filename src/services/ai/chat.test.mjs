import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
let modules = 0;
const bundled = await build({
  stdin: {
    contents: "export * from './src/services/ai/chat.js'; export * from './src/services/sessionScope.js'; export {apiFetch} from './src/services/apiFetch.ts';",
    resolveDir: repo,
  },
  bundle: true, format: 'esm', platform: 'node', write: false,
  plugins: [{ name: 'authenticated-test-boundaries', setup(builder) {
    builder.onResolve({ filter: /\/(supabase|annotation|settings)$/ }, args => {
      const name = args.path.split('/').at(-1);
      return { path: name, namespace: 'fixture' };
    });
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ contents: {
      supabase: `export const supabase = { auth: {
        onAuthStateChange(callback) { globalThis.chatFixture.listeners.push(callback); return {data:{subscription:{unsubscribe(){}}}}; },
        getSession() { return globalThis.chatFixture.getSession(); }
      }};`,
      annotation: `export const getVocabulary = () => globalThis.chatFixture.getVocabulary(); export const getGrammarPatterns = async () => globalThis.chatFixture.getGrammarPatterns?.() || [];`,
      settings: `export const SETTINGS_KEYS = {}; export const getSetting = (_key, fallback) => fallback;`,
    }[path], loader: 'js' }));
  } }],
});

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

async function fixture(t, overrides = {}) {
  const state = {
    userId: 'A', listeners: [], prompts: [], vocabCalls: 0,
    getSession: async () => ({ data: { session: { user: { id: state.userId }, access_token: `token-${state.userId}` } } }),
    getVocabulary: async () => {
      state.vocabCalls += 1;
      return [{ selected_text: `PRIVATE_${state.userId}`, ai_analysis_json: '{"definition":"private note"}' }];
    },
    switchUser(userId) {
      state.userId = userId;
      state.listeners.forEach(listener => listener(userId ? 'SIGNED_IN' : 'SIGNED_OUT', userId ? { user: { id: userId } } : null));
    },
    ...overrides,
  };
  globalThis.chatFixture = state;
  t.after(() => { delete globalThis.chatFixture; });
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    state.prompts.push({ body: JSON.parse(init.body), authorization: init.headers.get('Authorization'), signal: init.signal });
    return Response.json({ candidates: [{ content: { parts: [{ text: 'answer' }] }, finishReason: 'STOP' }] });
  });
  const code = `${bundled.outputFiles[0].text}\n// fresh fixture ${++modules}`;
  const api = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
  return { state, api };
}

test('dictionary context is cached only within one authenticated session', async t => {
  const { state, api } = await fixture(t);
  await api.chat('hello A');
  await api.chat('again A');
  assert.equal(state.vocabCalls, 1);
  state.switchUser('B');
  await api.chat('hello B');
  const prompt = state.prompts.at(-1);
  assert.match(prompt.body.systemInstruction.parts[0].text, /PRIVATE_B/);
  assert.doesNotMatch(prompt.body.systemInstruction.parts[0].text, /PRIVATE_A/);
  assert.equal(prompt.authorization, 'Bearer token-B');
  assert.equal(state.vocabCalls, 2);
});

test('a delayed old-account dictionary cannot overwrite the new-account cache or reach the API', async t => {
  const late = deferred();
  let first = true;
  const { state, api } = await fixture(t, { getVocabulary: () => {
    if (first) { first = false; return late.promise; }
    return Promise.resolve([{ selected_text: 'PRIVATE_B' }]);
  } });
  const old = api.chat('A question');
  const rejected = assert.rejects(old, { name: 'AbortError' });
  // Let the first request enter the dictionary read.
  await new Promise(resolve => setImmediate(resolve));
  state.switchUser('B');
  await api.chat('B question');
  late.resolve([{ selected_text: 'PRIVATE_A' }]);
  await rejected;
  await api.chat('B again');
  assert.equal(state.prompts.length, 2);
  for (const prompt of state.prompts) {
    assert.match(prompt.body.systemInstruction.parts[0].text, /PRIVATE_B/);
    assert.doesNotMatch(prompt.body.systemInstruction.parts[0].text, /PRIVATE_A/);
  }
});

test('logging out and back in as the same account discards its prior dictionary cache', async t => {
  const { state, api } = await fixture(t);
  await api.chat('before');
  state.switchUser(null);
  state.switchUser('A');
  await api.chat('after');
  assert.equal(state.vocabCalls, 2);
});

test('a newer auth event wins over a slow initial session read', async t => {
  const initial = deferred();
  const { state, api } = await fixture(t, { getSession: () => initial.promise });
  state.switchUser('B');
  initial.resolve({ data: { session: { user: { id: 'A' }, access_token: 'token-A' } } });
  assert.equal((await api.captureSessionScope()).userId, 'B');
});

test('an account change during token lookup prevents sending the old prompt with the new token', async t => {
  const { state, api } = await fixture(t);
  const scope = await api.captureSessionScope();
  const token = deferred();
  state.getSession = () => token.promise;
  const request = api.apiFetch('/api/gemini', { method: 'POST', body: '{}', sessionScope: scope });
  const rejected = assert.rejects(request, { name: 'AbortError' });
  state.switchUser('B');
  token.resolve({ data: { session: { user: { id: 'B' }, access_token: 'token-B' } } });
  await rejected;
  assert.equal(state.prompts.length, 0);
});

test('capturing an initialized session pins the initiating account before yielding', async t => {
  const { state, api } = await fixture(t);
  await api.captureSessionScope();
  const pendingScope = api.captureSessionScope();
  state.switchUser('B');
  const original = await pendingScope;
  assert.equal(original.userId, 'A');
  assert.throws(() => api.assertSessionScope(original), { name: 'AbortError' });
});

test('cancelling a stream releases its pending reader and stops updates', async t => {
  const { state, api } = await fixture(t);
  const ready = deferred();
  let cancelled = false;
  t.mock.method(globalThis, 'fetch', async () => {
    ready.resolve();
    return new Response(new ReadableStream({ cancel() { cancelled = true; } }));
  });
  const updates = [];
  const response = api.chatStream('question', '', [], chunk => updates.push(chunk));
  const rejected = assert.rejects(response, { name: 'AbortError' });
  await ready.promise;
  await new Promise(resolve => setImmediate(resolve));
  state.switchUser('B');
  await rejected;
  assert.equal(cancelled, true);
  assert.deepEqual(updates, []);
});

test('cancelling during a Gemini rate-limit delay prevents another paid request', async t => {
  const { api } = await fixture(t);
  const ready = deferred();
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls += 1;
    ready.resolve();
    return Response.json({ error: 'rate limited' }, { status: 429, headers: { 'X-Gemini-Upstream': '1' } });
  });
  const controller = new AbortController();
  const response = api.chat('question', '', [], { signal: controller.signal });
  const rejected = assert.rejects(response, { name: 'AbortError' });
  await ready.promise;
  controller.abort();
  await rejected;
  assert.equal(calls, 1);
});

const sse = events => new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''));
const systemText = prompt => prompt.body.systemInstruction.parts[0].text;

test('a streamed reply joins every non-thinking part', async t => {
  const { api } = await fixture(t);
  t.mock.method(globalThis, 'fetch', async () => sse([
    { candidates: [{ content: { parts: [{ text: 'plan', thought: true }, { text: 'Hel' }] } }] },
    { candidates: [{ content: { parts: [{ text: 'lo' }] }, finishReason: 'STOP' }] },
  ]));
  assert.equal(await api.chatStream('q', '', []), 'Hello');
});

test('blocked, empty and broken-off streams are errors, not answers', async t => {
  const { api } = await fixture(t);
  const cases = [
    [[{ promptFeedback: { blockReason: 'SAFETY' } }], 'blocked'],
    [[{ candidates: [{ content: { parts: [{ text: 'par' }] }, finishReason: 'SAFETY' }] }], 'blocked'],
    [[{ candidates: [{ content: { parts: [] }, finishReason: 'STOP' }] }], 'empty'],
    [[{ candidates: [{ content: { parts: [{ text: 'plan', thought: true }] }, finishReason: 'MAX_TOKENS' }] }], 'cutoff'],
    [[{ candidates: [{ content: { parts: [{ text: 'half' }] } }] }], 'interrupted'],
    [[{ candidates: [{ content: { parts: [{ text: 'half' }] } }] }, { error: { message: 'stream interrupted' } }], 'interrupted'],
  ];
  for (const [events, code] of cases) {
    t.mock.method(globalThis, 'fetch', async () => sse(events));
    await assert.rejects(api.chatStream('q', '', []), { code });
  }
});

test('a reply cut off by the output limit keeps its text with a note', async t => {
  const { api } = await fixture(t);
  t.mock.method(globalThis, 'fetch', async () => sse([{ candidates: [{ content: { parts: [{ text: 'Long answer' }] }, finishReason: 'MAX_TOKENS' }] }]));
  assert.equal(await api.chatStream('q', '', []), `Long answer\n\n${api.CUT_OFF_NOTE}`);
});

test('the daily quota 429 is not retried and is marked for the UI', async t => {
  const { api } = await fixture(t);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls += 1;
    return Response.json({ error: '오늘 사용 한도를 다 썼어요. 내일 다시 시도해 주세요.' }, { status: 429 });
  });
  await assert.rejects(api.chatStream('q', '', []), { status: 429, quotaExceeded: true });
  assert.equal(calls, 1);
});

test('the cut-off note never reaches Gemini as something the model said', async t => {
  const { state, api } = await fixture(t);
  await api.chat('more', '', [
    { role: 'user', message: 'first' },
    { role: 'assistant', message: `Long answer\n\n${api.CUT_OFF_NOTE}` },
    { role: 'user', message: 'more' },
  ]);
  assert.deepEqual(state.prompts.at(-1).body.contents.map(turn => turn.parts[0].text), ['first', 'Long answer', 'more']);
});

test('local error notices never reach Gemini as model turns', async t => {
  const { state, api } = await fixture(t);
  await api.chat('again', '', [
    { role: 'user', message: 'first' },
    { role: 'assistant', message: '답변을 가져오지 못했어요.', local: true },
    { role: 'user', message: 'again' },
  ]);
  assert.deepEqual(state.prompts.at(-1).body.contents.map(turn => turn.parts[0].text), ['first', 'again']);
});

test('the citation instruction follows the source type, not the text', async t => {
  const { state, api } = await fixture(t);
  await api.chat('q', 'so we wrap it up. thanks', [], { citationStyle: 'timestamp', topicTitle: 'Video' });
  const text = systemText(state.prompts.at(-1));
  assert.doesNotMatch(text, /p\.2/);
  assert.match(text, /\[3:15\]/);
  assert.match(text, /TOPIC RESTRICTION[\s\S]*"Video"/);
  await api.chat('q', '[Doc, p.1/2]\ntext', [], { citationStyle: 'page' });
  assert.match(systemText(state.prompts.at(-1)), /p\.2/);
});

test('saved words carry their base form and saved grammar its expression', async t => {
  const { state, api } = await fixture(t, {
    getVocabulary: async () => [
      { selected_text: 'went', ai_analysis_json: JSON.stringify({ word: 'went', lemma: 'go', form: 'past', definition: '[동사] 가다' }) },
      { selected_text: 'home', ai_analysis_json: JSON.stringify({ word: 'home', form: 'base', definition: '집' }) },
    ],
    getGrammarPatterns: async () => [{
      selected_text: 'We have to take this risk into account.',
      ai_analysis_json: JSON.stringify({ type: 'grammar', originalText: 'We have to take this risk into account.', patterns: [{ words: ['take A into account'], explanation: 'A를 고려하다' }] }),
    }],
  });
  await api.chat('q');
  const text = systemText(state.prompts.at(-1));
  assert.match(text, /went \(= go, 과거형\): \[동사\] 가다/);
  assert.match(text, /home: 집/);
  assert.match(text, /"We have to take this risk into account\.": take A into account \(A를 고려하다\)/);
});
