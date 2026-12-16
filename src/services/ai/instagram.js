import { apiFetch } from '../apiFetch';
import { assertSessionScope, captureSessionScope } from '../sessionScope';
import { supabase } from '../supabase';
import { userFacingMessage } from '../../i18n/userMessage';

const APP_LOGIN = '앱 로그인이 만료됐어요. 앱에 다시 로그인해 주세요.';

async function requestInstagram(path, body, signal, scope) {
  const sessionScope = scope ?? await captureSessionScope();
  const send = () => apiFetch(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal, sessionScope,
  });
  let response = await send();
  // Both routes reserve 401 for the app's auth check, before any media or
  // paid work. Never retry a transcription on an upstream or network failure.
  if (response.status === 401) {
    signal?.throwIfAborted();
    assertSessionScope(sessionScope);
    const { data, error } = await supabase.auth.refreshSession();
    signal?.throwIfAborted();
    assertSessionScope(sessionScope);
    if (error && (error.status === 0 || error.status === 429 || error.status >= 500)) {
      throw Object.assign(new Error('앱 로그인 상태를 확인하지 못했어요. 잠시 후 다시 시도해 주세요.'), { status: 503 });
    }
    if (!error && data?.session?.user?.id === sessionScope.userId) response = await send();
  }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    const message = response.status === 401 ? APP_LOGIN : userFacingMessage(data.error, {
      fallback: '인스타그램 영상을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.',
    });
    throw Object.assign(new Error(message), { status: response.status });
  }
  return response.json();
}

export const getInstagramPlayback = (url, signal) => requestInstagram('/api/instagram-video', { url }, signal);
export const transcribeInstagram = (url, signal, scope) =>
  requestInstagram('/api/whisper', { provider: 'instagram', url, language: 'en' }, signal, scope);
