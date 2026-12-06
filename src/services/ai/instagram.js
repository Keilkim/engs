import { apiFetch } from '../apiFetch';
import { buildWhisperConfirm } from './youtube';

export function instagramCaptionConfirm() {
  const options = buildWhisperConfirm(0);
  return { ...options, message: '인스타그램 공식 플레이어에서 공개 영상을 가져와 OpenAI Whisper로 영어 자막을 만들어요. 비용은 영상 1분당 약 $0.006이에요.' };
}

export async function transcribeInstagram(url, signal, sessionScope) {
  const response = await apiFetch('/api/whisper', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider: 'instagram', url, language: 'en' }),
    signal, sessionScope,
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw Object.assign(new Error(body.error || '인스타그램 자막을 만들지 못했어요.'), { status: response.status });
  }
  return response.json();
}
