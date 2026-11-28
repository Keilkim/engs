import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { UI_LANGUAGE, lookupEntry, translate } from './translate.js';

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '..');
const table = {
  ...JSON.parse(readFileSync(join(here, 'translations/ui.json'), 'utf8')),
  onboarding: JSON.parse(readFileSync(join(here, 'translations/onboarding.json'), 'utf8')),
};

test('translate: renders the interface language, Korean', () => {
  const sample = { nav: { back: { en: 'Back', ko: '뒤로' } } };
  assert.equal(UI_LANGUAGE, 'ko');
  assert.equal(translate(sample, 'nav.back'), '뒤로');
  assert.equal(translate(sample, 'nav.back', { language: 'en' }), 'Back');
});

test('translate: falls back to English, then to the given fallback', () => {
  const sample = { a: { onlyEn: { en: 'Hi' }, empty: { en: '', ko: '' } } };
  assert.equal(translate(sample, 'a.onlyEn'), 'Hi');
  assert.equal(translate(sample, 'a.empty', { fallback: 'x' }), 'x');
  assert.equal(translate(sample, 'a.missing', { fallback: 'x' }), 'x');
  assert.equal(translate(sample, 'a', { fallback: 'x' }), 'x');
  assert.equal(translate(sample, '', { fallback: 'x' }), 'x');
  assert.equal(lookupEntry(sample, 'a.onlyEn.en'), null);
});

function leaves(node, path = []) {
  if (node && typeof node === 'object' && ('en' in node || 'ko' in node)) return [[path.join('.'), node]];
  return Object.entries(node || {}).flatMap(([key, value]) => leaves(value, [...path, key]));
}

test('every translation has Korean copy', () => {
  const missing = leaves(table).filter(([, entry]) => typeof entry.ko !== 'string' || !entry.ko.trim()).map(([key]) => key);
  assert.deepEqual(missing, []);
});

function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(jsx?|tsx?)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [path] : [];
  });
}

test('every literal key the code asks for exists, so no screen silently falls back to inline English', () => {
  const pattern = /(?:textKey=\{?|\b(?:t|ko)\()\s*["']([a-zA-Z]+\.[\w.]+)["']/g;
  const unknown = [];
  for (const file of sourceFiles(src)) {
    for (const [, key] of readFileSync(file, 'utf8').matchAll(pattern)) {
      if (!lookupEntry(table, key)) unknown.push(`${relative(src, file)}: ${key}`);
    }
  }
  assert.deepEqual(unknown, []);
});
