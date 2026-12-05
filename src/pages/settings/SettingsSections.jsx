import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { updateProfile, updatePassword, signOut, deleteAccount } from '../../services/auth';
import { useToast, useConfirm } from '../../components/feedback';
import {
  getSetting,
  setSetting,
  SETTINGS_KEYS,
  LANGUAGE_OPTIONS,
  LEVEL_OPTIONS,
  resetAllSources,
  resetVocabulary,
  resetGrammar,
} from '../../services/settings';
import {
  getTheme,
  setTheme,
  MODES,
  ACCENTS,
  ACCENT_META,
  MODE_ENABLED,
} from '../../services/theme';
import { userFacingMessage } from '../../i18n/userMessage';
import ReminderSection from './ReminderSection';
import WidgetVoiceConsentSection from './WidgetVoiceConsentSection';

// Everything that used to be its own 설정 screen, as the grouped sections 마이 shows
// under the profile. Each card is a list of square rows; the card's clip rounds the
// corners and each row after the first draws one straight hairline (orange-dust.css).
export default function SettingsSections() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [activeSection, setActiveSection] = useState(null);
  const [loading, setLoading] = useState(false);
  // Results (reset, delete) land near the bottom of the page: the app's status line reports them.
  const toast = useToast();
  const confirm = useConfirm();
  const notify = (tone, text) => toast.show({ tone, message: text });

  const [nickname, setNickname] = useState(
    user?.user_metadata?.nickname || ''
  );

  const [passwords, setPasswords] = useState({
    current: '',
    new: '',
    confirm: '',
  });

  // Language settings state
  const [aiChatLang, setAiChatLang] = useState(
    getSetting(SETTINGS_KEYS.AI_CHAT_LANGUAGE, 'Korean')
  );
  const [translationLang, setTranslationLang] = useState(
    getSetting(SETTINGS_KEYS.TRANSLATION_LANGUAGE, 'Korean')
  );
  const [englishLevel, setEnglishLevel] = useState(
    getSetting(SETTINGS_KEYS.ENGLISH_LEVEL, 'intermediate')
  );
  const [includeShorts, setIncludeShorts] = useState(
    getSetting(SETTINGS_KEYS.SHELF_INCLUDE_SHORTS, 'false') === 'true'
  );
  const [showCaptionTranslation, setShowCaptionTranslation] = useState(
    getSetting(SETTINGS_KEYS.CAPTION_SHOW_TRANSLATION, 'false') === 'true'
  );
  const [virtualSlowMode, setVirtualSlowMode] = useState(
    getSetting(SETTINGS_KEYS.VIRTUAL_SLOW_MODE, 'false') === 'true'
  );

  // Theme (mode × accent) — persisted locally, applied to <html> live.
  const [theme, setThemeState] = useState(getTheme());
  function changeTheme(patch) {
    setThemeState(setTheme(patch));
  }

  const MODE_LABEL = { dark: '다크', light: '라이트' };

  // Save language settings when changed
  function handleAiChatLangChange(value) {
    setAiChatLang(value);
    setSetting(SETTINGS_KEYS.AI_CHAT_LANGUAGE, value);
  }

  function handleTranslationLangChange(value) {
    setTranslationLang(value);
    setSetting(SETTINGS_KEYS.TRANSLATION_LANGUAGE, value);
  }

  function handleEnglishLevelChange(value) {
    setEnglishLevel(value);
    setSetting(SETTINGS_KEYS.ENGLISH_LEVEL, value);
  }

  function handleShortsToggle(value) {
    setIncludeShorts(value);
    setSetting(SETTINGS_KEYS.SHELF_INCLUDE_SHORTS, value ? 'true' : 'false');
  }

  function handleCaptionTranslationToggle(value) {
    setShowCaptionTranslation(value);
    setSetting(SETTINGS_KEYS.CAPTION_SHOW_TRANSLATION, value ? 'true' : 'false');
  }

  function handleVirtualSlowToggle(value) {
    setVirtualSlowMode(value);
    setSetting(SETTINGS_KEYS.VIRTUAL_SLOW_MODE, value ? 'true' : 'false');
  }

  async function handleUpdateProfile(e) {
    e.preventDefault();
    setLoading(true);

    try {
      await updateProfile({ nickname });
      notify('success', '프로필을 저장했어요.');
      setActiveSection(null);
    } catch {
      notify('error', '프로필을 저장하지 못했어요. 다시 시도해 주세요.');
    } finally {
      setLoading(false);
    }
  }

  async function handleChangePassword(e) {
    e.preventDefault();

    if (passwords.new !== passwords.confirm) {
      notify('error', '새 비밀번호가 서로 달라요.');
      return;
    }

    if (passwords.new.length < 8) {
      notify('error', '비밀번호는 8자 이상이어야 해요.');
      return;
    }

    setLoading(true);

    try {
      await updatePassword(passwords.new);
      notify('success', '비밀번호를 바꿨어요.');
      setPasswords({ current: '', new: '', confirm: '' });
      setActiveSection(null);
    } catch {
      notify('error', '비밀번호를 바꾸지 못했어요. 다시 시도해 주세요.');
    } finally {
      setLoading(false);
    }
  }

  async function handleResetProject() {
    const confirmed = await confirm({
      title: '모든 자료를 지울까요?',
      message: '저장한 자료와 단어, 문법 카드가 모두 영구히 삭제돼요. 되돌릴 수 없어요.',
      confirmLabel: '모두 지우기',
      tone: 'danger',
    });
    if (!confirmed) return;

    setLoading(true);

    try {
      await resetAllSources();
      notify('success', '자료와 기록을 모두 지웠어요.');
    } catch (err) {
      console.error('Reset project error:', err);
      notify('error', '초기화하지 못했어요. 다시 시도해 주세요.');
    } finally {
      setLoading(false);
    }
  }

  async function handleResetVocabulary() {
    const confirmed = await confirm({
      title: '저장한 단어를 모두 지울까요?',
      message: '저장한 단어와 그 복습 기록이 영구히 삭제돼요. 되돌릴 수 없어요.',
      confirmLabel: '단어 모두 지우기',
      tone: 'danger',
    });
    if (!confirmed) return;

    setLoading(true);

    try {
      const count = await resetVocabulary();
      notify('success', count ? `단어 ${count}개를 삭제했어요.` : '삭제할 단어가 없어요.');
    } catch (err) {
      console.error('Reset vocabulary error:', err);
      notify('error', userFacingMessage(err, { fallback: '단어를 지우지 못했어요. 다시 시도해 주세요.' }));
    } finally {
      setLoading(false);
    }
  }

  async function handleResetGrammar() {
    const confirmed = await confirm({
      title: '문법 카드를 모두 지울까요?',
      message: '저장한 문법 패턴과 그 복습 기록이 영구히 삭제돼요. 되돌릴 수 없어요.',
      confirmLabel: '문법 카드 모두 지우기',
      tone: 'danger',
    });
    if (!confirmed) return;

    setLoading(true);

    try {
      const count = await resetGrammar();
      notify('success', count ? `문법 카드 ${count}개를 삭제했어요.` : '삭제할 문법 카드가 없어요.');
    } catch (err) {
      console.error('Reset grammar error:', err);
      notify('error', userFacingMessage(err, { fallback: '문법 카드를 지우지 못했어요. 다시 시도해 주세요.' }));
    } finally {
      setLoading(false);
    }
  }

  async function handleLogout() {
    setLoading(true);
    try {
      await signOut();
      navigate('/login');
    } catch {
      notify('error', '로그아웃하지 못했어요. 잠시 후 다시 시도해 주세요.');
      setLoading(false);
    }
  }

  async function handleDeleteAccount() {
    const confirmed = await confirm({
      title: '계정을 삭제할까요?',
      message: '자료, 저장한 표현, 채팅, 복습 기록과 통계가 모두 영구히 삭제돼요.',
      confirmLabel: '계속',
      tone: 'danger',
    });
    if (!confirmed) return;

    // A second, plainer question: nothing of the account can be brought back afterwards.
    const doubleConfirm = await confirm({
      title: '정말 삭제할까요?',
      message: '삭제한 계정과 기록은 되돌릴 수 없어요.',
      confirmLabel: '계정 삭제',
      tone: 'danger',
    });
    if (!doubleConfirm) return;

    setLoading(true);
    try {
      await deleteAccount(user?.id);
      notify('success', '계정과 모든 기록을 삭제했어요.');
      navigate('/login');
    } catch (err) {
      console.error('Delete account error:', err);
      notify('error', userFacingMessage(err, { fallback: '계정을 삭제하지 못했어요. 다시 시도해 주세요.' }));
      setLoading(false);
    }
  }

  return (
    <div className="settings-sections">
      {/* Account - Edit Profile & Change Password */}
      <section className="settings-section">
        <div className="section-title">계정</div>
        <div className="settings-card">
          <button
            className={`section-header${activeSection === 'profile' ? ' expanded' : ''}`}
            aria-expanded={activeSection === 'profile'}
            onClick={() => setActiveSection(
              activeSection === 'profile' ? null : 'profile'
            )}
          >
            <span>프로필 수정</span>
            <span className="chevron" aria-hidden="true">›</span>
          </button>
          {activeSection === 'profile' && (
            <form className="section-content" onSubmit={handleUpdateProfile}>
              <div className="input-group">
                <label>닉네임</label>
                <input
                  type="text"
                  value={nickname}
                  onChange={(e) => setNickname(e.target.value)}
                  placeholder="닉네임"
                />
              </div>
              <button type="submit" disabled={loading}>
                {loading ? '저장 중…' : '저장'}
              </button>
            </form>
          )}
          <button
            className={`section-header${activeSection === 'password' ? ' expanded' : ''}`}
            aria-expanded={activeSection === 'password'}
            onClick={() => setActiveSection(
              activeSection === 'password' ? null : 'password'
            )}
          >
            <span>비밀번호 변경</span>
            <span className="chevron" aria-hidden="true">›</span>
          </button>
          {activeSection === 'password' && (
            <form className="section-content" onSubmit={handleChangePassword}>
              <div className="input-group">
                <label>새 비밀번호</label>
                <input
                  type="password"
                  value={passwords.new}
                  onChange={(e) => setPasswords({
                    ...passwords,
                    new: e.target.value,
                  })}
                  placeholder="8자 이상"
                />
              </div>
              <div className="input-group">
                <label>새 비밀번호 확인</label>
                <input
                  type="password"
                  value={passwords.confirm}
                  onChange={(e) => setPasswords({
                    ...passwords,
                    confirm: e.target.value,
                  })}
                  placeholder="한 번 더 입력해 주세요"
                />
              </div>
              <button type="submit" disabled={loading}>
                {loading ? '바꾸는 중…' : '비밀번호 바꾸기'}
              </button>
            </form>
          )}
        </div>
      </section>

      {/* Theme — mode × accent */}
      <section className="settings-section">
        <div className="section-title">테마</div>
        <div className="settings-card">
          <div className="setting-row">
            <span className="setting-label" id="theme-mode-label">모드</span>
            <div className="settings-mode-group" role="group" aria-labelledby="theme-mode-label">
              {MODES.map((m) => (
                <button
                  key={m}
                  type="button"
                  className={`settings-mode-button${theme.mode === m ? ' is-active' : ''}`}
                  aria-pressed={theme.mode === m}
                  onClick={() => MODE_ENABLED[m] && changeTheme({ mode: m })}
                  disabled={!MODE_ENABLED[m]}
                >
                  {MODE_LABEL[m]}{!MODE_ENABLED[m] ? ' (곧)' : ''}
                </button>
              ))}
            </div>
          </div>
          <div className="setting-row">
            <span className="setting-label" id="theme-accent-label">강조색</span>
            {/* 30px swatches inside 44px targets; the negative margins keep the row's footprint. */}
            <div className="settings-swatches" role="group" aria-labelledby="theme-accent-label">
              {ACCENTS.map((a) => (
                <button
                  key={a}
                  type="button"
                  className={`settings-swatch${theme.accent === a ? ' is-active' : ''}`}
                  title={ACCENT_META[a].label}
                  aria-label={ACCENT_META[a].label}
                  aria-pressed={theme.accent === a}
                  onClick={() => changeTheme({ accent: a })}
                >
                  <span aria-hidden="true" style={{ background: ACCENT_META[a].swatch }} />
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Language Settings */}
      <section className="settings-section">
        <div className="section-title">언어와 학습</div>
        <div className="settings-card">
          <div className="setting-row">
            <label>AI 대화 언어</label>
            <select
              value={aiChatLang}
              onChange={(e) => handleAiChatLangChange(e.target.value)}
            >
              {LANGUAGE_OPTIONS.AI_CHAT.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          <div className="setting-row">
            <label>번역 언어</label>
            <select
              value={translationLang}
              onChange={(e) => handleTranslationLangChange(e.target.value)}
            >
              {LANGUAGE_OPTIONS.TRANSLATION.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          <div className="setting-row">
            <label>영어 수준</label>
            <select
              value={englishLevel}
              onChange={(e) => handleEnglishLevelChange(e.target.value)}
            >
              {LEVEL_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          <div className="setting-row">
            <label htmlFor="caption-translation">자막 번역 표시</label>
            <input
              id="caption-translation"
              type="checkbox"
              checked={showCaptionTranslation}
              onChange={(e) => handleCaptionTranslationToggle(e.target.checked)}
            />
          </div>
          <div className="setting-row">
            <label htmlFor="virtual-slow-mode">
              또박또박 느리게 모드 (실험)
            </label>
            <input
              id="virtual-slow-mode"
              type="checkbox"
              checked={virtualSlowMode}
              onChange={(e) => handleVirtualSlowToggle(e.target.checked)}
            />
          </div>
        </div>
      </section>

      {/* Daily review reminder — drawn only inside the iOS app (see docs/web-vs-app.md) */}
      <ReminderSection />
      <WidgetVoiceConsentSection key={user?.id} userId={user?.id} />

      {/* Discovery — Home "next to decode" shelf */}
      <section className="settings-section">
        <div className="section-title">추천</div>
        <div className="settings-card">
          <div className="setting-row">
            <label htmlFor="include-shorts">추천에 쇼츠도 보여주기</label>
            <input
              id="include-shorts"
              type="checkbox"
              checked={includeShorts}
              onChange={(e) => handleShortsToggle(e.target.checked)}
            />
          </div>
        </div>
      </section>

      {/* Help & app info */}
      <section className="settings-section">
        <div className="section-title">도움말</div>
        <div className="settings-card">
          <button className="section-header" onClick={() => navigate('/onboarding')}>
            <span>사용법 다시 보기</span>
            <span className="chevron" aria-hidden="true">›</span>
          </button>
          <button
            className={`section-header${activeSection === 'info' ? ' expanded' : ''}`}
            aria-expanded={activeSection === 'info'}
            onClick={() => setActiveSection(
              activeSection === 'info' ? null : 'info'
            )}
          >
            <span>앱 정보</span>
            <span className="chevron" aria-hidden="true">›</span>
          </button>
          {activeSection === 'info' && (
            <div className="section-content info-content">
              <p><strong>버전</strong> 1.0.0</p>
              <p><strong>만든 곳</strong> Orange Dust</p>
              <a href="/terms" target="_blank" rel="noopener noreferrer">
                이용약관
              </a>
              <a href="/privacy" target="_blank" rel="noopener noreferrer">
                개인정보 처리방침
              </a>
            </div>
          )}
        </div>
      </section>

      {/* Data Management */}
      <section className="settings-section">
        <div className="section-title">데이터 관리</div>
        <div className="settings-card">
          <button
            className="danger-button"
            onClick={handleResetProject}
            disabled={loading}
          >
            모든 자료 지우기
          </button>
          <button
            className="danger-button"
            onClick={handleResetVocabulary}
            disabled={loading}
          >
            저장한 단어 모두 지우기
          </button>
          <button
            className="danger-button"
            onClick={handleResetGrammar}
            disabled={loading}
          >
            문법 카드 모두 지우기
          </button>
        </div>
      </section>

      {/* Logout */}
      <section className="settings-section">
        <div className="settings-card">
          <button
            className="logout-button"
            onClick={handleLogout}
            disabled={loading}
          >
            로그아웃
          </button>
        </div>
      </section>

      {/* Delete Account */}
      <section className="settings-section">
        <div className="settings-card">
          <button
            className="danger-button"
            onClick={handleDeleteAccount}
            disabled={loading}
          >
            계정 삭제
          </button>
        </div>
      </section>
    </div>
  );
}
