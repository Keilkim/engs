// The iOS app's native rules, run without a device: plugin detection and its web
// fallback, iOS speech's callback contract, the reminder plan, the widget deck, and
// widget answers coming back (idempotently) through the review write.
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const bundle = await build({
  stdin: {
    contents: `export * from './platform.js'; export * from './speech.js'; export * from './reminders.js';
      export * from './deck.js'; export * from './surfaces.js'; export * from './links.js';
      export { nextReviewState, reviewAlreadyRecorded } from '../services/reviewPractice.js';`,
    resolveDir: fileURLToPath(new URL('.', import.meta.url)),
  },
  bundle: true, write: false, format: 'esm', platform: 'node',
  // Plugins never load in these tests: every case passes its own loader.
  external: ['@capacitor/*', '@capacitor-community/*'],
});
const native = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const { createPlatform, createNativeSpeech, reminderText, reminderPlan, normalizeReminder, REMINDER_IDS, deckCard, buildDeck,
  todayProgress, reconcileAnswers, createReviewSurfaces, widgetBatches, appPathFor, signedOutDeck, nextReviewState,
  reviewAlreadyRecorded } = native;

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

// ---- platform: detection and fallback ----

const appWith = (plugins, { native: isNative = true } = {}) => ({
  isNativePlatform: () => isNative,
  PluginHeaders: Object.entries(plugins).map(([name, methods]) => ({ name, methods: methods.map(method => ({ name: method, rtype: 'promise' })) })),
  isPluginAvailable: name => name in plugins,
});

test('on the web nothing is native, nothing is available, nothing loads', async () => {
  let loaded = 0;
  for (const bridge of [() => undefined, () => ({}), () => appWith({ Haptics: ['impact'] }, { native: false })]) {
    const platform = createPlatform({ bridge, loaders: { Haptics: () => { loaded += 1; return { Haptics: {} }; } } });
    assert.equal(platform.isNative(), false);
    assert.equal(platform.isPluginAvailable('Haptics'), false);
    assert.equal(await platform.callPlugin('Haptics', 'impact', {}, 'web'), 'web');
  }
  assert.equal(loaded, 0);
});

test('an older installed app without the plugin or the method falls back instead of throwing', async () => {
  let called = 0;
  const loaders = { ReviewWidget: () => ({ ReviewWidget: { setDeck: () => { called += 1; return 'ok'; }, setBadge: () => { called += 1; } } }) };
  const old = createPlatform({ bridge: () => appWith({ App: ['addListener'] }), loaders });
  assert.equal(old.isNative(), true);
  assert.equal(old.isPluginAvailable('ReviewWidget'), false);
  assert.equal(await old.callPlugin('ReviewWidget', 'setDeck', {}, 'fallback'), 'fallback');

  const partial = createPlatform({ bridge: () => appWith({ ReviewWidget: ['setDeck'] }), loaders });
  assert.equal(partial.isPluginAvailable('ReviewWidget'), true);
  assert.equal(partial.isPluginAvailable('ReviewWidget', 'setDeck'), true);
  assert.equal(partial.isPluginAvailable('ReviewWidget', 'setBadge'), false);
  assert.equal(await partial.callPlugin('ReviewWidget', 'setBadge', { count: 1 }, 'fallback'), 'fallback');
  assert.equal(await partial.callPlugin('ReviewWidget', 'setDeck', {}, 'fallback'), 'ok');
  assert.equal(called, 1);
});

test('widget consent and bridge availability match each installed grading implementation', () => {
  const previous = globalThis.Capacitor;
  try {
    const sessionMethods = ['getVoiceSessionRequest', 'finishVoiceSession'];
    for (const [methods, consent, sessionAvailable, provider] of [
      [sessionMethods, { granted: true, gradingProvider: 'gemini' }, true, 'gemini'],
      [sessionMethods, { granted: true, gradingProvider: 'apple' }, true, 'apple'],
      [sessionMethods, { granted: true }, true, 'appleWithGeminiFallback'],
      [[], { granted: true }, false, 'apple'],
      [['getVoiceSessionRequest'], {}, false, 'apple'],
      [['finishVoiceSession'], {}, false, 'apple'],
    ]) {
      globalThis.Capacitor = appWith({ ReviewWidget: ['getVoiceConsent', 'revokeVoiceConsent', ...methods] });
      assert.equal(native.widgetVoiceSessionAvailable(), sessionAvailable);
      assert.equal(native.widgetVoiceGradingProvider(consent), provider);
    }
  } finally {
    globalThis.Capacitor = previous;
  }
});

test('a plugin that fails to load or rejects resolves to the fallback, and loading can be tried again', async () => {
  let attempts = 0;
  const platform = createPlatform({
    bridge: () => appWith({ Haptics: ['impact'] }),
    loaders: { Haptics: () => { attempts += 1; if (attempts === 1) throw new Error('chunk failed'); return { Haptics: { impact: () => Promise.reject(new Error('no')) } }; } },
  });
  assert.equal(await platform.callPlugin('Haptics', 'impact', {}, 'fallback'), 'fallback');
  assert.equal(await platform.callPlugin('Haptics', 'impact', {}, 'fallback'), 'fallback');
  assert.equal(attempts, 2);
});

test('a bridge that throws is treated as the web', () => {
  const platform = createPlatform({ bridge: () => { throw new Error('boom'); } });
  assert.equal(platform.isNative(), false);
  assert.equal(platform.isPluginAvailable('App'), false);
});

test('a plugin proxy that answers `then` is still handed over as the plugin', async () => {
  const proxy = new Proxy({}, { get: (_, prop) => (prop === 'ping' ? () => 'pong' : () => { throw new Error(`native ${String(prop)}`); }) });
  const platform = createPlatform({ bridge: () => appWith({ X: ['ping'] }), loaders: { X: () => ({ X: proxy }) } });
  assert.equal(await platform.callPlugin('X', 'ping', undefined, 'fallback'), 'pong');
});

// ---- iOS speech: same contract as the web's tts.ts ----

function fakeEngine() {
  const calls = [];
  const plugin = {
    speak: options => new Promise((resolve, reject) => calls.push({ options, resolve, reject })),
    stop: () => { calls.forEach(call => call.resolve()); return Promise.resolve(); },
  };
  return { calls, speech: createNativeSpeech({ available: () => true, load: async () => ({ plugin }) }) };
}

function recorder() {
  const events = [];
  return { events, options: { onStart: () => events.push('start'), onEnd: () => events.push('end'), onError: event => events.push(`error:${event.error}`) } };
}

test('speech reports start then end, once each', async () => {
  const { calls, speech } = fakeEngine();
  const { events, options } = recorder();
  assert.equal(speech.speak('hello', options), true);
  assert.equal(speech.isSpeaking(), true);
  await tick();
  assert.equal(calls[0].options.lang, 'en-US');
  assert.equal(calls[0].options.queueStrategy, 0);
  calls[0].resolve();
  await tick();
  calls[0].resolve();
  await tick();
  assert.deepEqual(events, ['start', 'end']);
  assert.equal(speech.isSpeaking(), false);
});

test('new speech or a stop ends the call before it (its onEnd runs once)', async () => {
  const { calls, speech } = fakeEngine();
  const first = recorder();
  const second = recorder();
  speech.speak('one', first.options);
  await tick();
  speech.speak('two', second.options);
  assert.deepEqual(first.events, ['start', 'end']);
  await tick();
  calls[0].resolve();
  await tick();
  assert.deepEqual(first.events, ['start', 'end']);
  speech.stop();
  await tick();
  assert.deepEqual(second.events, ['start', 'end']);
  assert.equal(speech.isSpeaking(), false);
  assert.equal(speech.speak('', recorder().options), false);
});

test('a refused request is tried once more, then reported once', async () => {
  const { calls, speech } = fakeEngine();
  const { events, options } = recorder();
  speech.speak('hello', options);
  await tick();
  calls[0].reject(new Error('busy'));
  await tick();
  assert.equal(calls.length, 2);
  calls[1].reject(new Error('busy'));
  await tick();
  assert.deepEqual(events, ['start', 'error:synthesis-failed']);
  assert.equal(speech.isSpeaking(), false);
});

// ---- reminder ----

test('the reminder says how many are waiting today, gently otherwise', () => {
  assert.equal(reminderText(3), '오늘 복습 3개가 기다려요');
  assert.equal(reminderText(0), '오늘의 복습이 기다려요');
  assert.equal(reminderText(null), '오늘의 복습이 기다려요');
});

test('stored choices are read safely, 20:00 and off by default', () => {
  assert.deepEqual(normalizeReminder(null), { enabled: false, time: '20:00' });
  assert.deepEqual(normalizeReminder({ enabled: true, time: '7:5' }), { enabled: true, time: '20:00' });
  assert.deepEqual(normalizeReminder({ enabled: 'yes', time: '07:30' }), { enabled: false, time: '07:30' });
});

test('the plan: off plans nothing; on plans each day at the chosen time', () => {
  const morning = new Date(2026, 10, 29, 9, 0);
  assert.deepEqual(reminderPlan({ enabled: false, time: '20:00' }, 4, morning), []);
  const plan = reminderPlan({ enabled: true, time: '20:00' }, 4, morning);
  assert.equal(plan.length, REMINDER_IDS.length);
  assert.deepEqual(plan.map(item => item.id), REMINDER_IDS);
  assert.equal(plan[0].body, '오늘 복습 4개가 기다려요');
  assert.ok(plan.slice(1).every(item => item.body === '오늘의 복습이 기다려요'));
  plan.forEach((item, day) => {
    assert.equal(item.at.getHours(), 20);
    assert.equal(item.at.getMinutes(), 0);
    assert.equal(item.at.getDate(), new Date(2026, 10, 29 + day).getDate());
  });
});

test('today is skipped once its time has passed or when nothing is due', () => {
  const evening = new Date(2026, 10, 29, 21, 0);
  assert.equal(reminderPlan({ enabled: true, time: '20:00' }, 4, evening)[0].at.getDate(), 30);
  const morning = new Date(2026, 10, 29, 9, 0);
  assert.equal(reminderPlan({ enabled: true, time: '20:00' }, 0, morning)[0].at.getDate(), 30);
  // Unknown count (just turned on away from Home): today still nudges, gently.
  const unknown = reminderPlan({ enabled: true, time: '20:00' }, null, morning);
  assert.equal(unknown[0].at.getDate(), 29);
  assert.equal(unknown[0].body, '오늘의 복습이 기다려요');
});

// ---- widget deck ----

const word = (id, selected, analysis, extra = {}) => ({
  id, status: 'active', annotation: { id: `a${id}`, selected_text: selected, ai_analysis_json: JSON.stringify(analysis) }, ...extra,
});

test('a saved word becomes a word card with its base form and meaning', () => {
  assert.deepEqual(deckCard(word(1, 'went', { isVocabulary: true, lemma: 'go', definition: '가다' })), {
    reviewId: '1', annotationId: 'a1', word: 'went', lemma: 'go', definition: '가다', kind: 'word',
  });
  // The base form is left out when it is the word itself.
  assert.equal(deckCard(word(2, 'postpone', { isVocabulary: true, lemma: 'postpone', definition: '미루다' })).lemma, '');
  // Nothing to ask without a meaning.
  assert.equal(deckCard(word(3, 'blank', { isVocabulary: true })), null);
});

test('a saved sentence becomes one pattern card of its expressions', () => {
  const card = deckCard(word(4, 'I used to run every day.', {
    type: 'grammar', translation: '나는 매일 달리곤 했다.',
    patterns: [{ words: ['used to'], explanation: '예전에 ~하곤 했다', spans: ['used to'] }],
  }));
  assert.equal(card.kind, 'pattern');
  assert.equal(card.reviewId, '4');
  assert.ok(card.word.includes('used to'));
  assert.equal(card.definition, '예전에 ~하곤 했다');
  assert.equal(card.lemma, '');
});

test('the deck keeps every scheduled card in order beyond the first 20, dropping empty and repeated cards', () => {
  const items = Array.from({ length: 30 }, (_, index) => word(index + 1, `word${index + 1}`, { isVocabulary: true, definition: `뜻${index + 1}` }));
  items.splice(1, 0, word(1, 'word1', { isVocabulary: true, definition: '뜻1' }), word(99, 'empty', { isVocabulary: true }));
  const deck = buildDeck(items, { done: 2, target: 5 }, { now: new Date('2026-11-29T10:00:00Z') });
  assert.equal(deck.cards.length, 30);
  assert.equal(deck.cards.at(-1).reviewId, '30');
  assert.deepEqual(deck.cards.slice(0, 3).map(card => card.reviewId), ['1', '2', '3']);
  assert.deepEqual(deck.progress, { done: 2, target: 5 });
  assert.equal(deck.updatedAt, '2026-11-29T10:00:00.000Z');
  assert.deepEqual(buildDeck([], null).progress, { done: 0, target: 0 });
});

test("the deck carries all of today's due cards, not just the ones it holds", () => {
  const items = Array.from({ length: 25 }, (_, index) => word(index + 1, `word${index + 1}`, { isVocabulary: true, definition: `뜻${index + 1}` }));
  const deck = buildDeck(items, { done: 0, target: 5 }, { dueCount: 30 });
  assert.equal(deck.cards.length, 25);
  assert.equal(deck.dueCount, 30);
  assert.equal(deck.signedIn, true);
  // Due cards the deck could not hold (none chosen today) are still counted.
  assert.equal(buildDeck([], null, { dueCount: 4 }).dueCount, 4);
  // Never fewer than the cards it holds; without a count, the cards themselves.
  assert.equal(buildDeck(items.slice(0, 3), null, { dueCount: 1 }).dueCount, 3);
  assert.equal(buildDeck(items.slice(0, 3), null).dueCount, 3);
});

test('signed out, the deck says so instead of "all done"', () => {
  const deck = signedOutDeck(new Date('2026-11-29T10:00:00Z'));
  assert.deepEqual(deck, { cards: [], progress: { done: 0, target: 0 }, dueCount: 0, signedIn: false, updatedAt: '2026-11-29T10:00:00.000Z' });
});

test("the deck's progress is Home's 오늘 gauge", () => {
  const now = new Date(2026, 10, 29, 12);
  assert.deepEqual(todayProgress({ '2026-11-29': 2 }, 5, 10, now), { done: 2, target: 5 });
  // Fewer cards left than the target: finishing them is the day's target.
  assert.deepEqual(todayProgress({ '2026-11-29': 2 }, 5, 1, now), { done: 2, target: 3 });
  assert.deepEqual(todayProgress(null, 5, 0, now), { done: 0, target: 5 });
});

test('a day with nothing due still has saved words, then the same three samples for an empty library', () => {
  const active = dueRows([8, 9]);
  const groups = widgetBatches(active, [], { size: 5, newLimit: 2 });
  const deck = buildDeck(groups.daily, {}, groups);
  assert.equal(deck.dueCount, 0);
  assert.equal(deck.sample, false);
  assert.deepEqual(deck.practiceCards.map(card => card.reviewId), ['8', '9']);
  assert.equal(deck.practiceCards[0].distractor, deck.practiceCards[1].definition);
  const empty = buildDeck([], {});
  assert.equal(empty.sample, true);
  assert.deepEqual(empty.practiceCards.map(card => card.word), ['postpone', 'figure out', 'reservation']);
});

test('a zero new-card allowance still offers learned words for practice', () => {
  const active = dueRows([1, 2, 3]);
  active[1].last_reviewed = '2026-11-28';
  const groups = widgetBatches(active, active.slice(0, 2), { size: 5, newLimit: 0 });
  assert.deepEqual(groups.daily.map(item => item.id), [2]);
  assert.deepEqual(groups.practice.map(item => item.id), [3]);
});

test('widget recognition finishes quiet answers and tolerates pauses and steady noise', { skip: process.platform !== 'darwin' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'widget-speech-'));
  const root = fileURLToPath(new URL('../../', import.meta.url));
  try {
    const bin = join(dir, 'check');
    execFileSync('xcrun', ['swiftc', 'ios/App/App/WidgetSpeechEndpoint.swift', 'ios/Tests/WidgetSpeechEndpointChecks.swift', '-o', bin], { cwd: root });
    execFileSync(bin);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Swift plays JS decks through recall, choices, multi-part grading and single-card repeats', { skip: process.platform !== 'darwin' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'widget-practice-'));
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const sentence = word(5, 'I used to run every day.', { type: 'grammar', patterns: [
    { words: ['used to'], explanation: '예전에 하곤 했다', spans: ['used to'] },
    { words: ['every day'], explanation: '매일', spans: ['every day'] },
  ] });
  const saved = word(6, 'postpone', { isVocabulary: true, definition: '미루다' });
  const decks = [buildDeck([sentence], {}, { practice: [saved], ownerId: 'learner' }),
    buildDeck([], {}, { practice: [saved], ownerId: 'learner' }), signedOutDeck(),
    buildDeck([], {}, { ownerId: 'other' }), { cards: [deckCard(saved)] }];
  try {
    const bin = join(dir, 'check');
    execFileSync('xcrun', ['swiftc', 'ios/App/Shared/ReviewDeckStore.swift', 'ios/App/Shared/WidgetPractice.swift',
      'ios/App/Shared/VoiceCaptureStatus.swift', 'ios/App/ReviewWidgetExtension/ReviewWidgetModel.swift',
      'ios/Tests/WidgetPracticeChecks.swift', '-o', bin], { cwd: root });
    execFileSync(bin, { input: JSON.stringify(decks) });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- widget answers ----

// A tiny server with the review write's own rules (reviewAlreadyRecorded, nextReviewState)
// and a clock: `review` is the review screen grading now, `record` a widget answer
// recorded now through the same write, with the time it was given.
const localDay = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

function fakeServer(ids, { now = new Date(2026, 10, 29, 12) } = {}) {
  const clock = { now };
  const cards = new Map(ids.map(id => [id, {
    status: 'active', next_review_date: localDay(clock.now), last_reviewed: null, repetitions: 0, interval_days: 0, ease_factor: 2.5, advanced: 0,
  }]));
  const stats = [];
  let online = true;
  const review = (reviewId, correct, answeredAt = null) => {
    const card = cards.get(reviewId);
    if (reviewAlreadyRecorded(card, localDay(clock.now), answeredAt)) return 'already';
    Object.assign(card, nextReviewState(card, correct, clock.now));
    card.advanced += 1;
    stats.push(correct);
    return 'recorded';
  };
  return {
    cards, stats, clock, review,
    setOnline: value => { online = value; },
    record: async ({ reviewId, correct, at }) => {
      if (!online) return 'retry';
      const card = cards.get(reviewId);
      if (!card || card.status !== 'active') return 'gone';
      return review(reviewId, correct, at);
    },
  };
}

test('answers are recorded oldest first, one per card, and settled ones are reported', async () => {
  const server = fakeServer(['1', '2']);
  const seen = [];
  const result = await reconcileAnswers([
    { reviewId: '2', correct: false, at: '2026-11-29T10:05:00Z' },
    { reviewId: 1, correct: true, at: '2026-11-29T10:00:00Z' },
    { reviewId: '1', correct: false, at: '2026-11-29T10:10:00Z' },
    { reviewId: '', correct: true },
    { reviewId: '3', correct: 'yes' },
  ], answer => { seen.push(answer.reviewId); return server.record(answer); });
  assert.deepEqual(seen, ['1', '2']);
  assert.deepEqual(result, { settled: ['1', '2'], recorded: ['1', '2'] });
  assert.deepEqual(server.stats, [true, false]);
});

test('running the same answers again changes nothing (no second SM-2 step, no second stat)', async () => {
  const server = fakeServer(['1']);
  const answers = [{ reviewId: '1', correct: true, at: '2026-11-29T10:00:00Z' }];
  await reconcileAnswers(answers, server.record);
  const again = await reconcileAnswers(answers, server.record);
  assert.deepEqual(again, { settled: ['1'], recorded: [] });
  assert.equal(server.cards.get('1').advanced, 1);
  assert.deepEqual(server.stats, [true]);
});

test('a widget answer reviewed again on the web before the app opened is not a second SM-2 step', async () => {
  for (const webCorrect of [false, true]) {
    // Day D, 10:00: answered on the widget; the app stays closed, so the card is still due on the web.
    const server = fakeServer(['1'], { now: new Date(2026, 10, 29, 10) });
    const answer = { reviewId: '1', correct: true, at: new Date(2026, 10, 29, 10).toISOString() };
    // 11:00: reviewed on the web (wrong, or a new card right): due again tomorrow.
    server.clock.now = new Date(2026, 10, 29, 11);
    assert.equal(server.review('1', webCorrect), 'recorded');
    assert.equal(server.cards.get('1').next_review_date, '2026-11-30');
    // D+1: the app opens and the widget answer from D comes back.
    server.clock.now = new Date(2026, 10, 30, 9);
    assert.deepEqual(await reconcileAnswers([answer], server.record), { settled: ['1'], recorded: [] });
    assert.equal(server.cards.get('1').advanced, 1);
    assert.deepEqual(server.stats, [webCorrect]);
  }
});

test('a widget answer given after the last review is recorded, even a day later', async () => {
  const server = fakeServer(['1'], { now: new Date(2026, 10, 28, 9) });
  server.review('1', false);
  // Due on D (the 29th), answered on the widget at D 21:00, recorded when the app opens on D+1.
  const answer = { reviewId: '1', correct: true, at: new Date(2026, 10, 29, 21).toISOString() };
  server.clock.now = new Date(2026, 10, 30, 8);
  assert.deepEqual(await reconcileAnswers([answer], server.record), { settled: ['1'], recorded: ['1'] });
  assert.equal(server.cards.get('1').advanced, 2);
});

test('offline or failing answers stay for next time; cards gone from review are cleared', async () => {
  const server = fakeServer(['1', '2']);
  server.cards.get('2').status = 'suspended';
  server.setOnline(false);
  const answers = [{ reviewId: '1', correct: true, at: 'a' }, { reviewId: '2', correct: true, at: 'b' }, { reviewId: '9', correct: true, at: 'c' }];
  assert.deepEqual(await reconcileAnswers(answers, server.record), { settled: [], recorded: [] });
  assert.deepEqual(await reconcileAnswers(answers, () => { throw new Error('boom'); }), { settled: [], recorded: [] });
  server.setOnline(true);
  assert.deepEqual(await reconcileAnswers(answers, server.record), { settled: ['1', '2', '9'], recorded: ['1'] });
});

// ---- the whole loop, with a fake widget ----

function fakeWidget({ deck = true } = {}) {
  const state = { deck: null, badge: null, pending: [], cleared: [], events: [] };
  return {
    state,
    widget: {
      hasDeck: () => deck,
      setDeck: async value => { state.deck = value; state.events.push('setDeck'); return { count: value.cards.length }; },
      setBadge: async count => { state.badge = count; },
      getPendingAnswers: async () => state.pending,
      clearPendingAnswers: async ids => {
        state.cleared.push(ids);
        state.events.push('clear');
        state.pending = state.pending.filter(answer => !ids.includes(String(answer.reviewId)));
      },
    },
  };
}

function surfacesFor({ due, server, widget, reminders = [] }) {
  let rows = due;
  return createReviewSurfaces({
    readDue: async () => rows,
    chooseCards: async (_userId, list) => ({ daily: list, practice: [] }),
    progressFor: async (_userId, left) => ({ done: 5 - left, target: 5 }),
    recordAnswer: async (_userId, answer) => {
      const outcome = await server.record(answer);
      if (outcome === 'recorded') rows = rows.filter(row => String(row.id) !== answer.reviewId);
      return outcome;
    },
    scheduleReminders: async (count, options = {}) => { reminders.push(options.off ? 'off' : count); },
    widget,
    today: () => '2026-11-29',
    now: () => new Date('2026-11-29T10:00:00Z'),
  });
}

const dueRows = ids => ids.map(id => word(id, `w${id}`, { isVocabulary: true, definition: `뜻${id}` }));

test('start: widget answers are recorded and cleared, then the badge, reminder and deck are redrawn', async () => {
  const server = fakeServer(['1', '2', '3']);
  const { state, widget } = fakeWidget();
  const reminders = [];
  state.pending = [{ reviewId: '1', correct: true, at: 'x' }];
  const surfaces = surfacesFor({ due: dueRows([1, 2, 3]), server, widget, reminders });
  await surfaces.refresh('u1');
  assert.deepEqual(state.cleared, [['1']]);
  assert.equal(state.badge, 2);
  assert.deepEqual(reminders, [2]);
  assert.deepEqual(state.deck.cards.map(card => card.reviewId), ['2', '3']);
  assert.deepEqual(state.deck.progress, { done: 3, target: 5 });
  assert.equal(state.deck.dueCount, 2);
  // Resuming again with nothing pending records nothing more.
  await surfaces.refresh('u1');
  assert.equal(server.cards.get('1').advanced, 1);
  assert.deepEqual(server.stats, [true]);
});

test('a due list read before a widget answer was recorded does not count that card again', async () => {
  const server = fakeServer(['1', '2']);
  const { state, widget } = fakeWidget();
  state.pending = [{ reviewId: '1', correct: true, at: 'x' }];
  const surfaces = surfacesFor({ due: dueRows([1, 2]), server, widget });
  await surfaces.refresh('u1');
  await surfaces.sync('u1', { due: dueRows([1, 2]) });
  assert.equal(state.badge, 1);
});

test('signing out clears the badge, the deck and the reminder', async () => {
  const { state, widget } = fakeWidget();
  const reminders = [];
  const surfaces = surfacesFor({ due: dueRows([1]), server: fakeServer(['1']), widget, reminders });
  await surfaces.sync('u1');
  await surfaces.refresh(null);
  assert.equal(state.badge, 0);
  assert.deepEqual(state.deck.cards, []);
  assert.equal(state.deck.signedIn, false);
  assert.deepEqual(reminders, [1, 'off']);
});

test('widget login waits for the saved deck, including on a day with no scheduled cards', async () => {
  const { state, widget } = fakeWidget();
  const surfaces = createReviewSurfaces({
    readDue: async () => [], chooseCards: async () => ({ daily: [], practice: dueRows([7]) }),
    progressFor: async () => ({ done: 5, target: 5 }), scheduleReminders: async () => {},
    widget, today: () => '2026-11-29',
  });
  assert.deepEqual(await surfaces.refresh('learner'), { userId: 'learner', sample: false });
  assert.equal(state.badge, 0);
  assert.equal(state.deck.practiceCards[0].reviewId, '7');
  assert.equal(state.deck.ownerId, 'learner');
});

test('a device write failure keeps the settled answer until the replacement deck is saved', async () => {
  const { state, widget } = fakeWidget();
  const save = widget.setDeck;
  widget.setDeck = async () => null;
  state.pending = [{ reviewId: '1', correct: true, at: '2026-11-29T10:00:00Z' }];
  const server = fakeServer(['1']);
  const surfaces = surfacesFor({ due: dueRows([1]), server, widget });
  assert.equal(await surfaces.refresh('learner'), null);
  assert.equal(state.pending.length, 1);
  widget.setDeck = save;
  await surfaces.refresh('learner');
  assert.equal(state.pending.length, 0);
  assert.equal(server.cards.get('1').advanced, 1);
});

test('syncs asked for while one runs collapse into one more run with the latest list', async () => {
  const { state, widget } = fakeWidget();
  let reads = 0;
  const surfaces = createReviewSurfaces({
    readDue: async () => { reads += 1; await tick(); return dueRows([1, 2, 3]); },
    chooseCards: async (_userId, list) => ({ daily: list, practice: [] }),
    progressFor: async () => ({ done: 0, target: 5 }),
    recordAnswer: async () => 'recorded',
    scheduleReminders: async () => {},
    widget,
    today: () => '2026-11-29',
  });
  surfaces.sync('u1');
  surfaces.sync('u1', { due: dueRows([1]) });
  await surfaces.sync('u1', { due: dueRows([1, 2]) });
  assert.equal(reads, 1);
  assert.equal(state.badge, 2);
});

test('the deck counts every due card even when it holds fewer', async () => {
  const { state, widget } = fakeWidget();
  const ids = Array.from({ length: 30 }, (_, index) => index + 1);
  const surfaces = createReviewSurfaces({
    readDue: async () => dueRows(ids),
    chooseCards: async (_userId, list) => ({ daily: list.slice(0, 20), practice: [] }),
    progressFor: async () => ({ done: 0, target: 5 }),
    recordAnswer: async () => 'recorded',
    scheduleReminders: async () => {},
    widget,
    today: () => '2026-11-29',
  });
  await surfaces.sync('u1');
  assert.equal(state.badge, 30);
  assert.equal(state.deck.cards.length, 20);
  assert.equal(state.deck.dueCount, 30);
});

test('an app without the widget still keeps the badge and reminder', async () => {
  const { state, widget } = fakeWidget({ deck: false });
  const reminders = [];
  const surfaces = surfacesFor({ due: dueRows([1, 2]), server: fakeServer(['1', '2']), widget, reminders });
  await surfaces.sync('u1');
  assert.equal(state.badge, 2);
  assert.equal(state.deck, null);
  assert.deepEqual(reminders, [2]);
});

test('the fresh deck is written before the answers it already counts are cleared', async () => {
  const server = fakeServer(['1', '2']);
  const { state, widget } = fakeWidget();
  state.pending = [{ reviewId: '1', correct: true, at: 'x' }];
  await surfacesFor({ due: dueRows([1, 2]), server, widget }).refresh('u1');
  assert.deepEqual(state.events, ['setDeck', 'clear']);
});

test('an answer that could not be saved stays on the device', async () => {
  const server = fakeServer(['1']);
  server.setOnline(false);
  const { state, widget } = fakeWidget();
  state.pending = [{ reviewId: '1', correct: true, at: 'x' }];
  await surfacesFor({ due: dueRows([1]), server, widget }).refresh('u1');
  assert.deepEqual(state.cleared, []);
  assert.equal(state.pending.length, 1);
});

// ---- links that open the app ----

test('a link that opens the app names a page of the same site', () => {
  const origin = 'https://engs-red.vercel.app';
  assert.equal(appPathFor('orangedust://review', origin), '/review');
  assert.equal(appPathFor('orangedust://widget-login', origin), '/widget-login');
  assert.equal(appPathFor('orangedust://login?from=widget', origin), '/login?from=widget');
  assert.equal(appPathFor('orangedust://auth/callback?code=test', origin), null);
  assert.equal(appPathFor('orangedust://words/abc?x=1', origin), '/words/abc?x=1');
  assert.equal(appPathFor('orangedust://', origin), '/');
  assert.equal(appPathFor('https://engs-red.vercel.app/review', origin), '/review');
  assert.equal(appPathFor('https://example.com/review', origin), null);
  assert.equal(appPathFor('/review', origin), '/review');
  assert.equal(appPathFor('/review', undefined), null);
  assert.equal(appPathFor('not a url', undefined), null);
  assert.equal(appPathFor(undefined, origin), null);
});
