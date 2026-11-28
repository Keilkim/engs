import uiTranslations from './translations/ui.json';
import onboardingTranslations from './translations/onboarding.json';
import { translate } from './translate';

import TranslationContext from './context';

const allTranslations = {
  ...uiTranslations,
  onboarding: onboardingTranslations
};

// t() renders in the interface language (Korean, see translate.js); ko() asks for
// Korean explicitly. Both fall back to English, then to `fallback`.
const value = {
  t: (key, fallback = '') => translate(allTranslations, key, { fallback }),
  ko: (key, fallback = '') => translate(allTranslations, key, { language: 'ko', fallback }),
};

export function TranslationProvider({ children }) {
  return (
    <TranslationContext.Provider value={value}>
      {children}
    </TranslationContext.Provider>
  );
}
