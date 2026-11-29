import { useEffect, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { isNativeApp, prepareReviewWidget } from '../../native/index.js';
import BuddyLoader from '../../components/BuddyLoader';

export default function WidgetLogin() {
  const { user } = useAuth();
  const userId = user?.id;
  const native = isNativeApp();
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState(null);

  useEffect(() => {
    if (!native || !userId) return undefined;
    let active = true;
    prepareReviewWidget(userId).then(saved => {
      if (active) setStatus(saved ? (saved.sample ? 'sample' : 'ready') : 'error');
    }).catch(() => { if (active) setStatus('error'); });
    return () => { active = false; };
  }, [userId, native, attempt]);

  if (!native) return <Navigate to={userId ? '/review' : '/login'} replace />;
  if (!userId) return <Navigate to="/login?from=widget" replace />;
  if (!status) return <BuddyLoader fullScreen label="위젯에 카드를 담고 있어요" />;
  const ready = status !== 'error';
  return <div className="practice-screen"><main className="practice-center">
    <h1>{ready ? '위젯이 준비됐어요' : '카드를 가져오지 못했어요'}</h1>
    {ready ? <>
      <p>{status === 'sample' ? '홈 화면으로 돌아가면 샘플 단어부터 연습할 수 있어요.' : '홈 화면으로 돌아가면 첫 단어가 보여요.'}</p>
      <Link to="/" replace className="practice-text-button">앱 홈 열기</Link>
    </> : (
      <button className="practice-primary" onClick={() => { setStatus(null); setAttempt(value => value + 1); }}>
        카드 다시 받기
      </button>
    )}
  </main></div>;
}
