import { Link } from 'react-router-dom';

// `to={null}` (or false) renders the mark without a link, for screens where going
// "home" would only bounce back.
export default function Brand({ to = '/', className = '' }) {
  const mark = (
    <>
      <img className="brand-buddy" src="/images/orange-dust-buddy.png" width="44" height="44" alt="" />
      <img className="brand-wordmark" src="/images/orange-dust-wordmark.png" width="2172" height="724" alt="오렌지 더스트" />
    </>
  );
  if (!to) return <span className={`brand ${className}`}>{mark}</span>;
  return (
    <Link to={to} className={`brand ${className}`} aria-label="오렌지 더스트 홈">
      {mark}
    </Link>
  );
}
