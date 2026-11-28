import { createContext, Fragment, useContext, useEffect, useState } from 'react';
import { supabase } from '../services/supabase';
import { sessionScopeReady } from '../services/sessionScope';
import { retainHomeCache } from '../services/homeCache';
import { startNativeApp } from '../native/index.js';
import BuddyLoader from '../components/BuddyLoader';

const AuthContext = createContext({});

// This hook only reads the stable module context; it does not hold refresh state.
// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  return useContext(AuthContext);
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    let authEvents = 0;
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (_event, session) => {
        authEvents += 1;
        if (active) setUser(session?.user ?? null);
      }
    );
    const initialVersion = authEvents;
    // 현재 세션 확인 — 실패(예: env 미설정)해도 로딩이 멈추지 않도록 catch/finally.
    // 세션 스코프도 준비된 뒤에 화면을 열어야 계정별 캐시를 첫 렌더부터 읽는다.
    const sessionRead = supabase.auth
      .getSession()
      .then(({ data: { session } }) => {
        if (active && authEvents === initialVersion) setUser(session?.user ?? null);
      })
      .catch(() => {
        if (active && authEvents === initialVersion) setUser(null);
      });
    Promise.all([sessionRead, sessionScopeReady]).finally(() => {
      if (active) setLoading(false);
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  // Home's IndexedDB cache follows the signed-in account like the Web Storage
  // caches do (sessionScope): sign-out, account deletion, account switches and
  // sign-outs in other tabs all end up here and drop every other account's copy.
  const userId = user?.id ?? null;
  useEffect(() => {
    if (!loading) retainHomeCache(userId);
  }, [loading, userId]);

  // In the iOS app: widget answers are recorded and the badge, reminder and widget
  // follow this account (cleared on sign-out). Nothing happens on the web.
  useEffect(() => {
    if (!loading) startNativeApp(userId);
  }, [loading, userId]);

  const value = {
    user,
    loading,
    isAuthenticated: !!user,
  };

  return (
    <AuthContext.Provider value={value}>
      {loading ? <BuddyLoader fullScreen /> : (
        <Fragment key={user?.id ?? 'signed-out'}>{children}</Fragment>
      )}
    </AuthContext.Provider>
  );
}
