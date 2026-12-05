import { useEffect, useRef, useState } from 'react';
import { useToast } from '../../components/feedback';
import { revokeWidgetVoiceConsent, watchWidgetVoiceConsent } from '../../native/index.js';

const gradingDescriptions = {
  gemini: '이 iPhone에서 음성을 글로 바꾼 뒤, 문제와 정답, 답변 텍스트를 Google Gemini에 보내 채점해요.',
  apple: 'Apple Intelligence가 위젯에서 말한 답을 이 iPhone에서 채점해요.',
  appleWithGeminiFallback: '기기에서 채점할 수 없으면 문제와 정답, 답변 텍스트를 Google Gemini에 보내 채점해요.',
};

export default function WidgetVoiceConsentSection({ userId }) {
  const toast = useToast();
  const [gradingProvider, setGradingProvider] = useState(null);
  const [saving, setSaving] = useState(false);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    const stop = watchWidgetVoiceConsent(userId, (granted, provider) => {
      setGradingProvider(granted ? provider : null);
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

  if (!gradingProvider) return null;
  return (
    <section className="settings-section" aria-label="위젯 음성 채점">
      <div className="section-title">위젯 음성 채점</div>
      <div className="settings-card">
        <div className="setting-row">
          {gradingDescriptions[gradingProvider]}
        </div>
        <button type="button" className="section-header" disabled={saving} onClick={revoke}>
          음성 채점 동의 철회
        </button>
      </div>
    </section>
  );
}
