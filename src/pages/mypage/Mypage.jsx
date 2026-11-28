import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { signOut } from '../../services/auth';
import StatsDashboard from '../../containers/stats-dashboard/StatsDashboard';
import MyDictionary from '../../components/MyDictionary';
import { useToast } from '../../components/feedback';

export default function Mypage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const toast = useToast();
  const [loggingOut, setLoggingOut] = useState(false);
  const [statsExpanded, setStatsExpanded] = useState(false);
  const [dictionaryExpanded, setDictionaryExpanded] = useState(false);

  const nickname = user?.user_metadata?.nickname || '사용자';
  const email = user?.email || '';
  const createdAt = user?.created_at
    ? new Date(user.created_at).toLocaleDateString('ko-KR')
    : '';

  // Signing out is reversible (sign back in), so it runs at once, as it does in Settings.
  async function handleLogout() {
    if (loggingOut) return;

    setLoggingOut(true);
    try {
      await signOut();
      navigate('/login');
    } catch {
      toast.show({ tone: 'error', message: '로그아웃하지 못했어요. 잠시 후 다시 시도해 주세요.' });
    } finally {
      setLoggingOut(false);
    }
  }


  return (
    <div className="mypage-screen">
      <header className="mypage-header">
        <button className="back-button" onClick={() => navigate('/')}>
          뒤로
        </button>
        <h1>마이페이지</h1>
        <button
          className="settings-button"
          onClick={() => navigate('/settings')}
        >
          설정
        </button>
      </header>

      <main className="mypage-content">
        <section className="profile-section">
          <div className="profile-avatar">
            <span className="avatar-icon">{nickname.charAt(0).toUpperCase()}</span>
          </div>
          <div className="profile-info">
            <h2 className="profile-nickname">{nickname}</h2>
            <p className="profile-email">{email}</p>
            <p className="profile-joined">
              가입일 {createdAt}
            </p>
          </div>
        </section>

        <section className={`stats-section ${statsExpanded ? 'expanded' : 'collapsed'}`}>
          <button
            className="stats-toggle"
            aria-expanded={statsExpanded}
            onClick={() => setStatsExpanded(!statsExpanded)}
          >
            <h2>학습 기록</h2>
            <span className="toggle-icon" aria-hidden="true">{statsExpanded ? '−' : '+'}</span>
          </button>
          {statsExpanded && <StatsDashboard />}
        </section>

        <section className={`dictionary-section ${dictionaryExpanded ? 'expanded' : 'collapsed'}`}>
          <button
            className="dictionary-toggle"
            aria-expanded={dictionaryExpanded}
            onClick={() => setDictionaryExpanded(!dictionaryExpanded)}
          >
            <h2>내 단어장</h2>
            <span className="toggle-icon" aria-hidden="true">{dictionaryExpanded ? '−' : '+'}</span>
          </button>
          {dictionaryExpanded && <MyDictionary />}
        </section>

        <section className="menu-section">
          <div className="menu-list">
            <button
              className="menu-item"
              onClick={() => navigate('/settings')}
            >
              <span>설정</span>
              <span className="arrow" aria-hidden="true">›</span>
            </button>
            <button
              className="menu-item"
              onClick={() => navigate('/onboarding')}
            >
              <span>사용법 다시 보기</span>
              <span className="arrow" aria-hidden="true">›</span>
            </button>
          </div>
          <div className="menu-list">
            <button
              className="menu-item logout-item"
              onClick={handleLogout}
              disabled={loggingOut}
            >
              <span>
                {loggingOut ? '로그아웃 중…' : '로그아웃'}
              </span>
            </button>
          </div>
        </section>
      </main>
    </div>
  );
}
