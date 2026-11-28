import test from 'node:test';
import assert from 'node:assert/strict';
import { AUTH_MESSAGES, authErrorKind, authErrorMessage } from './authMessages.js';

test('authErrorKind: sorts failures by code, status and message', () => {
  assert.equal(authErrorKind({ message: 'Email not confirmed' }), 'unconfirmed');
  assert.equal(authErrorKind({ code: 'email_not_confirmed' }), 'unconfirmed');
  assert.equal(authErrorKind({ message: 'Invalid login credentials' }), 'invalid');
  assert.equal(authErrorKind({ code: 'invalid_credentials' }), 'invalid');
  assert.equal(authErrorKind({ message: 'User already registered' }), 'exists');
  assert.equal(authErrorKind({ code: 'user_already_exists' }), 'exists');
  assert.equal(authErrorKind({ code: 'weak_password', message: 'Password should be at least 8 characters' }), 'weakPassword');
  assert.equal(authErrorKind({ status: 429, message: 'Request rate limit reached' }), 'rateLimit');
  assert.equal(authErrorKind({ name: 'TypeError', message: 'Failed to fetch' }), 'network');
  assert.equal(authErrorKind({ message: 'boom' }, { online: false }), 'network');
  assert.equal(authErrorKind({ message: 'Something odd' }), 'unknown');
  assert.equal(authErrorKind(null), 'unknown');
});

test('authErrorMessage: always Korean, with the caller\'s line for unknown failures', () => {
  assert.equal(authErrorMessage({ message: 'Invalid login credentials' }), AUTH_MESSAGES.invalid);
  assert.equal(authErrorMessage({ message: 'Something odd' }), AUTH_MESSAGES.unknown);
  assert.equal(authErrorMessage({ message: 'Something odd' }, { fallback: '로그인하지 못했어요.' }), '로그인하지 못했어요.');
  for (const message of Object.values(AUTH_MESSAGES)) assert.match(message, /[가-힣]/);
});
