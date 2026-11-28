-- Library search: each source's AI title / summary / keywords and its text in
-- embedded chunks, written by /api/index-source as the signed-in user, and the
-- search function /api/search calls.
--
-- search_sources(p_terms, p_embedding, p_limit, p_offset, p_pinned_only, p_words):
--   only the caller's sources (SECURITY INVOKER + auth.uid(); RLS applies too).
--   exact = any term occurs (case-insensitive, LIKE wildcards escaped) in the
--   source's title, AI title, a keyword or any chunk, or any of p_words (the
--   query's base form) occurs there as a whole word. Exact matches come first
--   (newest first), then by the best chunk's cosine similarity to p_embedding
--   (NULL: exact only).
--   snippet: <= 160 characters of the best chunk, around the first exact hit
--   when there is one. Sources not indexed yet still match exactly on title.
--
-- Idempotent: safe to run more than once. Mirrored in supabase-schema.sql.

CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;

-- ---------------------------------------------------------------------------
-- Per-source search metadata

CREATE TABLE IF NOT EXISTS public.source_search_meta (
  source_id BIGINT PRIMARY KEY REFERENCES public.sources(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  ai_title TEXT,
  summary TEXT,
  keywords TEXT[] NOT NULL DEFAULT '{}',
  -- The title before the AI title replaced it (so it can be reverted). Set also
  -- when the learner's own title was kept: non-NULL means "decided, never again".
  original_title TEXT,
  -- Hash of the indexed text + chunker version + embedding model; unchanged
  -- material is not re-embedded. NULL makes the next index call redo the work.
  content_hash TEXT,
  -- INDEX_VERSION (src/utils/searchIndexVersion.js) the row was written under;
  -- Home's back-fill re-indexes a row below the current one.
  index_version INTEGER,
  indexed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- For a table made by an earlier draft of this file.
ALTER TABLE public.source_search_meta ADD COLUMN IF NOT EXISTS index_version INTEGER;

CREATE INDEX IF NOT EXISTS idx_source_search_meta_user_id
  ON public.source_search_meta(user_id);

-- ---------------------------------------------------------------------------
-- Embedded text chunks

CREATE TABLE IF NOT EXISTS public.source_search_chunks (
  id BIGSERIAL PRIMARY KEY,
  source_id BIGINT NOT NULL REFERENCES public.sources(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  chunk_index INTEGER NOT NULL CHECK (chunk_index >= 0),
  content TEXT NOT NULL,
  embedding extensions.vector(768),
  UNIQUE (source_id, chunk_index)
);

CREATE INDEX IF NOT EXISTS idx_source_search_chunks_user_id
  ON public.source_search_chunks(user_id);
-- Substring (ILIKE '%term%') matches over the text.
CREATE INDEX IF NOT EXISTS idx_source_search_chunks_content_trgm
  ON public.source_search_chunks USING gin (content extensions.gin_trgm_ops);

-- ---------------------------------------------------------------------------
-- Row-level security: own rows, and only for a source the caller owns (so no
-- one can occupy another user's source_id and block its index).

ALTER TABLE public.source_search_meta ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.source_search_chunks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.source_search_meta FROM anon;
REVOKE ALL ON public.source_search_chunks FROM anon;
REVOKE ALL ON SEQUENCE public.source_search_chunks_id_seq FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.source_search_meta TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.source_search_chunks TO authenticated;
GRANT USAGE, SELECT ON SEQUENCE public.source_search_chunks_id_seq TO authenticated;

DROP POLICY IF EXISTS "Users can view own search meta" ON public.source_search_meta;
CREATE POLICY "Users can view own search meta" ON public.source_search_meta
  FOR SELECT USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can insert own search meta" ON public.source_search_meta;
CREATE POLICY "Users can insert own search meta" ON public.source_search_meta
  FOR INSERT WITH CHECK (auth.uid() = user_id AND EXISTS (
    SELECT 1 FROM public.sources s WHERE s.id = source_id AND s.user_id = auth.uid()));
DROP POLICY IF EXISTS "Users can update own search meta" ON public.source_search_meta;
CREATE POLICY "Users can update own search meta" ON public.source_search_meta
  FOR UPDATE USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id AND EXISTS (
    SELECT 1 FROM public.sources s WHERE s.id = source_id AND s.user_id = auth.uid()));
DROP POLICY IF EXISTS "Users can delete own search meta" ON public.source_search_meta;
CREATE POLICY "Users can delete own search meta" ON public.source_search_meta
  FOR DELETE USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can view own search chunks" ON public.source_search_chunks;
CREATE POLICY "Users can view own search chunks" ON public.source_search_chunks
  FOR SELECT USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can insert own search chunks" ON public.source_search_chunks;
CREATE POLICY "Users can insert own search chunks" ON public.source_search_chunks
  FOR INSERT WITH CHECK (auth.uid() = user_id AND EXISTS (
    SELECT 1 FROM public.sources s WHERE s.id = source_id AND s.user_id = auth.uid()));
DROP POLICY IF EXISTS "Users can update own search chunks" ON public.source_search_chunks;
CREATE POLICY "Users can update own search chunks" ON public.source_search_chunks
  FOR UPDATE USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id AND EXISTS (
    SELECT 1 FROM public.sources s WHERE s.id = source_id AND s.user_id = auth.uid()));
DROP POLICY IF EXISTS "Users can delete own search chunks" ON public.source_search_chunks;
CREATE POLICY "Users can delete own search chunks" ON public.source_search_chunks
  FOR DELETE USING (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- Daily quota kind for embeddings (api/_lib/security.js QUOTAS.embed)

ALTER TABLE public.api_usage DROP CONSTRAINT IF EXISTS api_usage_kind_check;
ALTER TABLE public.api_usage ADD CONSTRAINT api_usage_kind_check
  CHECK (kind IN ('gemini', 'whisper_sec', 'screenshot', 'pdf_proxy', 'embed'));

-- ---------------------------------------------------------------------------
-- Search

-- At most 160 characters of `content` starting a little before position `at`;
-- a word cut at either edge is dropped (only a short one, so text without
-- spaces keeps its window).
CREATE OR REPLACE FUNCTION public.search_snippet(content TEXT, at INTEGER)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  WITH w AS (
    SELECT greatest(1, coalesce(at, 1) - 60) AS start
  ), cut AS (
    SELECT w.start, substr(content, w.start, 160) AS text,
      w.start + 160 <= char_length(content) AS clipped_end
    FROM w
  )
  SELECT btrim(
    CASE WHEN clipped_end THEN regexp_replace(head, '\s\S{0,20}$', '') ELSE head END)
  FROM (
    SELECT clipped_end,
      CASE WHEN start > 1 THEN regexp_replace(text, '^\S{0,20}\s', '') ELSE text END AS head
    FROM cut
  ) t;
$$;

-- The first signature (no p_words) is replaced, not overloaded.
DROP FUNCTION IF EXISTS public.search_sources(TEXT[], extensions.vector, INTEGER, INTEGER, BOOLEAN);

CREATE OR REPLACE FUNCTION public.search_sources(
  p_terms TEXT[],
  p_embedding extensions.vector(768),
  p_limit INTEGER DEFAULT 4,
  p_offset INTEGER DEFAULT 0,
  p_pinned_only BOOLEAN DEFAULT FALSE,
  p_words TEXT[] DEFAULT '{}'
)
RETURNS TABLE (source_id BIGINT, exact BOOLEAN, score REAL, snippet TEXT)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, extensions
AS $$
  WITH raw AS (
    SELECT lower(btrim(t)) AS term, FALSE AS whole
    FROM unnest(coalesce(p_terms, '{}'::text[])) AS t
    UNION
    SELECT lower(btrim(w)), TRUE
    FROM unnest(coalesce(p_words, '{}'::text[])) AS w
  ),
  terms AS (
    -- A typed term matches anywhere, only as itself: \ % _ are escaped for LIKE
    -- (escape char \). A base form (p_words) matches only as a whole word, so
    -- "go" (from "went") is not found inside "good" or "ago".
    SELECT term, whole,
      '%' || replace(replace(replace(term, '\', '\\'), '%', '\%'), '_', '\_') || '%' AS pattern,
      '\m' || regexp_replace(term, '([.^$*+?()\[\]{}|\\])', '\\\1', 'g') || '\M' AS word_rx
    FROM raw
    WHERE term <> ''
  ),
  mine AS (
    SELECT s.id, s.title, s.created_at
    FROM sources s
    WHERE s.user_id = auth.uid()
      AND (NOT coalesce(p_pinned_only, FALSE) OR s.pinned IS TRUE)
  ),
  -- Every term found in a chunk, and where it starts.
  chunk_terms AS (
    SELECT c.source_id, c.chunk_index, c.content,
      CASE WHEN t.whole THEN regexp_instr(c.content, t.word_rx, 1, 1, 0, 'i')
        ELSE strpos(lower(c.content), t.term) END AS at
    FROM source_search_chunks c
    JOIN mine m ON m.id = c.source_id
    JOIN terms t ON (CASE WHEN t.whole THEN c.content ~* t.word_rx ELSE c.content ILIKE t.pattern END)
  ),
  -- First chunk (in reading order) holding any term, at its first hit.
  chunk_hit AS (
    SELECT DISTINCT ON (ct.source_id) ct.source_id, ct.content, ct.at
    FROM chunk_terms ct
    ORDER BY ct.source_id, ct.chunk_index, ct.at
  ),
  meta_hit AS (
    SELECT m.id AS source_id
    FROM mine m
    LEFT JOIN source_search_meta sm ON sm.source_id = m.id
    WHERE EXISTS (
      SELECT 1 FROM terms t
      WHERE CASE WHEN t.whole THEN
          m.title ~* t.word_rx
          OR sm.ai_title ~* t.word_rx
          OR EXISTS (SELECT 1 FROM unnest(sm.keywords) AS k WHERE k ~* t.word_rx)
        ELSE
          m.title ILIKE t.pattern
          OR sm.ai_title ILIKE t.pattern
          OR EXISTS (SELECT 1 FROM unnest(sm.keywords) AS k WHERE k ILIKE t.pattern)
        END
    )
  ),
  -- The chunk closest in meaning to the query, per source.
  nearest AS (
    SELECT DISTINCT ON (c.source_id)
      c.source_id, c.content, (1 - (c.embedding <=> p_embedding))::real AS similarity
    FROM source_search_chunks c
    JOIN mine m ON m.id = c.source_id
    WHERE p_embedding IS NOT NULL AND c.embedding IS NOT NULL
    ORDER BY c.source_id, c.embedding <=> p_embedding
  ),
  candidates AS (
    SELECT m.id, m.created_at,
      (ch.source_id IS NOT NULL OR mh.source_id IS NOT NULL) AS exact,
      n.similarity,
      CASE
        WHEN ch.source_id IS NOT NULL THEN public.search_snippet(ch.content, ch.at)
        WHEN n.source_id IS NOT NULL THEN public.search_snippet(n.content, 1)
        ELSE public.search_snippet(coalesce(sm.summary, ''), 1)
      END AS snippet
    FROM mine m
    LEFT JOIN chunk_hit ch ON ch.source_id = m.id
    LEFT JOIN meta_hit mh ON mh.source_id = m.id
    LEFT JOIN nearest n ON n.source_id = m.id
    LEFT JOIN source_search_meta sm ON sm.source_id = m.id
    WHERE ch.source_id IS NOT NULL OR mh.source_id IS NOT NULL OR n.source_id IS NOT NULL
  )
  -- Exact matches newest first whether or not the query was embedded, so a page
  -- asked for with and without an embedding pages over the same exact block;
  -- then the merely similar ones, closest first.
  SELECT c.id, c.exact, coalesce(c.similarity, 0)::real, c.snippet
  FROM candidates c
  ORDER BY c.exact DESC,
    CASE WHEN c.exact THEN NULL ELSE c.similarity END DESC NULLS LAST,
    c.created_at DESC, c.id DESC
  LIMIT greatest(0, least(coalesce(p_limit, 4), 50))
  OFFSET greatest(0, coalesce(p_offset, 0));
$$;

REVOKE ALL ON FUNCTION public.search_snippet(TEXT, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_snippet(TEXT, INTEGER) TO authenticated;
REVOKE ALL ON FUNCTION public.search_sources(TEXT[], extensions.vector, INTEGER, INTEGER, BOOLEAN, TEXT[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_sources(TEXT[], extensions.vector, INTEGER, INTEGER, BOOLEAN, TEXT[]) TO authenticated;
