import { useEffect, useRef, useState } from 'react';
import { useToast } from '../../components/feedback';
import { isNativeApp, revokeWidgetVoiceConsent, setVoiceGradeModel, setWidgetReviewDirection, watchWidgetVoiceConsent } from '../../native/index.js';

const gradingDescriptions = {
  gemini: '이 iPhone에서 음성을 글로 바꾼 뒤, 문제와 정답, 답변 텍스트를 Google Gemini에 보내 채점해요.',
  apple: 'Apple Intelligence가 위젯에서 말한 답을 이 iPhone에서 채점해요.',
  appleWithGeminiFallback: '기기에서 채점할 수 없으면 문제와 정답, 답변 텍스트를 Google Gemini에 보내 채점해요.',
};

export default function WidgetVoiceConsentSection({ userId }) {
  const toast = useToast();
  const [gradingProvider, setGradingProvider] = useState(null);
  const [selection, setSelection] = useState(null);
  const [direction, setDirection] = useState(null);
  const [saving, setSaving] = useState(false);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    const stop = watchWidgetVoiceConsent(userId, (granted, provider, appleAvailable, reviewDirection) => {
      setGradingProvider(granted ? provider : null);
      setSelection(typeof appleAvailable === 'boolean' ? { model: provider, appleAvailable } : null);
      setDirection(reviewDirection);
    });
    return () => {
      mounted.current = false;
      stop();
    };
  }, [userId]);

  async function revoke() {
    setSaving(true);
    const revoked = await revokeWidgetVoiceConsent(userId);
    if (!mounted.current) return;
    setSaving(false);
    if (revoked) {
      setGradingProvider(null);
      toast.show({ tone: 'success', message: '음성 채점 동의를 철회했어요. 다시 쓰려면 위젯의 마이크를 눌러 주세요.' });
    } else {
      toast.show({ tone: 'error', message: '음성 채점 설정을 바꾸지 못했어요. 다시 시도해 주세요.' });
    }
  }

  async function changeModel(model) {
    setSaving(true);
    const saved = await setVoiceGradeModel(userId, model);
    if (!mounted.current) return;
    setSaving(false);
    if (saved) setSelection(previous => previous && { ...previous, model });
    else toast.show({ tone: 'error', message: '이 기기에서 채점 모델을 바꾸지 못했어요.' });
  }

  async function changeDirection(value) {
    setSaving(true);
    const saved = await setWidgetReviewDirection(userId, value);
    if (!mounted.current) return;
    setSaving(false);
    if (saved) setDirection(value);
    else toast.show({ tone: 'error', message: '위젯 출제 방향을 저장하지 못했어요. 다시 시도해 주세요.' });
  }

  if (isNativeApp() && !gradingProvider && !selection && !direction) return null;
  return (
    <section className="settings-section" aria-label="음성 채점">
      <div className="section-title">음성 채점</div>
      <div className="settings-card">
        {(selection || !isNativeApp()) && <div className="setting-row">
          {selection?.appleAvailable ? <>
            <label htmlFor="voice-grade-model">채점 모델</label>
            <select id="voice-grade-model" value={selection.model} disabled={saving}
              onChange={event => changeModel(event.target.value)}>
              <option value="gemini">Google Gemini</option>
              <option value="apple">Apple Intelligence (기기 내)</option>
            </select>
          </> : <><span className="setting-label">채점 모델</span><span>Google Gemini</span></>}
        </div>}
        {selection && <div className="setting-row">{selection.appleAvailable
          ? '홈 말하기와 위젯에 함께 적용돼요. 기기 내 모델을 사용할 수 없으면 Gemini가 채점해요.'
          : '이 기기에서는 Gemini가 홈 말하기와 위젯 답변을 채점해요.'}</div>}
        {direction && <div className="setting-row">
          <label htmlFor="widget-review-direction">위젯 출제 방향</label>
          <select id="widget-review-direction" value={direction} disabled={saving}
            onChange={event => changeDirection(event.target.value)}>
            <option value="englishToMeaning">영어 보고 뜻 말하기</option>
            <option value="meaningToEnglish">뜻 보고 영어 말하기</option>
          </select>
        </div>}
        {gradingProvider && <>
          <div className="setting-row">{gradingDescriptions[gradingProvider]}</div>
          <button type="button" className="section-header" disabled={saving} onClick={revoke}>
            음성 채점 동의 철회
          </button>
        </>}
      </div>
    </section>
  );
}
