import test from 'node:test';
import assert from 'node:assert/strict';
import { FAILURE_LINES, userFacingMessage } from './userMessage.js';

test('userFacingMessage: a line written for the learner is shown as is', () => {
  const line = 'PDF를 가져오지 못했어요. 링크를 확인해 주세요.';
  assert.equal(userFacingMessage(new Error(line), { fallback: 'x' }), line);
  assert.equal(userFacingMessage(line), line);
});

test('userFacingMessage: a system message is never shown raw', () => {
  const fallback = '자료를 추가하지 못했어요.';
  assert.equal(userFacingMessage(new Error('new row violates row-level security policy'), { fallback, online: true }), fallback);
  assert.equal(userFacingMessage(new TypeError('Failed to fetch'), { fallback, online: true }), FAILURE_LINES.network);
  assert.equal(userFacingMessage({ message: 'The object exceeded the maximum allowed size', statusCode: '413' }, { fallback, online: true }), FAILURE_LINES.tooLarge);
  assert.equal(userFacingMessage({ message: 'JWT expired' }, { fallback, online: true }), FAILURE_LINES.session);
  assert.equal(userFacingMessage(new Error('anything'), { fallback, online: false }), FAILURE_LINES.network);
});

test('userFacingMessage: without a fallback an unknown failure still reads as Korean', () => {
  assert.equal(userFacingMessage(new Error('boom'), { online: true }), FAILURE_LINES.unknown);
  assert.equal(userFacingMessage(null, { online: true }), FAILURE_LINES.unknown);
});
