import { useEffect, useMemo, useState } from 'react';
import BuddyLoader from '../../components/BuddyLoader';
import useBaseForms from '../../hooks/useBaseForms';
import { getReviewLibrary, setReviewStatus } from '../../services/review';
import { cardContent, missingBaseForm, practiceParts } from '../../services/reviewPractice';

// How a saved item reads in the list: a word with its base form, a sentence by the expressions it was saved for.
function describe(item, infer) {
  const parts = practiceParts(item, infer);
  const [first] = parts;
  const title = first.kind === 'pattern' ? parts.map(part => part.word).join(' · ') : first.word;
  const detail = first.kind === 'pattern' ? first.translation || first.sentence : first.kind === 'sentence' ? first.definition : '';
  const search = [title, detail, first.sentence, first.source, ...parts.flatMap(part => [part.lemma, part.definition])].join(' ').toLowerCase();
  return { item, kind: first.kind, title, lemma: first.lemma, formLabel: first.formLabel, detail, source: first.source, search };
}

const relativeDay = new Intl.RelativeTimeFormat('ko', { numeric: 'auto' });

// When a row comes back, in words: '오늘 복습', '모레 복습', '3일 후 복습', then a plain date past a week.
// The stored value is a calendar date, so it is read in local parts (`new Date('YYYY-MM-DD')` would be UTC).
function reviewWhen(date) {
  const [y, m, d] = String(date || '').split('-').map(Number);
  if (!y || !m || !d) return '복습 예정';
  const now = new Date();
  const days = Math.round((new Date(y, m - 1, d) - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
  if (days < 0) return '복습할 때예요';
  if (days <= 7) return `${relativeDay.format(days, 'day')} 복습`;
  return `${m}월 ${d}일 복습`;
}

export default function ReviewLibrary({ onClose, onPractice }) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [pending, setPending] = useState(null);
  const [selected, setSelected] = useState([]);
  useEffect(() => {
    let active = true;
    getReviewLibrary().then(data => { if (active) setItems(data); })
      .catch(() => { if (active) setError('목록을 불러오지 못했어요. 닫았다가 다시 시도해 주세요.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  async function toggle(item) {
    if (pending) return;
    setPending(String(item.id));
    setError('');
    const status = item.status === 'suspended' ? 'active' : 'suspended';
    try {
      await setReviewStatus(item.id, status);
      setItems(previous => previous.map(entry => entry.id === item.id ? { ...entry, status } : entry));
      setSelected(previous => previous.filter(id => id !== item.id));
    } catch { setError('변경하지 못했어요. 다시 시도해 주세요.'); }
    finally { setPending(null); }
  }

  const legacy = useMemo(() => items.filter(missingBaseForm).map(item => {
    const card = cardContent(item);
    return { id: String(item.id), word: card.word, sentence: card.sentence };
  }), [items]);
  const baseForms = useBaseForms(legacy);
  // Parsed once per list (and again only as base forms arrive), not on every keystroke.
  const rows = useMemo(() => items.map(item => {
    const inferred = baseForms[String(item.id)];
    return describe(item, inferred ? () => inferred : undefined);
  }), [items, baseForms]);
  const needle = query.trim().toLowerCase();
  const visible = rows.filter(row => (filter === 'all' || row.item.status === filter) && row.search.includes(needle));

  return <section className="practice-library" aria-label="전체 복습 목록">
    <div className="practice-section-heading"><h2>내 복습 목록</h2><button onClick={onClose} disabled={Boolean(pending)}>닫기</button></div>
    <p>잠시 빼도 저장한 단어는 남아요. 최대 20개를 골라 별도로 연습할 수 있어요.</p>
    <label className="practice-search">단어·자료 찾기<input value={query} onChange={event => setQuery(event.target.value)} placeholder="단어, 표현, 뜻 또는 자료 제목" /></label>
    <div className="practice-mode-bar" aria-label="목록 필터">
      {[['all', '전체'], ['active', '복습 중'], ['suspended', '잠시 뺀 항목']].map(([value, label]) =>
        <button key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</button>)}
    </div>
    {loading && <BuddyLoader label="내 단어들을 모으고 있어요" />}
    {error && <p role="alert">{error}</p>}
    {!loading && !visible.length && <p>해당하는 항목이 없어요.</p>}
    <ul className="practice-library-list">{visible.map(row => {
      const { item } = row;
      return <li key={item.id}>
        <label><input type="checkbox" checked={selected.includes(item.id)} disabled={item.status !== 'active' || (!selected.includes(item.id) && selected.length >= 20)}
          onChange={() => setSelected(previous => previous.includes(item.id) ? previous.filter(id => id !== item.id) : [...previous, item.id])} />
          <span><strong className={row.kind === 'sentence' ? 'is-sentence' : ''}>{row.title}</strong>
            {row.lemma && <span className="practice-base-form"><span aria-hidden="true">→ </span><span className="sr-only">기본형 </span>{row.lemma}
              {row.formLabel && <span className="practice-form-chip">{row.formLabel}</span>}</span>}
            {row.detail && <span className="practice-library-detail">{row.detail}</span>}
            <small>{row.source || '직접 저장한 표현'} · {item.status === 'suspended' ? '보관 중' : reviewWhen(item.next_review_date)}</small></span></label>
        <button disabled={Boolean(pending)} onClick={() => toggle(item)}>{pending === String(item.id) ? '저장 중…' : item.status === 'suspended' ? '다시 복습' : '잠시 빼기'}</button>
      </li>;
    })}</ul>
    {selected.length > 0 && <button className="practice-primary" disabled={Boolean(pending)} onClick={() => onPractice(items.filter(item => selected.includes(item.id) && item.status === 'active'))}>{selected.length}개 따로 연습</button>}
    <p className="practice-note">따로 연습한 결과는 예정된 복습 간격을 바꾸지 않아요.</p>
  </section>;
}
