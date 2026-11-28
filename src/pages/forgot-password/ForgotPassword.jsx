import { useState, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { resetPassword, updatePassword } from '../../services/auth';
import { authErrorKind, authErrorMessage } from '../../services/authMessages';
import { supabase } from '../../services/supabase';
import { TranslatableText } from '../../components/translatable';
import AuthStory from '../../components/AuthStory';

const RESET_SENT = '가입된 이메일이라면 재설정 링크를 보냈어요. 메일함(스팸함 포함)을 확인해 주세요.';

export default function ForgotPassword() {
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);
  // When the user arrives via the recovery email link, Supabase establishes a
  // PASSWORD_RECOVERY session — switch this page into "set new password" mode.
  const [recoveryMode, setRecoveryMode] = useState(false);

  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY') {
        setRecoveryMode(true);
      }
    });
    return () => subscription.unsubscribe();
  }, []);

  async function handleRequest(e) {
    e.preventDefault();
    setError('');
    setInfo('');
    setLoading(true);
    try {
      await resetPassword(email);
      setSent(true);
      setInfo(RESET_SENT);
    } catch (err) {
      // Avoid leaking which emails exist; only surface network-type failures.
      if (authErrorKind(err, { online: navigator.onLine !== false }) === 'network') {
        setError(authErrorMessage(err, { online: navigator.onLine !== false }));
      } else {
        setSent(true);
        setInfo(RESET_SENT);
      }
    } finally {
      setLoading(false);
    }
  }

  async function handleUpdate(e) {
    e.preventDefault();
    setError('');
    setInfo('');

    if (password.length < 8) {
      setError('비밀번호는 8자 이상이어야 해요.');
      return;
    }
    if (password !== confirm) {
      setError('비밀번호가 서로 달라요.');
      return;
    }

    setLoading(true);
    try {
      await updatePassword(password);
      setInfo('비밀번호를 바꿨어요. 로그인 화면으로 이동할게요.');
      setTimeout(() => navigate('/login'), 1500);
    } catch (err) {
      setError(authErrorMessage(err, { fallback: '비밀번호를 바꾸지 못했어요. 재설정 링크로 다시 시도해 주세요.' }));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="login-screen">
      <AuthStory />
      <div className="login-container">
        <div className="auth-heading">
          <span className="eyebrow" lang="en">LET'S GET YOU BACK IN</span>
          <h1>
            {recoveryMode ? (
              <TranslatableText textKey="forgotPassword.setNewTitle">Set New Password</TranslatableText>
            ) : (
              <TranslatableText textKey="forgotPassword.title">Reset Password</TranslatableText>
            )}
          </h1>
        </div>

        {recoveryMode ? (
          <form onSubmit={handleUpdate} className="login-form">
            {error && <div className="error-message" role="alert">{error}</div>}
            {info && <div className="info-message" role="status">{info}</div>}

            <div className="input-group">
              <label htmlFor="new-password">
                <TranslatableText textKey="forgotPassword.newPassword">New Password</TranslatableText>
              </label>
              <input
                id="new-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="8자 이상"
                required
              />
            </div>

            <div className="input-group">
              <label htmlFor="confirm-password">
                <TranslatableText textKey="forgotPassword.confirmPassword">Confirm Password</TranslatableText>
              </label>
              <input
                id="confirm-password"
                type="password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                placeholder="비밀번호를 한 번 더 입력해 주세요"
                required
              />
            </div>

            <button type="submit" className="login-button" disabled={loading}>
              {loading ? '바꾸는 중…' : <TranslatableText textKey="forgotPassword.updateButton">Update Password</TranslatableText>}
            </button>
          </form>
        ) : (
          <form onSubmit={handleRequest} className="login-form">
            {error && <div className="error-message" role="alert">{error}</div>}
            {info && <div className="info-message" role="status">{info}</div>}

            <p className="form-hint">
              <TranslatableText textKey="forgotPassword.instructions">
                Enter the email associated with your account and we'll send you a link to reset your password.
              </TranslatableText>
            </p>

            <div className="input-group">
              <label htmlFor="reset-email">
                <TranslatableText textKey="forgotPassword.email">Email</TranslatableText>
              </label>
              <input
                id="reset-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="이메일을 입력해 주세요"
                required
              />
            </div>

            <button type="submit" className="login-button" disabled={loading || sent}>
              {loading ? '보내는 중…' : <TranslatableText textKey="forgotPassword.sendButton">Send Reset Link</TranslatableText>}
            </button>
          </form>
        )}

        <div className="login-links">
          <Link to="/login"><TranslatableText textKey="forgotPassword.backToLogin">Back to Login</TranslatableText></Link>
        </div>
      </div>
    </div>
  );
}
