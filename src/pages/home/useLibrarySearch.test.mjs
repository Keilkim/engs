import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyKindOf, searchLibrary } from './useLibrarySearch.js';

const sources = [
  { id: 1, title: 'Friends S01E01', pinned: true },
  { id: 2, title: 'A Short History of Tea', pinned: false },
  { id: 3, title: null, pinned: true },
];

test('an empty or blank query returns the whole pool', () => {
  assert.deepEqual(searchLibrary(sources, '').map(s => s.id), [1, 2, 3]);
  assert.deepEqual(searchLibrary(sources, '   ').map(s => s.id), [1, 2, 3]);
});

test('titles match case-insensitively, ignoring surrounding spaces', () => {
  assert.deepEqual(searchLibrary(sources, '  HISTORY ').map(s => s.id), [2]);
});

test('favorites narrow before the query, and untitled rows never match a query', () => {
  assert.deepEqual(searchLibrary(sources, '', { favoritesOnly: true }).map(s => s.id), [1, 3]);
  assert.deepEqual(searchLibrary(sources, 'friends', { favoritesOnly: true }).map(s => s.id), [1]);
  assert.deepEqual(searchLibrary(sources, 'tea', { favoritesOnly: true }).map(s => s.id), []);
});

test('the empty message names the favorites filter when it alone hides a match', () => {
  assert.equal(emptyKindOf(sources, ''), 'library');
  assert.equal(emptyKindOf(sources, '', { favoritesOnly: true }), 'favorites');
  assert.equal(emptyKindOf(sources, 'tea', { favoritesOnly: true }), 'search-favorites');
  assert.equal(emptyKindOf(sources, 'coffee', { favoritesOnly: true }), 'search');
  assert.equal(emptyKindOf(sources, 'coffee'), 'search');
});
