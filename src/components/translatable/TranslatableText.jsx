import { createElement } from 'react';
import { useTranslation } from '../../i18n';

// Renders `textKey` in the interface language. `children` only stand in while the
// key has no translation yet, so inline copy can never override the language policy.
export default function TranslatableText({
  textKey,
  children,
  as: Component = 'span',
  className = '',
  style = {}
}) {
  const { t } = useTranslation();
  const displayText = (textKey && t(textKey)) || children;

  return createElement(Component, { className, style }, displayText);
}
