import { useEffect, useRef, useState } from 'react';
import { useToast } from '../../components/feedback';
import { revokeWidgetVoiceConsent, watchWidgetVoiceConsent } from '../../native/index.js';

export default function WidgetVoiceConsentSection({ userId }) {
  const toast = useToast();
  const [granted, setGranted] = useState(false);
  const [saving, setSaving] = useState(false);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    const stop = watchWidgetVoiceConsent(userId, setGranted);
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
      setGranted(false);
      toast.show({ tone: 'success', message: '음성 채점 동의를 철회했어요. 다시 쓰려면 위젯의 마이크를 눌러 주세요.' });
    } else {
      toast.show({ tone: 'error', message: '음성 채점 설정을 바꾸지 못했어요. 다시 시도해 주세요.' });
    }
  }

  if (!granted) return null;
  return (
    <section className="settings-section" aria-label="위젯 음성 채점">
      <div className="section-title">위젯 음성 채점</div>
      <div className="settings-card">
        <button type="button" className="section-header" disabled={saving} onClick={revoke}>
          음성 채점 동의 철회
        </button>
      </div>
    </section>
  );
}
