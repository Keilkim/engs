import { useEffect, useEffectEvent, useMemo, useState } from 'react';
import { readingBookmarks } from '../../services/readingBookmark';
import { getBookmarkDimensions } from '../../services/source';
import { bookmarkProgress } from '../../utils/readingBookmark';

export default function useRecentBookmark(userId, sourceId, automatic) {
  const [result, setResult] = useState(null);
  const cached = useMemo(() => readingBookmarks.peek(userId, sourceId), [userId, sourceId]);
  const rememberedPages = useEffectEvent(() => automatic?.kind === 'document' ? automatic.pages : undefined);
  useEffect(() => {
    if (!userId || sourceId == null) return;
    let active = true;
    async function load() {
      const bookmark = await readingBookmarks.load(sourceId);
      if (!active) return;
      setResult({ userId, sourceId, bookmark });
      if (bookmark && bookmarkProgress(bookmark) == null) {
        const dimensions = await getBookmarkDimensions(sourceId, bookmark.kind, rememberedPages());
        if (active) setResult({ userId, sourceId, bookmark, dimensions });
      }
    }
    load().catch(() => {}); // The last locally verified bookmark is usable offline.
    return () => { active = false; };
  }, [userId, sourceId]);

  const current = result?.userId === userId && result?.sourceId === sourceId ? result : null;
  const bookmark = current ? current.bookmark : cached;
  // A newer automatic position must never move a manual bookmark. Its length
  // can still fill the missing denominator of a bookmark from an older client.
  const position = bookmark ?? automatic;
  const lengths = bookmark?.kind === automatic?.kind ? automatic : null;
  return { bookmark, progress: bookmarkProgress(position, {
    pages: current?.dimensions?.pages ?? lengths?.pages,
    duration: current?.dimensions?.duration ?? lengths?.duration,
  }) };
}
