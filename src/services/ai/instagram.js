import { apiFetch } from '../apiFetch';

async function requestInstagram(path, body, signal, sessionScope) {
  const response = await apiFetch(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal, sessionScope,
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw Object.assign(new Error(data.error || '인스타그램 영상을 불러오지 못했어요.'), { status: response.status });
  }
  return response.json();
}

export const getInstagramPlayback = (url, signal) => requestInstagram('/api/instagram-video', { url }, signal);
export const transcribeInstagram = (url, signal, scope) =>
  requestInstagram('/api/whisper', { provider: 'instagram', url, language: 'en' }, signal, scope);
