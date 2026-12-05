import { useEffect, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { isNativeApp, prepareReviewWidget, resumeWidgetMicrophone } from '../../native/index.js';
import BuddyLoader from '../../components/BuddyLoader';

export default function WidgetLogin() {
  const { user } = useAuth();
  const userId = user?.id;
  const [params] = useSearchParams();
  const voice = params.get('voice') === '1';
  const native = isNativeApp();
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState(null);

  useEffect(() => {
    if (!native || !userId) return undefined;
    let active = true;
    async function connect() {
      if (voice && await resumeWidgetMicrophone(userId)) {
        if (active) setStatus('ready');
        return;
      }
      if (!active) return;
      const saved = await prepareReviewWidget(userId);
      if (!active) return;
      if (saved && voice) await resumeWidgetMicrophone(userId);
      if (active) setStatus(saved ? (saved.sample ? 'sample' : 'ready') : 'error');
    }
    connect().catch(() => { if (active) setStatus('error'); });
    return () => { active = false; };
  }, [userId, native, attempt, voice]);

  if (!native) return <Navigate to={userId ? '/review' : '/login'} replace />;
  if (!userId) return <Navigate to={voice ? "/login?from=widget-voice" : "/login?from=widget"} replace />;
  if (!status) return <BuddyLoader fullScreen label={voice ? '마이크를 연결하고 있어요' : '위젯에 카드를 담고 있어요'} />;
  const ready = status !== 'error';
  return <div className="practice-screen"><main className="practice-center">
    <h1>{ready ? (voice ? '위젯 인증이 끝났어요' : '위젯이 준비됐어요') : (voice ? '마이크를 연결하지 못했어요' : '카드를 가져오지 못했어요')}</h1>
    {ready ? <>
      <p>{voice ? '홈 화면의 위젯에서 말하기를 이어가세요.' : status === 'sample' ? '홈 화면으로 돌아가면 샘플 단어부터 연습할 수 있어요.' : '홈 화면으로 돌아가면 첫 단어가 보여요.'}</p>
      {!voice && <Link to="/" replace className="practice-text-button">앱 홈 열기</Link>}
    </> : (
      <button className="practice-primary" onClick={() => { setStatus(null); setAttempt(value => value + 1); }}>
        {voice ? '다시 연결하기' : '카드 다시 받기'}
      </button>
    )}
  </main></div>;
}
