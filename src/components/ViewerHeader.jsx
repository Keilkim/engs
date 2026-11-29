import { useNavigate } from 'react-router-dom';
import { TranslatableText } from './translatable';

export default function ViewerHeader({ title, children }) {
  const navigate = useNavigate();
  return (
    <header className="viewer-header">
      <button type="button" className="back-button" onClick={() => navigate('/')}>
        <TranslatableText textKey="nav.back">뒤로</TranslatableText>
      </button>
      {title && <h1 className="viewer-title">{title}</h1>}
      {children}
    </header>
  );
}
