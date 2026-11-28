import { useAuth } from '../../contexts/AuthContext';
import AppHeader from '../../components/AppHeader';
import SettingsSections from '../settings/SettingsSections';

// 마이: who you are, then every setting of the account and the app in one place
// (theme, learning, password, data, sign-out). Saved words and the learning record
// live on 내 단어장 (/words).
export default function Mypage() {
  const { user } = useAuth();

  const nickname = user?.user_metadata?.nickname || '사용자';
  const email = user?.email || '';
  const createdAt = user?.created_at
    ? new Date(user.created_at).toLocaleDateString('ko-KR')
    : '';

  return (
    <div className="mypage-screen">
      <AppHeader current="mypage" />

      <main className="mypage-content">
        <h1 className="app-page-title">마이페이지</h1>
        <section className="profile-section" aria-label="프로필">
          <div className="profile-avatar" aria-hidden="true">
            <span className="avatar-icon">{nickname.charAt(0).toUpperCase()}</span>
          </div>
          <div className="profile-info">
            <h2 className="profile-nickname">{nickname}</h2>
            {email && <p className="profile-email">{email}</p>}
            {createdAt && <p className="profile-joined">가입일 {createdAt}</p>}
          </div>
        </section>

        <SettingsSections />
      </main>
    </div>
  );
}
