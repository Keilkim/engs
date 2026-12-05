import { useState } from 'react';
import { Link, useNavigate, useLocation, Navigate } from 'react-router-dom';
import { signIn, signInWithKakao, signInWithGoogle } from '../../services/auth';
import { authErrorKind, authErrorMessage } from '../../services/authMessages';
import { supabase } from '../../services/supabase';
import { useAuth } from '../../contexts/AuthContext';
import { TranslatableText } from '../../components/translatable';
import AuthStory from '../../components/AuthStory';

export default function Login() {
  const navigate = useNavigate();
  const location = useLocation();
  const { isAuthenticated, loading: authLoading } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [needsConfirm, setNeedsConfirm] = useState(false);
  const [loading, setLoading] = useState(false);
  // Default to "on" unless the user explicitly turned it off (persisted as 'false').
  const [autoLogin, setAutoLogin] = useState(() => {
    return localStorage.getItem('autoLogin') !== 'false';
  });

  // Where to return after a successful login (set by ProtectedRoute).
  const entry = new URLSearchParams(location.search).get('from');
  const widgetReturn = entry === 'widget-voice' ? '/widget-login?voice=1' : entry === 'widget' ? '/widget-login' : null;
  const previous = location.state?.from;
  const from = widgetReturn || (previous?.pathname ? previous.pathname + (previous.search || '') + (previous.hash || '') : '/');

  // Already logged in? Don't show the login form (e.g. typo URL / bookmark).
  if (!authLoading && isAuthenticated) {
    return <Navigate to={from} replace />;
  }

  const handleAutoLoginChange = (checked) => {
    setAutoLogin(checked);
    localStorage.setItem('autoLogin', checked.toString());
  };

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setInfo('');
    setNeedsConfirm(false);
    setLoading(true);

    // Ensure the storage preference is recorded before the session is written.
    localStorage.setItem('autoLogin', autoLogin.toString());

    try {
      await signIn(email, password);
      navigate(from, { replace: true });
    } catch (err) {
      const online = navigator.onLine !== false;
      if (authErrorKind(err, { online }) === 'unconfirmed') setNeedsConfirm(true);
      setError(authErrorMessage(err, { online, fallback: '로그인하지 못했어요. 잠시 후 다시 시도해 주세요.' }));
    } finally {
      setLoading(false);
    }
  }

  async function handleResendConfirmation() {
    setError('');
    setInfo('');
    try {
      const { error: resendError } = await supabase.auth.resend({
        type: 'signup',
        email,
      });
      if (resendError) throw resendError;
      setInfo('인증 메일을 다시 보냈어요. 메일함을 확인해 주세요.');
    } catch (err) {
      setError(authErrorMessage(err, { fallback: '인증 메일을 보내지 못했어요. 잠시 후 다시 시도해 주세요.' }));
    }
  }

  async function handleSocialLogin(signInWith, providerName) {
    setLoading(true);
    setError('');
    try {
      await signInWith(widgetReturn ? new URL(location.pathname + location.search, window.location.origin).href : undefined);
    } catch (err) {
      if (err.name !== 'AbortError') setError(`${providerName}로 로그인하지 못했어요. 다시 시도해 주세요.`);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="login-screen">
      <AuthStory />
      <div className="login-container">
        <div className="auth-heading">
          <span className="eyebrow" lang="en">YOUR NEXT CHAPTER</span>
          <h1><TranslatableText textKey="login.welcomeBack">Good to see you.</TranslatableText><span className="heading-dot" aria-hidden="true">✳</span></h1>
          <p><TranslatableText textKey="login.welcomeHint">A little learning. A little closer to your world.</TranslatableText></p>
        </div>

        <form onSubmit={handleSubmit} className="login-form">
          {error && <div className="error-message" role="alert">{error}</div>}
          {info && <div className="info-message" role="status">{info}</div>}
          {needsConfirm && (
            <button
              type="button"
              className="link-button"
              onClick={handleResendConfirmation}
            >
              <TranslatableText textKey="login.resendVerification">Resend verification email</TranslatableText>
            </button>
          )}

          <div className="input-group">
            <label htmlFor="email">
              <TranslatableText textKey="login.email">Email</TranslatableText>
            </label>
            <input
              id="email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="이메일을 입력해 주세요"
              autoComplete="email"
              required
            />
          </div>

          <div className="input-group">
            <label htmlFor="password">
              <TranslatableText textKey="login.password">Password</TranslatableText>
            </label>
            <input
              id="password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="비밀번호를 입력해 주세요"
              autoComplete="current-password"
              required
            />
          </div>

          <label className="auto-login-checkbox">
            <input
              type="checkbox"
              checked={autoLogin}
              onChange={(e) => handleAutoLoginChange(e.target.checked)}
            />
            <span><TranslatableText textKey="login.autoLogin">Keep me signed in</TranslatableText></span>
          </label>

          <button
            type="submit"
            className="login-button"
            disabled={loading}
          >
            {loading ? <TranslatableText textKey="login.signingIn" /> : <><TranslatableText textKey="login.signIn">Sign In</TranslatableText><span aria-hidden="true">↗</span></>}
          </button>
        </form>

        <div className="social-login">
          <p><TranslatableText textKey="login.signInWithSocial">Sign in with social account</TranslatableText></p>
          <div className="social-buttons">
            <button
              type="button"
              onClick={() => handleSocialLogin(signInWithGoogle, 'Google')}
              disabled={loading}
              className="google-button"
            >
              <span className="social-symbol google-symbol" aria-hidden="true">G</span>
              <TranslatableText textKey="login.continueWithGoogle">Continue with Google</TranslatableText>
            </button>
            <button
              type="button"
              onClick={() => handleSocialLogin(signInWithKakao, '카카오')}
              disabled={loading}
              className="kakao-button"
            >
              <span className="social-symbol kakao-symbol" aria-hidden="true" />
              <TranslatableText textKey="login.continueWithKakao">Continue with Kakao</TranslatableText>
            </button>
          </div>
        </div>

        <div className="login-links">
          <span><TranslatableText textKey="login.newHere">New around here?</TranslatableText> <Link to="/register"><TranslatableText textKey="login.signUp">Sign Up</TranslatableText> <span aria-hidden="true">↗</span></Link></span>
          <Link to="/forgot-password"><TranslatableText textKey="login.forgotPassword">Forgot Password</TranslatableText></Link>
        </div>
        <p className="auth-footnote" lang="en">Orange Dust — little by little, a world opens up.</p>
      </div>
    </div>
  );
}
