import test from 'node:test';
import assert from 'node:assert/strict';
import { createChatSession, mergeHistory, chatErrorMessage } from './chatSession.js';
import { flushDeferredCommits } from '../services/deferredCommit.js';
import { createSessionScopeTracker } from '../utils/sessionScope.js';

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function fakeTimers() {
  const timers = new Map();
  let next = 1;
  return {
    setTimer: (fn) => { const id = next++; timers.set(id, fn); return id; },
    clearTimer: (id) => timers.delete(id),
    // Run every pending timer, like the undo window running out.
    elapse: () => { const fns = [...timers.values()]; timers.clear(); fns.forEach(fn => fn()); },
  };
}

const settle = () => new Promise(resolve => setImmediate(resolve));

function fixture(overrides = {}) {
  const tracker = createSessionScopeTracker();
  tracker.updateUser('A');
  const saves = [];
  const timers = fakeTimers();
  const session = createChatSession({
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    sourceId: 1,
    sessionScope: tracker.getSnapshot(),
    chatStream: async (_text, _context, _history, onChunk) => { onChunk('Answer', 'Answer'); return 'Answer'; },
    saveChatMessage: async (message, role, sourceId, options) => {
      saves.push({ message, role, sourceId, options });
      return { id: saves.length, message, role };
    },
    getChatLogs: async () => [],
    clearChatLogs: async () => {},
    ...overrides,
  });
  return { session, tracker, saves, timers };
}

test('leaving the source aborts a pending AI reply and never saves its answer', async () => {
  const reply = deferred();
  let signal;
  let emit;
  const { session, saves } = fixture({ chatStream: (_t, _c, _h, onChunk, options) => {
    emit = onChunk;
    signal = options.signal;
    return reply.promise;
  } });
  const sending = session.send('hello');
  session.cancel();
  assert.equal(signal.aborted, true);
  emit('old', 'old answer');
  reply.resolve('old answer');
  await sending;
  assert.deepEqual(saves.map(save => save.role), ['user']);
  assert.equal(session.getSnapshot().streamingText, '');
  assert.equal(session.getSnapshot().messages.length, 1);
  assert.equal(session.getSnapshot().loading, false);
});

test('switching accounts while streaming prevents the old assistant save', async () => {
  const reply = deferred();
  const { session, tracker, saves } = fixture({ chatStream: () => reply.promise });
  const sending = session.send('A question');
  tracker.updateUser(null);
  tracker.updateUser('B');
  reply.resolve('A private answer');
  await sending;
  assert.deepEqual(saves.map(save => save.role), ['user']);
  assert.equal(session.getSnapshot().messages.some(message => message.message.includes('private')), false);
  await session.send('must not run in the expired session');
  assert.equal(saves.length, 1);
});

test('history that lands after a send goes in front of the new turn instead of being dropped', async () => {
  const history = deferred();
  const { session } = fixture({ getChatLogs: () => history.promise });
  const loading = session.loadHistory();
  await session.send('new question');
  history.resolve([{ id: 100, role: 'assistant', message: 'old history', created_at: '2026-01-01T00:00:00Z' }]);
  await loading;
  assert.deepEqual(session.getSnapshot().messages.map(message => message.message), ['old history', 'new question', 'Answer']);
});

test('merging keeps unsaved and newer rows but not rows older than the loaded window', () => {
  const logs = [{ id: 5, message: 'b', created_at: '2026-01-02' }, { id: 6, message: 'c', created_at: '2026-01-03' }];
  const current = [
    { id: 1, message: 'old', created_at: '2026-01-01' },
    { id: 6, message: 'c (stale copy)', created_at: '2026-01-03' },
    { id: 7, message: 'd', created_at: '2026-01-04' },
    { tempId: 'x', message: 'pending' },
  ];
  assert.deepEqual(mergeHistory(logs, current).map(message => message.message), ['b', 'c', 'd', 'pending']);
});

test('a failed reply shows a Korean notice that is never saved or sent back as history', async () => {
  let histories = [];
  let fail = true;
  const { session, saves } = fixture({ chatStream: async (_t, _c, history) => {
    histories.push(history);
    if (fail) { fail = false; throw Object.assign(new Error('quota'), { status: 429, quotaExceeded: true }); }
    return 'fine';
  } });
  await session.send('first');
  const notice = session.getSnapshot().messages.at(-1);
  assert.equal(notice.local, true);
  assert.match(notice.message, /오늘 사용 한도/);
  assert.deepEqual(saves.map(save => save.role), ['user']);
  await session.send('second');
  // The session still passes the notice along; services/ai/chat.js drops `local` turns.
  assert.equal(histories[1].find(message => message.local)?.message, notice.message);
});

test('an empty reply is reported, not saved as an answer', async () => {
  const { session, saves } = fixture({ chatStream: async () => '   ' });
  await session.send('question');
  assert.deepEqual(saves.map(save => save.role), ['user']);
  assert.equal(session.getSnapshot().messages.at(-1).local, true);
});

test('a context builder runs at send time, with the citation style and topic passed through', async () => {
  let seen;
  let page = 1;
  const { session } = fixture({ chatStream: async (_t, context, _h, _chunk, options) => { seen = { context, ...options }; return 'ok'; } });
  const promise = session.send('q', { sourceContext: () => `page ${page}`, citationStyle: 'page', topicTitle: 'Doc' });
  page = 2;
  await promise;
  assert.equal(seen.context, 'page 1');
  assert.equal(seen.citationStyle, 'page');
  assert.equal(seen.topicTitle, 'Doc');
});

test('error notices are mapped from the failure kind', () => {
  assert.match(chatErrorMessage({ code: 'blocked' }), /답할 수 없어요/);
  assert.match(chatErrorMessage({ status: 429 }), /잠시 후/);
  assert.match(chatErrorMessage(new TypeError('Failed to fetch')), /가져오지 못했어요/);
});

test('clearing hides the conversation at once and deletes it only when the undo window closes', async () => {
  const cleared = [];
  const { session, timers } = fixture({ clearChatLogs: async (sourceId) => { cleared.push(sourceId); } });
  await session.send('question');
  assert.equal(session.clear(), true);
  assert.deepEqual(session.getSnapshot().messages, []);
  assert.equal(session.getSnapshot().clearPending, true);
  assert.deepEqual(cleared, []);
  timers.elapse();
  await settle();
  assert.deepEqual(cleared, [1]);
  assert.equal(session.getSnapshot().clearPending, false);
  assert.deepEqual(session.getSnapshot().messages, []);
});

test('undo brings the conversation back, including an answer that finished while hidden', async () => {
  const reply = deferred();
  let signal;
  const cleared = [];
  const { session, timers } = fixture({
    chatStream: (_t, _c, _h, _chunk, options) => { signal = options.signal; return reply.promise; },
    clearChatLogs: async () => { cleared.push('x'); },
  });
  const sending = session.send('question');
  assert.equal(session.clear(), true);
  assert.equal(session.getSnapshot().loading, false);
  assert.equal(signal.aborted, false);
  reply.resolve('late answer');
  await sending;
  assert.deepEqual(session.getSnapshot().messages, []);
  assert.equal(session.undoClear(), true);
  assert.deepEqual(session.getSnapshot().messages.map(message => message.message), ['question', 'late answer']);
  timers.elapse();
  await settle();
  assert.deepEqual(cleared, []);
});

test('the clear aborts an in-flight answer only when it commits', async () => {
  const reply = deferred();
  let signal;
  const { session, saves, timers } = fixture({ chatStream: (_t, _c, _h, _chunk, options) => { signal = options.signal; return reply.promise; } });
  const sending = session.send('question');
  session.clear();
  assert.equal(signal.aborted, false);
  timers.elapse();
  await settle();
  assert.equal(signal.aborted, true);
  reply.resolve('late answer');
  await sending;
  await settle();
  assert.deepEqual(session.getSnapshot().messages, []);
  assert.deepEqual(saves.map(save => save.role), ['user']);
  assert.equal(session.undoClear(), false);
});

test('sending during the undo window deletes the old conversation first and keeps the new turn', async () => {
  const order = [];
  const { session } = fixture({
    clearChatLogs: async () => { order.push('delete'); },
    saveChatMessage: async (message, role) => { order.push(`${role}:${message}`); return { id: order.length, message, role }; },
  });
  await session.send('old');
  order.length = 0;
  session.clear();
  await session.send('new');
  assert.equal(order[0], 'delete');
  assert.deepEqual(session.getSnapshot().messages.map(message => message.message), ['new', 'Answer']);
});

test('leaving the source with a clear pending still deletes it; flush commits on page hide', async () => {
  const cleared = [];
  const { session } = fixture({ clearChatLogs: async () => { cleared.push('x'); } });
  await session.send('question');
  session.clear();
  session.cancel();
  await settle();
  assert.deepEqual(cleared, ['x']);

  const other = fixture({ clearChatLogs: async () => { cleared.push('y'); } });
  await other.session.send('question');
  other.session.clear();
  await other.session.flush();
  assert.deepEqual(cleared, ['x', 'y']);
});

test('a failed delete shows the conversation again with a Korean notice', async () => {
  const { session, timers } = fixture({ clearChatLogs: async () => { throw new Error('offline'); } });
  await session.send('question');
  session.clear();
  timers.elapse();
  await settle();
  const messages = session.getSnapshot().messages;
  assert.deepEqual(messages.slice(0, 2).map(message => message.message), ['question', 'Answer']);
  assert.equal(messages.at(-1).local, true);
  assert.match(messages.at(-1).message, /지우지 못했어요/);
});

test('there is nothing to clear in an empty conversation', () => {
  const { session } = fixture();
  assert.equal(session.clear(), false);
  assert.equal(session.getSnapshot().clearPending, false);
});

test('rapid repeated sends start only one paid request', async () => {
  const reply = deferred();
  let calls = 0;
  const { session } = fixture({ chatStream: () => { calls += 1; return reply.promise; } });
  const first = session.send('first');
  await session.send('second');
  reply.resolve('answer');
  await first;
  assert.equal(calls, 1);
});

test('a failed answer save preserves the visible answer without an unsafe duplicate retry', async () => {
  let assistantSaves = 0;
  const { session } = fixture({ saveChatMessage: async (message, role) => {
    if (role === 'assistant') { assistantSaves += 1; throw new Error('response lost'); }
    return { id: 1, message, role };
  } });
  await session.send('question');
  assert.equal(assistantSaves, 1);
  assert.equal(session.getSnapshot().messages.at(-1).message, 'Answer');
  assert.equal(session.getSnapshot().loading, false);
});

test('a cancelled history load can restart after a React StrictMode cleanup', async () => {
  const old = deferred();
  let calls = 0;
  const { session } = fixture({ getChatLogs: () => ++calls === 1 ? old.promise : Promise.resolve([{ message: 'saved' }]) });
  const first = session.loadHistory();
  session.cancel();
  await session.loadHistory();
  old.resolve([{ message: 'stale' }]);
  await first;
  assert.deepEqual(session.getSnapshot().messages, [{ message: 'saved' }]);
});

test('the hidden conversation stays hidden while its delete is in flight', async () => {
  const deleting = deferred();
  const { session, timers } = fixture({ clearChatLogs: () => deleting.promise });
  await session.send('question');
  session.clear();
  const seen = [];
  session.subscribe(() => seen.push(session.getSnapshot().messages.length));
  timers.elapse();
  await settle();
  assert.equal(session.getSnapshot().messages.length, 0);
  assert.equal(session.getSnapshot().loading, true);
  deleting.resolve();
  await settle();
  assert.equal(session.getSnapshot().messages.length, 0);
  assert.ok(seen.every(count => count === 0), `a snapshot showed the old rows: ${seen}`);
});

test('signing out first deletes a conversation cleared just before', async () => {
  const cleared = [];
  const { session, tracker } = fixture({ clearChatLogs: async (_id, options) => {
    cleared.push(options.sessionScope.signal.aborted);
  } });
  await session.send('question');
  session.clear();
  await flushDeferredCommits();
  tracker.updateUser(null);
  session.cancel();
  await settle();
  assert.deepEqual(cleared, [false]);
  await flushDeferredCommits(); // nothing left waiting
  assert.deepEqual(cleared, [false]);
});
