import { useEffect, useState } from 'react';
import { formatTime } from '../../services/ai/youtube';

export default function TranscriptionProgress({ progress }) {
  const [startedAt] = useState(() => performance.now());
  const [now, setNow] = useState(startedAt);
  useEffect(() => {
    const timer = setInterval(() => setNow(performance.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const gemini = progress?.step === 'gemini';
  const percent = gemini ? Math.floor(100 * progress.done / progress.total) : null;
  let label = '자막 생성 준비 중…';
  if (progress?.step === 'railway') label = 'Railway 음성 가져오기 · Whisper 자막 생성 중…';
  if (progress?.step === 'instagram') label = '인스타그램 영상 가져오기 · Whisper 자막 생성 중…';
  if (gemini) label = percent === 100 ? '자막 생성 완료' :
    `Gemini · ${formatTime(progress.done)}–${formatTime(progress.end)} 구간 ${progress.retry ? '나눠서 다시 처리 중' : '자막 생성 중'}`;

  const secondsLeft = progress?.estimatedFinishAt != null ? (progress.estimatedFinishAt - now) / 1000 : null;
  return <>
    <div className="prepare-progress-bar" role="progressbar" aria-label="완료한 영상 분량"
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined}>
      <div className={`prepare-progress-fill${gemini ? '' : ' indeterminate'}`}
        style={gemini ? { width: `${percent}%` } : undefined} />
    </div>
    <div role="status" className="prepare-progress-label"><span>{label}</span>{gemini && <span>{percent}%</span>}</div>
    {gemini && <div className="transcription-detail">영상 {formatTime(progress.total)} 중 {formatTime(progress.done)} 완료</div>}
    <div className="transcription-detail" role="timer" aria-live="off">
      경과 {formatTime((now - startedAt) / 1000)}
      {secondsLeft > 0 && percent < 100 && ` · 약 ${formatTime(Math.max(1, Math.ceil(secondsLeft / 5) * 5))} 남음`}
    </div>
  </>;
}
