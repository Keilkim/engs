import { TranslatableText } from '../translatable';
import { useTranslation } from '../../i18n';
import { SkeletonBlock, SkeletonImage } from '../Skeleton';
import { discoverRelativeTime } from '../../services/discovery';

const SKELETON_CARDS = [0, 1, 2];

// One shelf card in its final geometry: 16:9 still, two title lines, a meta line.
export function ShelfCardSkeleton() {
  return (
    <div className="shelf-card shelf-card-skeleton" aria-hidden="true">
      <div className="shelf-thumb"><SkeletonBlock className="skeleton-fill" /></div>
      <div className="shelf-title"><SkeletonBlock text width="92%" /><br /><SkeletonBlock text width="56%" /></div>
      <div className="shelf-meta"><SkeletonBlock text width="45%" /></div>
    </div>
  );
}

export function ShelfSkeletonRow({ label }) {
  return (
    <div className="shelf-row" aria-busy="true" aria-label={label}>
      {SKELETON_CARDS.map(i => <ShelfCardSkeleton key={i} />)}
    </div>
  );
}

// Type badge copy lives in ui.json (home.discoverBadge*), so the badge and the
// broken-image placeholder read in the interface language.
const BADGE_KEYS = {
  youtube: 'home.discoverBadgeYoutube',
  pdf: 'home.discoverBadgePdf',
  web: 'home.discoverBadgeArticle',
};

// The discovery feed: one calm horizontal row of type-badged cards (one per type),
// each recommending fresh EXTERNAL content matched to the user's interests. Tapping a
// card opens the consent AddSourceModal (never auto-adds). Self-hiding: the caller only
// renders this when items.length > 0, so an empty/failed feed leaves no trace.
// While the first feed is still on its way (`loading`, nothing cached), the row
// holds skeleton cards in the final geometry instead of popping in later.
export default function DiscoverShelf({ items, loading = false, onOpen, onDismiss, onRefresh }) {
  const { t } = useTranslation();
  const empty = !items || items.length === 0;
  if (empty && !loading) return null;

  return (
    <section className="shelf-section discover-section">
      <div className="section-header">
        <h2>
          <TranslatableText textKey="home.discoverTitle">For You</TranslatableText>
        </h2>
        <button className="shelf-refresh" onClick={onRefresh} disabled={empty}>
          <TranslatableText textKey="home.shelfRefresh">Refresh</TranslatableText>
        </button>
      </div>
      {empty ? <ShelfSkeletonRow label="추천을 불러오는 중" /> : <div className="shelf-row">
        {items.map((item) => {
          const badge = t(BADGE_KEYS[item.kind] || BADGE_KEYS.web);
          return (
            // Open and skip are sibling buttons: a missed skip never starts the add flow,
            // and the skip target is not clipped by the thumbnail's rounded corners.
            <div key={item.id} className="shelf-card">
              <button type="button" className="shelf-card-open" onClick={() => onOpen(item)} aria-label={`${item.title} 추가하기`}>
                <span className="shelf-thumb">
                  <SkeletonImage
                    src={item.thumbnail}
                    alt=""
                    fallback={<span className="shelf-thumb-placeholder">{badge}</span>}
                  />
                  <span className={`shelf-badge shelf-badge-${item.kind}`}>
                    {badge}
                  </span>
                </span>
                <span className="shelf-title">{item.title}</span>
                <span className="shelf-meta">
                  {item.source}
                  {item.published ? ` · ${discoverRelativeTime(item.published)}` : ''}
                </span>
              </button>
              <button type="button" className="shelf-dismiss" aria-label="이 추천 건너뛰기" onClick={() => onDismiss(item.id)}>
                ✕
              </button>
            </div>
          );
        })}
      </div>}
    </section>
  );
}
