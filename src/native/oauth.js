import { AuthClient } from '@supabase/supabase-js';
import { callPlugin } from './platform.js';

export async function authenticateProvider(pkce, appAuth, provider, redirectTo, open) {
  const start = await pkce.signInWithOAuth({
    provider, options: { redirectTo, skipBrowserRedirect: true },
  });
  if (start.error) throw start.error;
  const callback = await open(start.data.url);
  if (callback?.cancelled) throw new DOMException('로그인을 취소했어요.', 'AbortError');
  if (!callback?.code) throw new Error('로그인 결과를 받지 못했어요.');
  const exchanged = await pkce.exchangeCodeForSession(callback.code);
  if (exchanged.error) throw exchanged.error;
  const { access_token, refresh_token } = exchanged.data.session;
  const saved = await appAuth.setSession({ access_token, refresh_token });
  if (saved.error) throw saved.error;
}

export async function signIn(appAuth, provider) {
  // Only this login uses PKCE. The verifier stays in the initiating app; password
  // recovery emails and ordinary web logins retain their existing session flow.
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
  const pkce = new AuthClient({
    url: new URL('/auth/v1', import.meta.env.VITE_SUPABASE_URL).href,
    headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}` },
    storageKey: 'orange-dust:native-oauth', flowType: 'pkce',
    persistSession: false, autoRefreshToken: false, detectSessionInUrl: false,
  });
  try {
    await authenticateProvider(pkce, appAuth, provider, new URL('/ios-auth.html', window.location.origin).href,
      url => callPlugin('NativeAuth', 'authenticate', { url }));
  } finally {
    await pkce.stopAutoRefresh();
  }
}
