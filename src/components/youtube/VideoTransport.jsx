import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import useLongPress from '../../hooks/useLongPress';
import { useDismissable } from '../../hooks/useDismissable';
import { formatTime } from '../../services/ai/youtube';

// The row keeps the fastest few speeds (the everyday ones); slower ones sit one
// level deeper in the ⋯ menu, so the row fits a 360px phone in one line.
const ROW_SPEED_COUNT = 3;
const speedLabel = (s) => (Number.isInteger(s) ? `${s}.0x` : `${s}x`);
// Room kept between an open menu and the bottom of the screen.
const MENU_EDGE_GAP = 12;
// Below this much room under the row, the menu opens upward when there is more room there.
const MENU_COMFORT = 200;

const PlayIcon = () => (
  <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M6 3.5v13l11-6.5z" fill="currentColor" /></svg>
);
const PauseIcon = () => (
  <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
    <rect x="4.5" y="3.5" width="4" height="13" rx="1" fill="currentColor" />
    <rect x="11.5" y="3.5" width="4" height="13" rx="1" fill="currentColor" />
  </svg>
);
const MoreIcon = () => (
  <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
    <circle cx="4.5" cy="10" r="1.75" fill="currentColor" />
    <circle cx="10" cy="10" r="1.75" fill="currentColor" />
    <circle cx="15.5" cy="10" r="1.75" fill="currentColor" />
  </svg>
);
const CheckIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M3 8.5l3.2 3L13 4.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const BookmarkGlyph = () => (
  <svg width="10" height="14" viewBox="0 0 12 16" aria-hidden="true"><path d="M1 1h10v14l-5-3-5 3z" fill="currentColor" /></svg>
);

/**
 * Everything under the video in one 44px row plus a full-width timeline:
 *   [play/pause] [time — long-press bookmarks] [fast speeds] [⋯ the rest]
 *   [──────────── scrubber (44px hit area, 4px track) ────────────]
 *
 * The ⋯ menu holds the less-used options: slower speeds, the bookmark (jump /
 * remove / save here), and whatever the page adds through `menuSections`
 * ({ label, items: [{ key, label, meta, kind: 'radio'|'check'|undefined,
 * checked, tone: 'danger', disabled, busy, onSelect }] }).
 */
export default function VideoTransport({
  currentTime,
  duration,
  onSeek,
  reading,
  playing,
  waiting = false,
  onTogglePlay,
  speeds,
  rate,
  rateLoading = false,
  onRate,
  speedTitle,
  menuSections = [],
}) {
  const bookmark = reading.bookmark?.kind === 'video' ? reading.bookmark : null;
  const atBookmark = !!bookmark && Math.abs(bookmark.time - currentTime) < 1;
  const toggleBookmarkHere = useCallback(
    () => (atBookmark ? reading.remove() : reading.save({ kind: 'video', time: currentTime, duration })),
    [atBookmark, reading, currentTime, duration],
  );
  const timePress = useLongPress({ disabled: !reading.ready, onLongPress: toggleBookmarkHere });

  // While a finger/mouse holds the thumb it follows the drag, not the playback
  // clock: in slow mode the clock only jumps once the seek burst settles. The
  // label follows the thumb too. Drag ticks are marked `scrubbing` (cheap,
  // buffered-only seeks); letting go makes one full seek to where it stopped.
  // A press that never moved the thumb (a tap on it, a cancelled touch) seeks
  // nothing: its value is the time at pointerdown, already behind the playback.
  const [dragTime, setDragTime] = useState(null);
  const dragMoved = useRef(false);
  const endDrag = (event) => {
    if (dragTime === null) return;
    if (dragMoved.current) onSeek(Number(event.currentTarget.value));
    dragMoved.current = false;
    setDragTime(null);
  };
  const shownTime = dragTime ?? currentTime;
  const max = duration || 1;
  const fill = `${Math.min(100, Math.max(0, (Math.min(shownTime, max) / max) * 100))}%`;

  const sorted = [...speeds].sort((a, b) => a - b);
  const rowSpeeds = sorted.slice(-ROW_SPEED_COUNT);
  const menuSpeeds = sorted.slice(0, Math.max(0, sorted.length - ROW_SPEED_COUNT));
  const rateInMenu = !rowSpeeds.includes(rate);

  const sections = [];
  if (menuSpeeds.length) {
    sections.push({
      label: '더 느리게',
      items: menuSpeeds.map((s) => ({
        key: `speed-${s}`,
        label: speedLabel(s),
        meta: speedTitle?.(s),
        kind: 'radio',
        checked: rate === s,
        busy: rateLoading && rate === s,
        onSelect: () => onRate(s),
      })),
    });
  }
  sections.push({
    label: '북마크',
    note: bookmark ? undefined : '재생 시간을 길게 눌러도 저장돼요.',
    items: bookmark
      ? [
        { key: 'bm-go', label: '북마크로 이동', meta: formatTime(bookmark.time), disabled: !reading.ready, onSelect: () => onSeek(bookmark.time) },
        { key: 'bm-remove', label: '북마크 지우기', disabled: !reading.ready, onSelect: () => reading.remove() },
      ]
      : [
        { key: 'bm-save', label: '지금 위치 북마크', meta: formatTime(currentTime), disabled: !reading.ready, onSelect: toggleBookmarkHere },
      ],
  });
  sections.push(...menuSections.filter((section) => section?.items?.length));

  return (
    <div className="video-transport">
      <div className="transport-row">
        <button
          type="button"
          className="transport-play"
          aria-label={playing ? '일시정지' : '재생'}
          aria-busy={waiting || undefined}
          onClick={onTogglePlay}
        >
          {playing ? <PauseIcon /> : <PlayIcon />}
          {waiting && <span className="transport-wait-ring" aria-hidden="true" />}
        </button>

        <button
          type="button"
          className={`transport-time${atBookmark ? ' bookmarked' : ''}`}
          {...timePress}
          disabled={!reading.ready}
          aria-label={`재생 시간 ${formatTime(currentTime)} / ${formatTime(duration)}. 길게 누르면 북마크 ${atBookmark ? '지우기' : '저장'}`}
        >
          {bookmark && <span className="transport-time-mark"><BookmarkGlyph /></span>}
          <span className="transport-time-now">{formatTime(shownTime)}</span>
          <span className="transport-time-total"> / {formatTime(duration)}</span>
        </button>

        <div className="transport-speeds" role="group" aria-label="재생 속도">
          {rowSpeeds.map((s) => {
            const active = rate === s;
            const loading = rateLoading && active;
            return (
              <button
                type="button"
                key={s}
                className={`speed-button${active ? ' active' : ''}${loading ? ' loading' : ''}`}
                aria-pressed={active}
                aria-busy={loading || undefined}
                title={speedTitle?.(s)}
                onClick={() => onRate(s)}
              >
                {speedLabel(s)}
              </button>
            );
          })}
        </div>

        <TransportMenu
          sections={sections}
          badge={rateInMenu ? speedLabel(rate) : null}
        />
      </div>

      <div className="transport-scrubber">
        <input
          type="range"
          aria-label="재생 위치"
          aria-valuetext={formatTime(shownTime)}
          min="0"
          max={max}
          step="0.1"
          value={Math.min(shownTime, max)}
          disabled={!duration}
          style={{ '--fill': fill }}
          onPointerDown={(event) => {
            dragMoved.current = false;
            setDragTime(Number(event.currentTarget.value));
          }}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onBlur={endDrag}
          onChange={(event) => {
            const time = Number(event.target.value);
            if (dragTime !== null) {
              dragMoved.current = true;
              setDragTime(time);
              onSeek(time, { scrubbing: true });
            } else {
              onSeek(time);
            }
          }}
        />
        {bookmark && duration > 0 && (
          <span
            className="transport-bookmark-tick"
            aria-hidden="true"
            style={{ '--at': Math.min(1, Math.max(0, bookmark.time / duration)) }}
          />
        )}
      </div>
    </div>
  );
}

// ⋯ button and its menu. Opens below the row, as tall as the space left there
// allows (the rest scrolls); when little is left below (a phone held sideways),
// it opens upward instead. The space is measured inside the panel that clips the
// menu, so its last items can always be reached. Closes on a choice, Escape, Tab, a resize, or a press
// outside (which does nothing else); focus
// moves into the menu on open and back to ⋯ on close. Arrow keys move between
// items.
function TransportMenu({ sections, badge }) {
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState({ up: false, maxHeight: null });
  const buttonRef = useRef(null);
  const menuRef = useRef(null);
  const menuId = useId();

  const close = useCallback((restoreFocus = true) => {
    setOpen(false);
    if (restoreFocus) buttonRef.current?.focus({ preventScroll: true });
  }, []);

  const items = () => Array.from(menuRef.current?.querySelectorAll('[data-menu-item]:not(:disabled)') || []);

  const openMenu = () => {
    const button = buttonRef.current;
    const rect = (button?.closest('.transport-row') || button)?.getBoundingClientRect();
    if (!rect) {
      setPlacement({ up: false, maxHeight: null });
    } else {
      const viewport = window.visualViewport?.height ?? window.innerHeight;
      // The menu is clipped by the side panel (overflow: hidden), not just the screen.
      const clip = button.closest('.youtube-side')?.getBoundingClientRect();
      const top = Math.max(0, clip?.top ?? 0);
      const bottom = Math.min(viewport, clip?.bottom ?? viewport);
      const below = bottom - rect.bottom - MENU_EDGE_GAP;
      const above = rect.top - top - MENU_EDGE_GAP;
      const up = below < MENU_COMFORT && above > below;
      setPlacement({ up, maxHeight: Math.max(0, up ? above : below) });
    }
    setOpen(true);
  };

  useLayoutEffect(() => {
    if (open) items()[0]?.focus({ preventScroll: true });
  }, [open]);

  // Escape closes it (the app's shared dismiss layer), focus going back to ⋯.
  useDismissable(open, close);

  // Page scroll/resize moves the row away from where the menu was measured.
  useEffect(() => {
    if (!open) return undefined;
    const onResize = () => close(false);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [open, close]);

  const onMenuKeyDown = (event) => {
    const list = items();
    const at = list.indexOf(document.activeElement);
    const move = (to) => { event.preventDefault(); list[(to + list.length) % list.length]?.focus(); };
    if (event.key === 'Tab') close(false);
    else if (event.key === 'ArrowDown') move(at + 1);
    else if (event.key === 'ArrowUp') move(at < 0 ? list.length - 1 : at - 1);
    else if (event.key === 'Home') move(0);
    else if (event.key === 'End') move(list.length - 1);
  };

  return (
    <div className="transport-more-wrap">
      <button
        type="button"
        ref={buttonRef}
        className={`transport-more${open ? ' open' : ''}`}
        aria-label={badge ? `더 보기, 지금 속도 ${badge}` : '더 보기'}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => (open ? close() : openMenu())}
      >
        <MoreIcon />
        {badge && <span className="transport-more-badge" aria-hidden="true">{badge}</span>}
      </button>
      {open && (
        // A press outside lands here for its whole gesture (down, up, click)
        // and only closes the menu, so it never also seeks or drags below.
        <div
          className="transport-menu-backdrop"
          aria-hidden="true"
          onClick={() => close(false)}
        />
      )}
      {open && (
        <div
          id={menuId}
          ref={menuRef}
          className={`transport-menu${placement.up ? ' transport-menu--up' : ''}`}
          role="menu"
          aria-label="재생 옵션"
          style={placement.maxHeight != null ? { maxHeight: placement.maxHeight } : undefined}
          onKeyDown={onMenuKeyDown}
        >
          {sections.map((section) => (
            <div className="transport-menu-section" role="group" aria-label={section.label} key={section.label}>
              <div className="transport-menu-label" aria-hidden="true">{section.label}</div>
              {section.items.map((item) => {
                const role = item.kind === 'radio' ? 'menuitemradio' : item.kind === 'check' ? 'menuitemcheckbox' : 'menuitem';
                return (
                  <button
                    type="button"
                    key={item.key}
                    data-menu-item=""
                    role={role}
                    aria-checked={item.kind ? !!item.checked : undefined}
                    aria-busy={item.busy || undefined}
                    disabled={item.disabled}
                    className={`transport-menu-item${item.tone === 'danger' ? ' danger' : ''}${item.busy ? ' loading' : ''}`}
                    onClick={() => {
                      close();
                      item.onSelect?.();
                    }}
                  >
                    <span className="transport-menu-text">
                      <span className="transport-menu-item-label">{item.label}</span>
                      {item.meta && <span className="transport-menu-meta">{item.meta}</span>}
                    </span>
                    {item.kind && item.checked && <span className="transport-menu-check"><CheckIcon /></span>}
                  </button>
                );
              })}
              {section.note && <p className="transport-menu-note">{section.note}</p>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
