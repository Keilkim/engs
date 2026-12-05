import { gradeSpeechOnDevice } from '../../native/index.js';
import { apiFetch } from '../apiFetch';
import { assertSessionScope, captureSessionScope } from '../sessionScope';

export async function gradePracticeSpeech(userId, card, signal) {
  const scope = await captureSessionScope();
  if (scope.userId !== userId) throw new DOMException('계정이 바뀌었어요.', 'AbortError');
  signal.throwIfAborted();
  const local = await gradeSpeechOnDevice(userId, card);
  signal.throwIfAborted();
  assertSessionScope(scope);
  let score = local.score;
  if (local.provider === 'gemini') {
    const response = await apiFetch('/api/gemini', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal, sessionScope: scope,
      body: JSON.stringify({ ...card, task: 'widget-review-score' }),
    });
    if (!response.ok) throw new Error('채점 결과를 받지 못했어요.');
    ({ score } = await response.json());
  }
  assertSessionScope(scope);
  if (!Number.isInteger(score) || score < 0 || score > 10) throw new Error('채점 결과를 확인해 주세요.');
  return score;
}
