import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { updateProfile } from '../../services/auth';
import { useAuth } from '../../contexts/AuthContext';
import { markIntroSeen } from '../../services/intro';
import { TranslatableText } from '../../components/translatable';
import Brand from '../../components/Brand';
import Buddy from '../../components/Buddy';

// Three short steps that mirror what the app actually does: bring a source, press
// a word while reading, review a few at a time. Copy lives in onboarding.json.
const STEPS = [
  { id: 'sources', tips: 1 },
  { id: 'read', tips: 3 },
  { id: 'review', tips: 1 },
].map(({ id, tips }) => ({
  id,
  titleKey: `onboarding.${id}.title`,
  subtitleKey: `onboarding.${id}.subtitle`,
  tipKeys: Array.from({ length: tips }, (_, index) => `onboarding.${id}.tip${index + 1}`),
}));

export default function Onboarding() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [currentStep, setCurrentStep] = useState(0);

  const step = STEPS[currentStep];
  const isFirst = currentStep === 0;
  const isLast = currentStep === STEPS.length - 1;

  function handleNext() {
    if (isLast) {
      completeOnboarding();
    } else {
      setCurrentStep(currentStep + 1);
    }
  }

  function handleBack() {
    if (!isFirst) {
      setCurrentStep(currentStep - 1);
    }
  }

  function handleSkip() {
    completeOnboarding();
  }

  function completeOnboarding() {
    markIntroSeen(user, updateProfile);
    // Replace, so system Back from Home never lands on onboarding again.
    navigate('/', { replace: true });
  }

  return (
    <div className="onboarding-screen">
      <div className="onboarding-header">
        <Brand />
        <div
          className="step-indicator"
          role="progressbar"
          aria-label="사용법 단계"
          aria-valuemin={1}
          aria-valuemax={STEPS.length}
          aria-valuenow={currentStep + 1}
          aria-valuetext={`${STEPS.length}단계 중 ${currentStep + 1}단계`}
        >
          {STEPS.map((_, index) => (
            <div
              key={index}
              className={`step-dot ${index === currentStep ? 'active' : ''} ${index < currentStep ? 'completed' : ''}`}
            />
          ))}
        </div>
        {/* Skippable from any step; on the last one the main button already finishes, and
            an invisible twin holds the slot so the step dots do not shift. */}
        {isLast ? <span className="dust-text-button onboarding-skip-placeholder" aria-hidden="true">건너뛰기</span> : (
          <button type="button" className="dust-text-button" onClick={handleSkip}><TranslatableText textKey="onboarding.buttons.skip" /></button>
        )}
      </div>

      <main className="onboarding-content">
        {isFirst && <Buddy className="onboarding-buddy" />}
        <div className="step-number">{currentStep + 1}</div>

        <h1 className="step-title">
          <TranslatableText textKey={step.titleKey} />
        </h1>

        <p className="step-subtitle">
          <TranslatableText textKey={step.subtitleKey} />
        </p>

        <ul className="step-tips">
          {step.tipKeys.map((key) => (
            <li key={key}>
              <TranslatableText textKey={key} />
            </li>
          ))}
        </ul>
      </main>

      <footer className="onboarding-footer">
        {/* Skip lives in the header now; the empty slot keeps Next in the same place on every step. */}
        {isFirst ? <span className="back-button" aria-hidden="true" /> : (
          <button className="back-button" onClick={handleBack}>
            <TranslatableText textKey="onboarding.buttons.back" />
          </button>
        )}

        <button className="next-button" onClick={handleNext}>
          {isLast ? (
            <TranslatableText textKey="onboarding.buttons.getStarted" />
          ) : (
            <TranslatableText textKey="onboarding.buttons.next" />
          )}
        </button>
      </footer>
    </div>
  );
}
