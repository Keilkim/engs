import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { signUp } from '../../services/auth';
import { AUTH_MESSAGES, authErrorMessage } from '../../services/authMessages';
import { TranslatableText } from '../../components/translatable';
import AuthStory from '../../components/AuthStory';
import { useDialogFocus } from '../../hooks/useDialogFocus';

export default function Register() {
  const navigate = useNavigate();
  const [formData, setFormData] = useState({
    email: '',
    password: '',
    confirmPassword: '',
    nickname: '',
    agreeTerms: false,
  });
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [showVerificationModal, setShowVerificationModal] = useState(false);
  // No Escape: the dialog has one required action (go to login).
  const verificationRef = useDialogFocus(showVerificationModal);

  function handleChange(e) {
    const { name, value, type, checked } = e.target;
    setFormData((prev) => ({
      ...prev,
      [name]: type === 'checkbox' ? checked : value,
    }));
  }

  function validateForm() {
    if (formData.password.length < 8) {
      setError('비밀번호는 8자 이상이어야 해요.');
      return false;
    }
    // Match the stated policy ("8+ characters, letters & numbers").
    if (!/[a-zA-Z]/.test(formData.password) || !/[0-9]/.test(formData.password)) {
      setError('비밀번호에 영문과 숫자를 함께 넣어 주세요.');
      return false;
    }
    if (formData.password !== formData.confirmPassword) {
      setError('비밀번호가 서로 달라요.');
      return false;
    }
    if (formData.nickname.length < 2 || formData.nickname.length > 20) {
      setError('닉네임은 2~20자로 정해 주세요.');
      return false;
    }
    if (!formData.agreeTerms) {
      setError('이용약관에 동의해 주세요.');
      return false;
    }
    return true;
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');

    if (!validateForm()) return;

    setLoading(true);

    try {
      const data = await signUp(formData.email, formData.password, formData.nickname);
      // Supabase returns a user with an EMPTY identities array when the email is
      // already registered (email-enumeration protection). Treat that as "already
      // in use" instead of showing the false "verification email sent" modal.
      if (data?.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
        setError(AUTH_MESSAGES.exists);
        return;
      }
      setShowVerificationModal(true);
    } catch (err) {
      setError(authErrorMessage(err, { online: navigator.onLine !== false, fallback: '가입하지 못했어요. 잠시 후 다시 시도해 주세요.' }));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="register-screen">
      <AuthStory />
      <div className="register-container">
        <button
          type="button"
          className="back-button"
          onClick={() => navigate('/login')}
        >
          <TranslatableText textKey="nav.back">Back</TranslatableText>
        </button>

        <div className="auth-heading">
          <span className="eyebrow" lang="en">A FRESH START</span>
          <h1><TranslatableText textKey="register.welcome">Your world, wider.</TranslatableText></h1>
          <p><TranslatableText textKey="register.welcomeHint">Make a little room for something new.</TranslatableText></p>
        </div>

        <form onSubmit={handleSubmit} className="register-form">
          {error && <div className="error-message" role="alert">{error}</div>}

          <div className="input-group">
            <label htmlFor="email">
              <TranslatableText textKey="register.email">Email</TranslatableText>
            </label>
            <input
              id="email"
              name="email"
              type="email"
              autoComplete="email"
              value={formData.email}
              onChange={handleChange}
              placeholder="이메일을 입력해 주세요"
              required
            />
          </div>

          <div className="input-group">
            <label htmlFor="password">
              <TranslatableText textKey="register.password">Password</TranslatableText>
            </label>
            <input
              id="password"
              autoComplete="new-password"
              name="password"
              type="password"
              value={formData.password}
              onChange={handleChange}
              placeholder="8자 이상, 영문과 숫자"
              required
            />
          </div>

          <div className="input-group">
            <label htmlFor="confirmPassword">
              <TranslatableText textKey="register.confirmPassword">Confirm Password</TranslatableText>
            </label>
            <input
              id="confirmPassword"
              autoComplete="new-password"
              name="confirmPassword"
              type="password"
              value={formData.confirmPassword}
              onChange={handleChange}
              placeholder="비밀번호를 한 번 더 입력해 주세요"
              required
            />
          </div>

          <div className="input-group">
            <label htmlFor="nickname">
              <TranslatableText textKey="register.nickname">Nickname</TranslatableText>
            </label>
            <input
              id="nickname"
              autoComplete="nickname"
              name="nickname"
              type="text"
              value={formData.nickname}
              onChange={handleChange}
              placeholder="2~20자"
              required
            />
          </div>

          <div className="checkbox-group">
            <input
              id="agreeTerms"
              name="agreeTerms"
              type="checkbox"
              checked={formData.agreeTerms}
              onChange={handleChange}
            />
            <label htmlFor="agreeTerms">이용약관과 개인정보 처리방침에 동의해요</label>
          </div>
          <p className="checkbox-links">
            <Link to="/terms" target="_blank">약관 보기</Link>
            <span aria-hidden="true">·</span>
            <Link to="/privacy" target="_blank">개인정보 처리방침</Link>
          </p>

          <button
            type="submit"
            className="register-button"
            disabled={loading}
          >
            {loading ? <TranslatableText textKey="register.creatingAccount" /> : <TranslatableText textKey="register.signUp">Sign Up</TranslatableText>}
          </button>
        </form>
      </div>

      {showVerificationModal && (
        <div className="modal-overlay">
          <div
            ref={verificationRef}
            className="modal-content verification-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="verification-title"
            tabIndex={-1}
          >
            <div className="verification-icon" aria-hidden="true">✉️</div>
            <h2 id="verification-title">메일함을 확인해 주세요</h2>
            <p>
              <strong>{formData.email}</strong>(으)로 인증 메일을 보냈어요.
            </p>
            <p>
              메일의 링크를 누르면 가입이 끝나요.
            </p>
            <p className="verification-note">
              메일이 보이지 않으면 스팸함도 확인해 주세요.
            </p>
            <button
              type="button"
              className="register-button"
              onClick={() => navigate('/login')}
            >
              로그인하러 가기
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
