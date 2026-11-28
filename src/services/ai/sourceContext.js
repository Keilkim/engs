// The learning material the AI chat sends with each turn. A source is usually
// far longer than one request should carry, so it is cut to a budget around
// where the learner is (the page being read, the caption being played) plus a
// thin, even sample of everything else, so "what is the conclusion?" still has
// something to go on. Nothing here is a head-only slice: that is what made the
// chat blind to every page after the third.

export const PAGE_CONTEXT_BUDGET = 8000;
// Same total as the old YouTube overview + window, so the cost per turn is unchanged.
export const CAPTION_CONTEXT_BUDGET = 2500;
// Share of a PDF's budget kept for excerpts of the pages outside the window.
const OVERVIEW_SHARE = 0.2;
// Share of a video's budget for the captions around the playback position.
const CAPTION_WINDOW_SHARE = 0.45;
// A long single page (a web screenshot) is cut into runs of this many words.
const CHUNK_WORDS = 40;

const squash = value => String(value ?? '').replace(/\s+/g, ' ').trim();
const joinedLength = (list, sep) => list.reduce((sum, item) => sum + item.length, 0) + Math.max(0, list.length - 1) * sep.length;

export function clip(text, max) {
  if (text.length <= max) return text;
  if (max < 2) return '';
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${space > max * 0.6 ? cut.slice(0, space) : cut}…`;
}

// Evenly spread picks over the whole list, always including the first and last.
function spread(n, count) {
  if (count >= n) return [...Array(n).keys()];
  if (count === 1) return [0];
  return [...new Set(Array.from({ length: count }, (_, k) => Math.round((k * (n - 1)) / (count - 1))))];
}

/**
 * Evenly spaced items from across the whole list that fit `budget`. Each item
 * is clipped to `pieceMax` first, so one long item can't push out the rest and
 * the sample always reaches the end of the material.
 */
export function sampleEvenly(items, budget, { pieceMax = 200, sep = '\n' } = {}) {
  const pieces = items.map(squash).filter(Boolean).map(piece => clip(piece, pieceMax)).filter(Boolean);
  if (pieces.length === 0 || budget <= 0) return '';
  const average = joinedLength(pieces, sep) / pieces.length + sep.length;
  for (let count = Math.min(pieces.length, Math.max(1, Math.floor(budget / average))); count > 0; count -= 1) {
    const picked = spread(pieces.length, count).map(index => pieces[index]);
    if (joinedLength(picked, sep) <= budget) return picked.join(sep);
  }
  return clip(pieces[0], budget);
}

/**
 * Contiguous window of `units` (strings) around `focus` that fits `budget`,
 * widening alternately forward and back; a side stops at the first unit that
 * no longer fits, the other side keeps going. Empty units are skipped.
 * @returns {number[]} chosen indices in their original order
 */
export function fillAround(units, focus, budget, sep = '\n') {
  const chosen = [];
  let left = budget;
  const take = index => {
    const cost = units[index].length + (chosen.length ? sep.length : 0);
    if (cost > left) return false;
    chosen.push(index);
    left -= cost;
    return true;
  };
  if (units[focus] && !take(focus)) return [];
  let after = focus + 1;
  let before = focus - 1;
  let afterOpen = true;
  let beforeOpen = true;
  while ((afterOpen && after < units.length) || (beforeOpen && before >= 0)) {
    if (afterOpen && after < units.length) {
      if (!units[after] || take(after)) after += 1;
      else afterOpen = false;
    }
    if (beforeOpen && before >= 0) {
      if (!units[before] || take(before)) before -= 1;
      else beforeOpen = false;
    }
  }
  return chosen.sort((a, b) => a - b);
}

const wordsText = words => squash((words || []).map(word => word?.text || '').join(' '));

// One page that is too long for its share: keep the runs of words nearest the
// reading spot (`focusY`, 0-100 down the page), or an even sample of the whole
// page when the spot is unknown.
function condensePage(words, budget, focusY) {
  const chunks = [];
  for (let start = 0; start < words.length; start += CHUNK_WORDS) {
    const slice = words.slice(start, start + CHUNK_WORDS);
    const ys = slice.map(word => word?.bbox?.y).filter(Number.isFinite);
    chunks.push({ text: wordsText(slice), y: ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : NaN });
  }
  const sep = ' … ';
  if (!Number.isFinite(focusY) || chunks.some(chunk => !Number.isFinite(chunk.y))) {
    return sampleEvenly(chunks.map(chunk => chunk.text), budget, { pieceMax: budget, sep });
  }
  const nearest = chunks.reduce((best, chunk, index) => (
    Math.abs(chunk.y - focusY) < Math.abs(chunks[best].y - focusY) ? index : best
  ), 0);
  const texts = chunks.map(chunk => chunk.text);
  const chosen = fillAround(texts, nearest, budget, sep);
  return chosen.length ? chosen.map(index => texts[index]).join(sep) : clip(texts[nearest], budget);
}

// A PDF page's own text layer (ocr_data.pages[].text) is exact; OCR words are the
// fallback for images, screenshots and PDFs saved before the text layer was kept.
const pageText = entry => squash(entry?.text) || wordsText(entry?.words);

// Condensing needs word positions; a page with only a text layer is sampled by line.
function condenseFocus(entry, budget, focusY) {
  const fromWords = entry?.words?.length ? condensePage(entry.words, budget, focusY) : '';
  return fromWords || sampleEvenly(String(entry?.text || '').split(/\n+/), budget, { pieceMax: budget, sep: ' … ' });
}

// Saved articles keep their HTML (the viewer renders it). Markup is not reading material, and
// block elements are where paragraphs break, so they become line breaks before any budgeting.
const BLOCK_TAG = /<\/?(?:p|div|br|li|ul|ol|h[1-6]|tr|td|th|table|section|article|header|footer|blockquote|pre|figure|figcaption|hr)\b[^>]*>/gi;
const ENTITY = /&(?:#(\d+)|#x([\da-f]+)|(amp|lt|gt|quot|apos|nbsp));/gi;
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function articleText(content) {
  const raw = String(content || '');
  if (!/<[a-z!/][^>]*>/i.test(raw)) return raw;
  return raw
    .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(BLOCK_TAG, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(ENTITY, (match, dec, hex, name) => (dec ? String.fromCodePoint(Number(dec))
      : hex ? String.fromCodePoint(parseInt(hex, 16)) : NAMED[name.toLowerCase()] ?? match));
}

// Paragraphs, with any paragraph longer than `max` cut into word runs that fit it, so a single
// huge paragraph (or an article saved on one line) cannot shrink the whole sample to one piece.
function boundedUnits(text, max) {
  return text.split(/\n+/).map(squash).filter(Boolean).flatMap(paragraph => {
    if (paragraph.length <= max) return [paragraph];
    const runs = [];
    let run = '';
    for (const word of paragraph.split(' ')) {
      if (run && run.length + 1 + word.length > max) { runs.push(run); run = ''; }
      run = run ? `${run} ${word}` : word;
    }
    if (run) runs.push(run);
    return runs;
  });
}
const ARTICLE_PIECE = 600;

// Saved articles are plain text; everything else is OCR'd pages.
const isTextSource = source => (source.type === 'url' && source.content) || !source.ocr_data?.pages?.length;

// Page citations only make sense when the context carries page labels.
export function pageCitationStyle(source) {
  return source && !isTextSource(source) ? 'page' : null;
}

/**
 * PDF / image / screenshot sources: the page being read, then neighbouring
 * pages outward, then short excerpts of the remaining pages.
 * @param {object} source  sources row (ocr_data.pages[].words[] with text and bbox in %)
 * @param {{ page?: number, y?: number, budget?: number }} focus  0-based page and
 *   the reading spot on it as a percentage of the page height, when known
 */
export function buildPageContext(source, { page = 0, y, budget = PAGE_CONTEXT_BUDGET } = {}) {
  if (!source) return '';
  const pages = source.ocr_data?.pages;
  // Text sources have no pages, and no reading position either.
  if (isTextSource(source)) {
    const units = boundedUnits(articleText(source.content), ARTICLE_PIECE);
    const content = units.join('\n');
    if (content.length <= budget) return content;
    return sampleEvenly(units, budget, { pieceMax: ARTICLE_PIECE });
  }

  const total = pages.length;
  const focus = Math.min(Math.max(0, Math.trunc(page) || 0), total - 1);
  const title = source.title || 'Untitled';
  const label = index => `[${title}, p.${index + 1}/${total}]`;
  const texts = pages.map(pageText);
  const blocks = texts.map((text, index) => (text ? `${label(index)}\n${text}` : ''));
  const header = `[The learner is now reading p.${focus + 1}/${total}]`;
  const whole = blocks.filter(Boolean).join('\n\n');
  if (header.length + 2 + whole.length <= budget) return `${header}\n\n${whole}`;

  const overviewTitle = '[Other pages, excerpts]';
  let left = budget - header.length - 2;
  const overviewBudget = total > 1 ? Math.floor(left * OVERVIEW_SHARE) : 0;
  left -= overviewBudget;

  // The page being read always goes in, condensed if it alone is over budget.
  const focusRoom = left - label(focus).length - 1;
  const focusText = texts[focus].length <= focusRoom ? texts[focus] : condenseFocus(pages[focus], focusRoom, y);
  const shown = new Map(focusText ? [[focus, `${label(focus)}\n${focusText}`]] : []);
  left -= focusText ? shown.get(focus).length : 0;

  const neighbours = blocks.map((block, index) => (index === focus ? '' : block));
  const nearby = fillAround(neighbours, focus, left - (focusText ? 2 : 0), '\n\n');
  for (const index of nearby) {
    shown.set(index, blocks[index]);
    left -= blocks[index].length + 2;
  }

  const rest = texts.map((text, index) => (text && !shown.has(index) ? `p.${index + 1}: ${text}` : '')).filter(Boolean);
  const overview = sampleEvenly(rest, overviewBudget + Math.max(0, left) - overviewTitle.length - 3, { pieceMax: 200 });
  const body = [...shown.keys()].sort((a, b) => a - b).map(index => shown.get(index));
  return [header, ...body, ...(overview ? [`${overviewTitle}\n${overview}`] : [])].join('\n\n');
}

/**
 * YouTube: the captions around the playback position plus timestamped samples
 * spread across the whole video (always up to the last caption).
 * @param {{ start: number, text: string }[]} segments
 * @param {number} currentIndex  caption being played (-1 when none)
 * @param {{ stamp: (seconds: number) => string, budget?: number }} options
 */
export function buildCaptionContext(segments, currentIndex, { stamp, budget = CAPTION_CONTEXT_BUDGET }) {
  if (!segments?.length) return '';
  const lines = segments.map(segment => {
    const text = squash(segment?.text);
    return text ? `[${stamp(segment.start)}] ${text}` : '';
  });
  const whole = lines.filter(Boolean).join('\n');
  if (whole.length <= budget) return whole;

  const focus = Math.min(Math.max(0, currentIndex), segments.length - 1);
  const windowTitle = `[현재 위치(${stamp(segments[focus]?.start ?? 0)}) 부근 자막]`;
  const overviewTitle = '[영상 전체 개요]';
  const windowBudget = Math.floor(budget * CAPTION_WINDOW_SHARE) - windowTitle.length - 1;
  const nearby = fillAround(lines, focus, windowBudget);
  const windowText = nearby.map(index => lines[index]).join('\n');
  const overviewBudget = budget - windowTitle.length - windowText.length - overviewTitle.length - 4;
  const overview = sampleEvenly(lines, overviewBudget, { pieceMax: 120 });
  return `${overviewTitle}\n${overview}\n\n${windowTitle}\n${windowText}`;
}
