import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../components/feedback';
import { readReminderSettings, reminderSupported, saveReminderSettings } from '../../native/index.js';

// How long the time picker may keep turning before the choice is saved and planned.
const TIME_SAVE_DELAY_MS = 600;

// 마이 > 알림: the daily review reminder. Drawn only inside the iOS app, and only when the
// installed app can schedule notifications; the web never shows it.
export default function ReminderSection() {
  const { user } = useAuth();
  const toast = useToast();
  const [settings, setSettings] = useState(readReminderSettings);
  const [busy, setBusy] = useState(false);
  const timer = useRef(null);
  // A time chosen but not saved yet ({ userId, time }), so leaving 마이 mid-wait still keeps it.
  const pendingTime = useRef(null);
  const userId = user?.id;

  useEffect(() => () => {
    clearTimeout(timer.current);
    const pending = pendingTime.current;
    pendingTime.current = null;
    if (pending) saveReminderSettings(pending.userId, { time: pending.time }).catch(() => {});
  }, []);

  if (!reminderSupported()) return null;

  async function save(changes) {
    setBusy(true);
    try {
      const { settings: saved, denied } = await saveReminderSettings(userId, changes);
      setSettings(saved);
      if (denied) toast.show({ tone: 'error', message: '알림이 꺼져 있어요. 설정 앱에서 Orange Dust 알림을 허용해 주세요.' });
    } catch {
      setSettings(readReminderSettings());
      toast.show({ tone: 'error', message: '알림을 바꾸지 못했어요. 다시 시도해 주세요.' });
    } finally {
      setBusy(false);
    }
  }

  function toggle(enabled) {
    clearTimeout(timer.current);
    pendingTime.current = null;
    setSettings(previous => ({ ...previous, enabled }));
    save({ enabled, time: settings.time });
  }

  function changeTime(time) {
    if (!time) return;
    setSettings(previous => ({ ...previous, time }));
    clearTimeout(timer.current);
    pendingTime.current = { userId, time };
    timer.current = setTimeout(() => {
      pendingTime.current = null;
      save({ time });
    }, TIME_SAVE_DELAY_MS);
  }

  return (
    <section className="settings-section">
      <div className="section-title">알림</div>
      <div className="settings-card">
        <div className="setting-row">
          <label htmlFor="review-reminder">매일 복습 알림</label>
          <input
            id="review-reminder"
            type="checkbox"
            checked={settings.enabled}
            disabled={busy}
            onChange={(e) => toggle(e.target.checked)}
          />
        </div>
        {settings.enabled && (
          <div className="setting-row">
            <label htmlFor="review-reminder-time">알림 시간</label>
            <input
              id="review-reminder-time"
              type="time"
              value={settings.time}
              onChange={(e) => changeTime(e.target.value)}
            />
          </div>
        )}
      </div>
    </section>
  );
}
