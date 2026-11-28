import { Link } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import Brand from './Brand';
import '../styles/components/app-header.css';

// The one header of the browsing screens (Home, 마이, 설정, the review range). Every
// screen renders the same items in the same order; only `current` changes, and only
// that item is marked (aria-current + the one light-orange background). The focused
// review practice keeps its own minimal header so nothing pulls the eye off the card.
//
// Each item warms its screen's code on hover, focus or the start of a press, so the
// tap lands on a page that is already loaded (the module cache is shared with the
// routes' lazy()).
const ITEMS = [
  { id: 'library', to: '/', label: '내 서재', load: () => import('../pages/home/Home') },
  { id: 'review', to: '/review?library=1', label: '복습 범위', load: () => import('../pages/review/Review') },
  { id: 'settings', to: '/settings', label: '설정', load: () => import('../pages/settings/Settings') },
];
const loadMypage = () => import('../pages/mypage/Mypage');

function warm(load) {
  return () => { load().catch(() => {}); };
}

// Props spread onto a link: marks the current page, warms the others.
function linkState(isCurrent, load) {
  if (isCurrent) return { 'aria-current': 'page' };
  const prefetch = warm(load);
  return { onPointerEnter: prefetch, onPointerDown: prefetch, onFocus: prefetch };
}

/** @param {{ current: 'library' | 'review' | 'settings' | 'mypage' }} props */
export default function AppHeader({ current }) {
  const { user } = useAuth();
  const initial = (user?.user_metadata?.nickname || 'My').slice(0, 2);

  return (
    <header className="app-header">
      <Brand className="app-header-brand" />
      <nav className="app-header-nav" aria-label="주요 메뉴">
        {ITEMS.map(item => (
          <Link key={item.id} to={item.to} className="app-header-link" {...linkState(current === item.id, item.load)}>
            {item.label}
          </Link>
        ))}
      </nav>
      <Link to="/mypage" className="app-header-avatar" aria-label="마이페이지" {...linkState(current === 'mypage', loadMypage)}>
        <span aria-hidden="true">{initial}</span>
      </Link>
    </header>
  );
}
