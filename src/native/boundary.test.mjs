// The web and the iOS app share one codebase; these checks keep them from drifting.
// - Shared code (src/** outside src/native/) never imports a Capacitor package: it goes
//   through src/native/index.js, which does nothing on the web and falls back when the
//   installed app lacks a plugin.
// - Shared code reaches src/native/ only through index.js.
// - Inside src/native/, only platform.js loads plugins, and only on demand (import()),
//   so the web bundle never carries them and every call passes its availability check.
// See docs/web-vs-app.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = fileURLToPath(new URL('..', import.meta.url));
const NATIVE = fileURLToPath(new URL('.', import.meta.url));
const CODE = /\.(m?js|jsx|ts|tsx)$/;

function files(dir) {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : CODE.test(name) ? [path] : [];
  });
}

// Every module specifier a file names: static imports and re-exports, side-effect
// imports, dynamic import() and require(). Comments are dropped first, so prose that
// mentions a package does not count.
function specifiers(source) {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\'"`])\/\/.*$/gm, '$1');
  const found = [];
  const patterns = [
    { kind: 'static', re: /\b(?:import|export)\s[^'"`;]*?\bfrom\s*['"`]([^'"`]+)['"`]/g },
    { kind: 'static', re: /\bimport\s*['"`]([^'"`]+)['"`]/g },
    { kind: 'dynamic', re: /\bimport\s*\(\s*['"`]([^'"`]+)['"`]\s*\)/g },
    { kind: 'require', re: /\brequire\s*\(\s*['"`]([^'"`]+)['"`]\s*\)/g },
  ];
  for (const { kind, re } of patterns) {
    for (const match of code.matchAll(re)) found.push({ kind, specifier: match[1] });
  }
  return found;
}

const isCapacitor = specifier => /^@capacitor(-community)?\//.test(specifier);
const isTest = path => /\.test\.m?js$/.test(path);
const shared = files(SRC).filter(path => !path.startsWith(NATIVE) && !isTest(path));
const native = files(NATIVE).filter(path => !isTest(path));
const show = path => relative(SRC, path).split(sep).join('/');

test('the scanner sees every kind of import', () => {
  const found = specifiers(`
    import { A } from '@capacitor/core';
    import '@capacitor/haptics';
    export { B } from "@capacitor-community/text-to-speech";
    const C = await import('@capacitor/app');
    const D = require('@capacitor/local-notifications');
    // import { E } from '@capacitor/not-really';
  `).map(entry => entry.specifier);
  assert.deepEqual(found.sort(), ['@capacitor-community/text-to-speech', '@capacitor/app', '@capacitor/core', '@capacitor/haptics',
    '@capacitor/local-notifications'].sort());
});

test('shared code never imports a Capacitor package directly', () => {
  assert.ok(shared.length > 50, 'the scan found the shared source');
  const offenders = shared.flatMap(path => specifiers(readFileSync(path, 'utf8'))
    .filter(entry => isCapacitor(entry.specifier)).map(entry => `${show(path)} → ${entry.specifier}`));
  assert.deepEqual(offenders, [], 'import it through src/native/index.js instead');
});

test('shared code reaches src/native only through its index', () => {
  const offenders = shared.flatMap(path => specifiers(readFileSync(path, 'utf8'))
    .filter(entry => /(^|\/)native\//.test(entry.specifier) && entry.specifier.startsWith('.'))
    .filter(entry => !/(^|\/)native\/index(\.js)?$/.test(entry.specifier))
    .map(entry => `${show(path)} → ${entry.specifier}`));
  assert.deepEqual(offenders, []);
});

test('inside src/native only platform.js loads plugins, and only on demand', () => {
  const offenders = native.flatMap(path => specifiers(readFileSync(path, 'utf8'))
    .filter(entry => isCapacitor(entry.specifier))
    .filter(entry => !(show(path) === 'native/platform.js' && entry.kind === 'dynamic'))
    .map(entry => `${show(path)} → ${entry.specifier} (${entry.kind})`));
  assert.deepEqual(offenders, []);
});

// On the web, every door in src/native/index.js does nothing and loads nothing: no
// plugin, no Capacitor core, not even the app-only review sync. Every module a call
// could load is replaced by one that records that it ran.
test('on the web, src/native/index.js loads nothing native', async () => {
  const { build } = await import('esbuild');
  const loads = [];
  globalThis.__nativeLoads = loads;
  const record = {
    name: 'record-loads',
    setup(b) {
      b.onResolve({ filter: /^@capacitor(-community)?\// }, args => ({ path: args.path, namespace: 'recorded' }));
      b.onResolve({ filter: /(?:reviewSync|oauth)\.js$/ }, args => ({ path: args.path, namespace: 'recorded' }));
      b.onLoad({ filter: /.*/, namespace: 'recorded' }, args => ({
        contents: `globalThis.__nativeLoads.push(${JSON.stringify(args.path)}); module.exports = {};`,
        loader: 'js',
      }));
    },
  };
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('./index.js', import.meta.url))],
    bundle: true, write: false, format: 'esm', platform: 'neutral', plugins: [record],
  });
  const web = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
  const before = globalThis.Capacitor;
  globalThis.Capacitor = undefined;
  // Each export, called as shared code would on the web. A new export must be added here,
  // so no door is left untested.
  const calls = {
    setVoiceGradeModel: async () => assert.equal(await web.setVoiceGradeModel('u1', 'apple'), false),
    setWidgetReviewDirection: async () => assert.equal(await web.setWidgetReviewDirection('u1', 'meaningToEnglish'), false),
    gradeSpeechOnDevice: async () => assert.deepEqual(await web.gradeSpeechOnDevice('u1', {}), { provider: 'gemini' }),
    practiceMicrophoneAvailable: () => assert.equal(web.practiceMicrophoneAvailable(), false),
    listenForPracticeSpeech: async () => assert.equal(await web.listenForPracticeSpeech('attempt'), null),
    endPracticeSpeech: async () => assert.equal(await web.endPracticeSpeech('attempt'), undefined),
    isNativeApp: () => assert.equal(web.isNativeApp(), false),
    signInNativeOAuth: async () => assert.equal(await web.signInNativeOAuth({}, 'google'), false),
    resumeWidgetMicrophone: async () => assert.equal(await web.resumeWidgetMicrophone('u1'), false),
    prepareReviewWidget: async () => assert.equal(await web.prepareReviewWidget('u1'), null),
    watchWidgetVoiceConsent: () => web.watchWidgetVoiceConsent('u1', () => assert.fail('no voice setting on the web'))(),
    revokeWidgetVoiceConsent: async () => assert.equal(await web.revokeWidgetVoiceConsent('u1'), false),
    nativeSpeechAvailable: () => assert.equal(web.nativeSpeechAvailable(), false),
    isNativeSpeaking: () => assert.equal(web.isNativeSpeaking(), false),
    speakNative: () => assert.equal(web.speakNative('hi', { onStart: () => assert.fail('no native speech on the web') }), false),
    stopNativeSpeech: () => web.stopNativeSpeech(),
    reminderSupported: () => assert.equal(web.reminderSupported(), false),
    readReminderSettings: () => assert.deepEqual(web.readReminderSettings(), { enabled: false, time: '20:00' }),
    saveReminderSettings: async () => assert.equal((await web.saveReminderSettings('u1', { enabled: true })).denied, false),
    startNativeApp: () => web.startNativeApp('u1'),
    syncReviewSurfaces: () => web.syncReviewSurfaces('u1'),
    answerFeedback: () => web.answerFeedback(),
    followAppLinks: () => assert.equal(typeof web.followAppLinks(() => assert.fail('no links on the web')), 'function'),
  };
  try {
    assert.deepEqual(Object.keys(web).sort(), Object.keys(calls).sort(), 'every export of src/native/index.js is called here');
    for (const call of Object.values(calls)) await call();
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.deepEqual(loads, []);
  } finally {
    globalThis.Capacitor = before;
    delete globalThis.__nativeLoads;
  }
});
