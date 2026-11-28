// How 내 단어장 reads review cards beside the saved items they belong to. A card hangs off one
// saved item (annotation); a word entry can hold several saves ("went", "goes" under "go"),
// so an entry's state is read from every card among its saves.

/** How many cards one 따로 연습 takes. */
export const PRACTICE_LIMIT = 20;

/** The list filters, in order: every item, those in review, those set aside. */
export const REVIEW_FILTERS = [['all', '전체'], ['active', '복습 중'], ['suspended', '잠시 뺀 항목']];

/** Review cards by the saved item they belong to (annotation id, as a string). */
export function reviewCardsByItem(cards) {
  const byItem = new Map();
  for (const card of cards || []) {
    if (card?.annotation_id == null) continue;
    const key = String(card.annotation_id);
    byItem.set(key, [...(byItem.get(key) || []), card]);
  }
  return byItem;
}

const byDate = (a, b) => String(a.next_review_date || '').localeCompare(String(b.next_review_date || ''))
  || String(a.id).localeCompare(String(b.id), undefined, { numeric: true });

/**
 * The review state of an entry made of these saved items, or null when none has a card.
 * An entry is in review while any of its cards is; `card` is the one practice would show
 * (the soonest due of those in review, else the first set aside). Setting the entry aside
 * takes every active card out (`active`); bringing it back needs only `card`.
 */
export function entryReview(itemIds, byItem) {
  const cards = itemIds.flatMap(id => byItem.get(String(id)) || []);
  if (!cards.length) return null;
  const active = cards.filter(card => card.status === 'active').sort(byDate);
  return active.length
    ? { status: 'active', card: active[0], active, cards }
    : { status: 'suspended', card: [...cards].sort(byDate)[0], active, cards };
}

const relativeDay = new Intl.RelativeTimeFormat('ko', { numeric: 'auto' });

/**
 * When an entry comes back, in words: '오늘 복습', '내일 복습', '3일 후 복습', a plain date past a
 * week, '복습할 때예요' once due. The stored value is a calendar date, read in local parts
 * (`new Date('YYYY-MM-DD')` would be UTC).
 */
export function reviewWhen(date, now = new Date()) {
  const [y, m, d] = String(date || '').split('-').map(Number);
  if (!y || !m || !d) return '복습 예정';
  const days = Math.round((new Date(y, m - 1, d) - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
  if (days < 0) return '복습할 때예요';
  if (days <= 7) return `${relativeDay.format(days, 'day')} 복습`;
  return `${m}월 ${d}일 복습`;
}

/** Text a search matches against: every given piece, lowercased, in one line. */
export function searchText(...pieces) {
  return pieces.flat().filter(piece => typeof piece === 'string' && piece.trim()).join(' ').toLowerCase();
}

/** Whether a listed entry (`{ review, search }`) passes the filter and the typed query. */
export function matchesEntry(entry, { filter = 'all', query = '' } = {}) {
  if (filter !== 'all' && entry.review?.status !== filter) return false;
  const needle = query.trim().toLowerCase();
  return !needle || entry.search.includes(needle);
}
