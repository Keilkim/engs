-- ============================================
-- ENGS 앱 Supabase 데이터베이스 스키마
-- Supabase SQL Editor에서 실행하세요
-- ============================================

-- 1. sources (학습 소스)
CREATE TABLE IF NOT EXISTS sources (
  id BIGSERIAL PRIMARY KEY,
  user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
  title VARCHAR(255) NOT NULL,
  type VARCHAR(20) NOT NULL CHECK (type IN ('pdf', 'url', 'image', 'screenshot', 'youtube')),
  content TEXT,
  thumbnail TEXT,
  screenshot TEXT,
  pages TEXT,
  ocr_data JSONB,
  file_path TEXT,
  youtube_data JSONB,
  captions_data JSONB,
  source_language VARCHAR(10),
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  last_accessed TIMESTAMP WITH TIME ZONE,
  pinned BOOLEAN DEFAULT FALSE,
  to_read BOOLEAN DEFAULT FALSE
);

-- Migration: Add screenshot column if not exists
-- ALTER TABLE sources ADD COLUMN IF NOT EXISTS screenshot TEXT;

-- Migration: Add pages column for PDF page images (JSON array of base64 strings)
-- ALTER TABLE sources ADD COLUMN IF NOT EXISTS pages TEXT;

-- Migration: Add ocr_data column for pre-computed word positions (JSONB)
-- ALTER TABLE sources ADD COLUMN IF NOT EXISTS ocr_data JSONB;
-- ocr_data structure:
-- {
--   "pages": [
--     { "pageIndex": 0, "words": [{ "text": "Hello", "bbox": { "x": 10.5, "y": 5.2, "width": 8.3, "height": 2.1 } }] }
--   ]
-- }

-- Migration: Add pinned and to_read columns
-- ALTER TABLE sources ADD COLUMN IF NOT EXISTS pinned BOOLEAN DEFAULT FALSE;
-- ALTER TABLE sources ADD COLUMN IF NOT EXISTS to_read BOOLEAN DEFAULT FALSE;

-- Migration: Update type constraint to include 'screenshot'
-- Run this if you already have the sources table:
-- DO $$
-- DECLARE
--     constraint_name TEXT;
-- BEGIN
--     FOR constraint_name IN
--         SELECT conname FROM pg_constraint
--         WHERE conrelid = 'sources'::regclass AND contype = 'c'
--         AND pg_get_constraintdef(oid) LIKE '%type%'
--     LOOP
--         EXECUTE 'ALTER TABLE sources DROP CONSTRAINT ' || constraint_name;
--     END LOOP;
-- END $$;
-- ALTER TABLE sources ADD CONSTRAINT sources_type_check
--   CHECK (type IN ('pdf', 'url', 'image', 'screenshot'));

-- Migration: Update type constraint to include 'youtube'
-- DO $$
-- DECLARE
--     constraint_name TEXT;
-- BEGIN
--     FOR constraint_name IN
--         SELECT conname FROM pg_constraint
--         WHERE conrelid = 'sources'::regclass AND contype = 'c'
--         AND pg_get_constraintdef(oid) LIKE '%type%'
--     LOOP
--         EXECUTE 'ALTER TABLE sources DROP CONSTRAINT ' || constraint_name;
--     END LOOP;
-- END $$;
-- ALTER TABLE sources ADD CONSTRAINT sources_type_check
--   CHECK (type IN ('pdf', 'url', 'image', 'screenshot', 'youtube'));

-- YouTube-related columns (youtube_data / captions_data / source_language) are part of
-- the CREATE TABLE above. For an existing table, apply them with:
-- ALTER TABLE sources ADD COLUMN IF NOT EXISTS youtube_data JSONB;
-- ALTER TABLE sources ADD COLUMN IF NOT EXISTS captions_data JSONB;
-- ALTER TABLE sources ADD COLUMN IF NOT EXISTS source_language VARCHAR(10);
-- youtube_data structure:
-- {
--   "video_id": "abc123",
--   "channel": "Channel Name",
--   "duration": 300,
--   "has_captions": true,
--   "caption_source": "youtube",  -- 'youtube' | 'whisper' | 'manual'
--   "thumbnail_url": "https://..."
-- }
-- captions_data structure:
-- {
--   "segments": [{ "start": 0.0, "end": 5.2, "text": "Hello world" }],
--   "language": "en",
--   "source": "youtube"  -- 'youtube' | 'whisper' | 'manual'
-- }

-- 2. annotations (어노테이션 - 하이라이트/메모)
CREATE TABLE IF NOT EXISTS annotations (
  id BIGSERIAL PRIMARY KEY,
  user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
  -- Nullable: manual dictionary entries (Add Word / Add Pattern) are not tied to a source.
  source_id BIGINT REFERENCES sources(id) ON DELETE CASCADE,
  type VARCHAR(20) NOT NULL CHECK (type IN ('highlight', 'memo')),
  coordinates TEXT,
  selected_text TEXT,
  memo_content TEXT,
  ai_analysis_json TEXT,
  selection_rect TEXT,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Migration: Add selection_rect column for image annotations
-- ALTER TABLE annotations ADD COLUMN IF NOT EXISTS selection_rect TEXT;

-- 3. review_items (복습 아이템)
-- stack: 모르면 +1, 알면 -1. -10이면 완전히 외움 (더 이상 출현 안함)
-- stack이 높을수록 자주 등장 (가중치)
CREATE TABLE IF NOT EXISTS review_items (
  id BIGSERIAL PRIMARY KEY,
  user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
  annotation_id BIGINT REFERENCES annotations(id) ON DELETE CASCADE NOT NULL,
  next_review_date DATE NOT NULL,
  interval_days INTEGER DEFAULT 1,
  ease_factor REAL DEFAULT 2.5,
  repetitions INTEGER DEFAULT 0,
  stack INTEGER DEFAULT 0,
  last_reviewed TIMESTAMP WITH TIME ZONE,
  status VARCHAR(20) DEFAULT 'active' CHECK (status IN ('active', 'completed', 'suspended'))
);

-- Migration: Add stack column if not exists
-- ALTER TABLE review_items ADD COLUMN IF NOT EXISTS stack INTEGER DEFAULT 0;

-- 4. chat_logs (채팅 로그)
CREATE TABLE IF NOT EXISTS chat_logs (
  id BIGSERIAL PRIMARY KEY,
  user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
  source_id BIGINT REFERENCES sources(id) ON DELETE SET NULL,
  role VARCHAR(10) NOT NULL CHECK (role IN ('user', 'assistant')),
  message TEXT NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  is_scrapped BOOLEAN DEFAULT FALSE
);

-- 5. user_stats (사용자 통계)
CREATE TABLE IF NOT EXISTS user_stats (
  id BIGSERIAL PRIMARY KEY,
  user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
  date DATE NOT NULL,
  study_time_seconds INTEGER DEFAULT 0,
  cards_reviewed INTEGER DEFAULT 0,
  cards_correct INTEGER DEFAULT 0,
  sources_added INTEGER DEFAULT 0,
  UNIQUE(user_id, date)
);

-- 6. notification_settings (알림 설정)
CREATE TABLE IF NOT EXISTS notification_settings (
  id BIGSERIAL PRIMARY KEY,
  user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL UNIQUE,
  push_enabled BOOLEAN DEFAULT TRUE,
  review_reminder_enabled BOOLEAN DEFAULT TRUE,
  review_reminder_time TIME DEFAULT '09:00',
  encouragement_enabled BOOLEAN DEFAULT TRUE,
  achievement_enabled BOOLEAN DEFAULT TRUE
);

-- 7. push_tokens (푸시 토큰)
CREATE TABLE IF NOT EXISTS push_tokens (
  id BIGSERIAL PRIMARY KEY,
  user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
  token VARCHAR(500) NOT NULL,
  device_type VARCHAR(20) CHECK (device_type IN ('ios', 'android', 'web')),
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  is_active BOOLEAN DEFAULT TRUE
);

-- ============================================
-- 인덱스 생성
-- ============================================

CREATE INDEX IF NOT EXISTS idx_sources_user_id ON sources(user_id);
CREATE INDEX IF NOT EXISTS idx_sources_created_at ON sources(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sources_pinned ON sources(user_id, pinned) WHERE pinned = TRUE;
CREATE INDEX IF NOT EXISTS idx_sources_to_read ON sources(user_id, to_read) WHERE to_read = TRUE;

CREATE INDEX IF NOT EXISTS idx_annotations_user_id ON annotations(user_id);
CREATE INDEX IF NOT EXISTS idx_annotations_source_id ON annotations(source_id);

CREATE INDEX IF NOT EXISTS idx_review_items_user_id ON review_items(user_id);
CREATE INDEX IF NOT EXISTS idx_review_items_next_review ON review_items(next_review_date);
-- supabase/migrations/20261128_review_and_fk_indexes.sql
-- FK cascade target, due-card reads, latest review time.
CREATE INDEX IF NOT EXISTS idx_review_items_annotation_id ON review_items(annotation_id);
CREATE INDEX IF NOT EXISTS idx_review_items_user_status_due ON review_items(user_id, status, next_review_date);
CREATE INDEX IF NOT EXISTS idx_review_items_user_last_reviewed ON review_items(user_id, last_reviewed DESC);

CREATE INDEX IF NOT EXISTS idx_chat_logs_user_id ON chat_logs(user_id);
CREATE INDEX IF NOT EXISTS idx_chat_logs_created_at ON chat_logs(created_at DESC);
-- FK ON DELETE SET NULL target, per-source chat history.
CREATE INDEX IF NOT EXISTS idx_chat_logs_source_id ON chat_logs(source_id);
CREATE INDEX IF NOT EXISTS idx_chat_logs_user_source_created ON chat_logs(user_id, source_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_user_stats_user_date ON user_stats(user_id, date);

-- ============================================
-- Row Level Security (RLS) 정책
-- 사용자는 자신의 데이터만 접근 가능
-- ============================================

-- RLS 활성화
ALTER TABLE sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE annotations ENABLE ROW LEVEL SECURITY;
ALTER TABLE review_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_stats ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE push_tokens ENABLE ROW LEVEL SECURITY;

-- sources 정책
CREATE POLICY "Users can view own sources" ON sources
  FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users can insert own sources" ON sources
  FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can update own sources" ON sources
  FOR UPDATE USING (auth.uid() = user_id);
CREATE POLICY "Users can delete own sources" ON sources
  FOR DELETE USING (auth.uid() = user_id);

-- annotations 정책
CREATE POLICY "Users can view own annotations" ON annotations
  FOR SELECT USING (auth.uid() = user_id);
-- 남의 source_id 를 참조하는 행은 만들 수 없게 함
CREATE POLICY "Users can insert own annotations" ON annotations
  FOR INSERT WITH CHECK (
    auth.uid() = user_id
    AND (annotations.source_id IS NULL OR EXISTS (
      SELECT 1 FROM sources s WHERE s.id = annotations.source_id AND s.user_id = auth.uid()))
  );
CREATE POLICY "Users can update own annotations" ON annotations
  FOR UPDATE USING (auth.uid() = user_id)
  WITH CHECK (
    auth.uid() = user_id
    AND (annotations.source_id IS NULL OR EXISTS (
      SELECT 1 FROM sources s WHERE s.id = annotations.source_id AND s.user_id = auth.uid()))
  );
CREATE POLICY "Users can delete own annotations" ON annotations
  FOR DELETE USING (auth.uid() = user_id);

-- review_items 정책
CREATE POLICY "Users can view own review_items" ON review_items
  FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users can insert own review_items" ON review_items
  FOR INSERT WITH CHECK (
    auth.uid() = user_id
    AND EXISTS (SELECT 1 FROM annotations a
                WHERE a.id = review_items.annotation_id AND a.user_id = auth.uid())
  );
CREATE POLICY "Users can update own review_items" ON review_items
  FOR UPDATE USING (auth.uid() = user_id)
  WITH CHECK (
    auth.uid() = user_id
    AND EXISTS (SELECT 1 FROM annotations a
                WHERE a.id = review_items.annotation_id AND a.user_id = auth.uid())
  );
CREATE POLICY "Users can delete own review_items" ON review_items
  FOR DELETE USING (auth.uid() = user_id);

-- chat_logs 정책
CREATE POLICY "Users can view own chat_logs" ON chat_logs
  FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users can insert own chat_logs" ON chat_logs
  FOR INSERT WITH CHECK (
    auth.uid() = user_id
    AND (chat_logs.source_id IS NULL OR EXISTS (
      SELECT 1 FROM sources s WHERE s.id = chat_logs.source_id AND s.user_id = auth.uid()))
  );
CREATE POLICY "Users can update own chat_logs" ON chat_logs
  FOR UPDATE USING (auth.uid() = user_id)
  WITH CHECK (
    auth.uid() = user_id
    AND (chat_logs.source_id IS NULL OR EXISTS (
      SELECT 1 FROM sources s WHERE s.id = chat_logs.source_id AND s.user_id = auth.uid()))
  );
CREATE POLICY "Users can delete own chat_logs" ON chat_logs
  FOR DELETE USING (auth.uid() = user_id);

-- user_stats 정책
CREATE POLICY "Users can view own user_stats" ON user_stats
  FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users can insert own user_stats" ON user_stats
  FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can update own user_stats" ON user_stats
  FOR UPDATE USING (auth.uid() = user_id);

-- notification_settings 정책
CREATE POLICY "Users can view own notification_settings" ON notification_settings
  FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users can insert own notification_settings" ON notification_settings
  FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can update own notification_settings" ON notification_settings
  FOR UPDATE USING (auth.uid() = user_id);

-- push_tokens 정책
CREATE POLICY "Users can view own push_tokens" ON push_tokens
  FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users can insert own push_tokens" ON push_tokens
  FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can update own push_tokens" ON push_tokens
  FOR UPDATE USING (auth.uid() = user_id);
CREATE POLICY "Users can delete own push_tokens" ON push_tokens
  FOR DELETE USING (auth.uid() = user_id);

-- ============================================
-- Storage 버킷 생성 (Supabase Dashboard에서 실행)
-- ============================================
-- 1. Storage > Create new bucket
-- 2. Name: "sources"
-- 3. Public bucket: ON (또는 필요에 따라 OFF)
--
-- 또는 SQL로:
-- INSERT INTO storage.buckets (id, name, public)
-- VALUES ('sources', 'sources', true);

-- 업로드/조회/삭제 모두 본인 폴더({user_id}/...)로 제한.
-- 버킷이 public 이면 getPublicUrl 링크는 RLS 없이 열리므로, 별도의 public SELECT
-- 정책은 두지 않습니다(두면 anon 키로 전체 파일 목록을 list 할 수 있음).
-- remove()는 SELECT+DELETE 가 모두 필요합니다.
CREATE POLICY "Users upload to own folder"
ON storage.objects FOR INSERT
TO authenticated
WITH CHECK (bucket_id = 'sources' AND (storage.foldername(name))[1] = auth.uid()::text);

CREATE POLICY "Users read own folder"
ON storage.objects FOR SELECT
TO authenticated
USING (bucket_id = 'sources' AND (storage.foldername(name))[1] = auth.uid()::text);

CREATE POLICY "Users delete own folder"
ON storage.objects FOR DELETE
TO authenticated
USING (bucket_id = 'sources' AND (storage.foldername(name))[1] = auth.uid()::text);

-- ============================================
-- 유료 API 사용량 한도 (Vercel /api 의 consumeQuota 가 RPC 로 호출)
-- 정책이 없으므로 클라이언트는 직접 읽기/쓰기 불가, 아래 함수만 본인 행을 증가시킴.
-- ============================================
CREATE TABLE IF NOT EXISTS api_usage (
  user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
  day DATE NOT NULL,
  -- Named so migrations can extend it (migrations/20261129_source_search.sql added 'embed').
  kind TEXT NOT NULL CONSTRAINT api_usage_kind_check CHECK (kind IN ('gemini', 'whisper_sec', 'screenshot', 'pdf_proxy', 'embed')),
  used BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day, kind)
);
ALTER TABLE api_usage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON api_usage FROM anon, authenticated;

CREATE OR REPLACE FUNCTION consume_api_quota(p_kind TEXT, p_amount INTEGER, p_limit INTEGER)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
BEGIN
  -- p_amount > 0: a caller can only ever add to its own usage, never reduce it.
  IF v_uid IS NULL OR p_amount IS NULL OR p_amount <= 0 OR p_limit IS NULL OR p_amount > p_limit THEN
    RETURN FALSE;
  END IF;
  INSERT INTO api_usage AS u (user_id, day, kind, used)
  VALUES (v_uid, CURRENT_DATE, p_kind, p_amount)
  ON CONFLICT (user_id, day, kind)
  DO UPDATE SET used = u.used + EXCLUDED.used
  WHERE u.used + EXCLUDED.used <= p_limit;
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION consume_api_quota(TEXT, INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION consume_api_quota(TEXT, INTEGER, INTEGER) TO authenticated;

-- Dictionary tab counts in one call (migrations/20261129_dictionary_counts.sql).
-- Text that is not valid JSON reads as NULL instead of failing the whole count.
CREATE OR REPLACE FUNCTION public.try_jsonb(value TEXT)
RETURNS JSONB
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
BEGIN
  RETURN value::jsonb;
EXCEPTION WHEN others THEN
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.dictionary_counts()
RETURNS TABLE (words BIGINT, word_rows BIGINT, grammar BIGINT, patterns BIGINT)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  WITH candidates AS (
    SELECT a.selected_text, a.source_id, public.try_jsonb(a.ai_analysis_json) AS analysis
    FROM annotations a
    WHERE a.user_id = auth.uid()
      AND a.type = 'highlight'
      -- The lists' own server filters, so only their rows are parsed.
      AND (a.ai_analysis_json ILIKE '%"isVocabulary":true%'
        OR a.ai_analysis_json ILIKE '%"type":"grammar"%'
        OR a.ai_analysis_json ILIKE '%"type":"sentence_pattern"%')
  ),
  vocabulary AS (
    SELECT lower(split_part(coalesce(
      nullif(btrim(analysis ->> 'lemmaKey'), ''),
      nullif(btrim(analysis ->> 'lemma'), ''),
      btrim(selected_text)
    ), '|', 1)) AS base
    FROM candidates
    WHERE jsonb_typeof(analysis) = 'object' AND analysis -> 'isVocabulary' = 'true'::jsonb
  )
  SELECT
    (SELECT count(DISTINCT base) FROM vocabulary WHERE base <> ''),
    (SELECT count(*) FROM vocabulary),
    (SELECT count(*) FROM candidates
      WHERE jsonb_typeof(analysis) = 'object' AND analysis ->> 'type' = 'grammar'),
    (SELECT count(*) FROM candidates
      WHERE jsonb_typeof(analysis) = 'object' AND analysis ->> 'type' = 'sentence_pattern'
        AND source_id IS NULL);
$$;

REVOKE ALL ON FUNCTION public.try_jsonb(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.try_jsonb(TEXT) TO authenticated;
REVOKE ALL ON FUNCTION public.dictionary_counts() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dictionary_counts() TO authenticated;

-- supabase/migrations/20261214090001_vocabulary_candidates.sql
-- Narrow the dictionary check for saves and review-card transfers. The app
-- still compares full keys, parts of speech and inferred legacy forms.
-- Adding a stored generated column rewrites annotations once. Schedule this
-- step for a quiet window on an existing database.
CREATE OR REPLACE FUNCTION public.vocabulary_bucket(analysis_text TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE STRICT
SET search_path = ''
AS $$
DECLARE
  stored JSONB;
BEGIN
  stored := analysis_text::jsonb -> 'lemmaKey';
  -- Keep unkeyed rows for the client's context-sensitive legacy inference.
  IF jsonb_typeof(stored) IS DISTINCT FROM 'string' THEN RETURN ''; END IF;
  -- Bound index entries even for very long manual phrases. Prefix collisions
  -- only add candidates, never decide whether a card is created.
  RETURN left(split_part(btrim(stored #>> '{}', E' \t\r\n\f'), '|', 1), 128);
EXCEPTION WHEN data_exception THEN
  -- Some older text is readable by JSON.parse but not by PostgreSQL jsonb.
  RETURN '';
END;
$$;

-- A plain indexed column lets the planner constrain both keys under RLS.
-- NULL skips non-vocabulary rows. An empty bucket keeps legacy candidates.
ALTER TABLE public.annotations ADD COLUMN IF NOT EXISTS vocabulary_bucket TEXT
  GENERATED ALWAYS AS (CASE
    WHEN type = 'highlight' AND ai_analysis_json ILIKE '%"isVocabulary":true%'
      THEN public.vocabulary_bucket(ai_analysis_json)
  END) STORED;

CREATE INDEX IF NOT EXISTS idx_annotations_user_vocabulary
  ON public.annotations(user_id, vocabulary_bucket, id)
  WHERE vocabulary_bucket IS NOT NULL;

CREATE OR REPLACE FUNCTION public.vocabulary_candidates(p_base TEXT, p_active_only BOOLEAN)
RETURNS TABLE (id BIGINT, selected_text TEXT, ai_analysis_json TEXT, card_status TEXT)
LANGUAGE sql
STABLE SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT a.id, a.selected_text, a.ai_analysis_json, card.state
  FROM public.annotations a
  CROSS JOIN LATERAL (
    -- One row per annotation, even for historical duplicates. A suspended
    -- or completed card blocks a transfer but does not block a new save.
    SELECT CASE WHEN bool_or(r.status = 'active') THEN 'active'
                WHEN count(*) > 0 THEN 'inactive' END AS state
    FROM public.review_items r
    WHERE r.annotation_id = a.id AND r.user_id = auth.uid()
  ) card
  WHERE a.user_id = auth.uid()
    AND a.vocabulary_bucket IN (left(p_base, 128), '')
    AND (NOT p_active_only OR card.state = 'active')
  ORDER BY a.id;
$$;

REVOKE ALL ON FUNCTION public.vocabulary_bucket(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.vocabulary_bucket(TEXT) TO authenticated;
REVOKE ALL ON FUNCTION public.vocabulary_candidates(TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.vocabulary_candidates(TEXT, BOOLEAN) TO authenticated;

-- supabase/migrations/20261214090002_saved_expressions.sql
-- Read all expressions in a menu in one index lookup per distinct name.
-- The sentence, OCR boxes and review schedule remain in the original tables.
CREATE SCHEMA IF NOT EXISTS engs_internal;
CREATE TABLE IF NOT EXISTS engs_internal.saved_expressions (
  annotation_id BIGINT NOT NULL REFERENCES public.annotations(id) ON DELETE CASCADE,
  ordinal BIGINT NOT NULL,
  user_id UUID NOT NULL,
  expression_key TEXT NOT NULL,
  -- Limit the index width even for long free-form input. Always compare the full key too.
  prefix TEXT GENERATED ALWAYS AS (left(expression_key, 128)) STORED,
  standalone BOOLEAN NOT NULL,
  PRIMARY KEY (annotation_id, ordinal)
);
CREATE INDEX IF NOT EXISTS idx_saved_expressions_lookup
  ON engs_internal.saved_expressions(user_id, prefix, standalone DESC);
ALTER TABLE engs_internal.saved_expressions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS read_own_expressions ON engs_internal.saved_expressions;
CREATE POLICY read_own_expressions ON engs_internal.saved_expressions
  FOR SELECT TO authenticated USING (user_id = auth.uid());
REVOKE ALL ON engs_internal.saved_expressions FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA engs_internal TO authenticated;
GRANT SELECT ON engs_internal.saved_expressions TO authenticated;

-- Mirror patternKey in src/services/savedPatterns.js. Ignore unreadable legacy rows.
CREATE OR REPLACE FUNCTION engs_internal.expression_names(raw TEXT, surface TEXT)
RETURNS TABLE (expression_key TEXT, standalone BOOLEAN)
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
DECLARE
  a JSONB;
  item JSONB;
  entries JSONB;
  parts JSONB;
  label TEXT;
BEGIN
  IF raw IS NULL OR (raw NOT LIKE '%grammar%' AND raw NOT LIKE '%sentence_pattern%'
    AND NOT (raw LIKE '%isVocabulary%' AND coalesce(surface, '') LIKE '% %')) THEN RETURN; END IF;
  BEGIN
    a := raw::jsonb;
  EXCEPTION WHEN data_exception THEN
    RETURN;
  END;
  standalone := coalesce(a->>'type' = 'sentence_pattern', false);
  IF standalone THEN
    entries := jsonb_build_array(jsonb_build_object('words', a->'parts'));
  ELSIF a->>'type' = 'grammar' AND jsonb_typeof(a->'patterns') = 'array' THEN
    entries := a->'patterns';
  ELSIF a->'isVocabulary' = 'true'::jsonb AND surface LIKE '% %' THEN
    entries := jsonb_build_array(jsonb_build_object('words', jsonb_build_array(surface)));
  ELSE
    RETURN;
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(entries) LOOP
    label := NULL;
    FOR parts IN SELECT item->'words' UNION ALL SELECT item->'spans' LOOP
      IF jsonb_typeof(parts) = 'array' THEN
        SELECT string_agg(value #>> '{}', ' ' ORDER BY n) INTO label
        FROM jsonb_array_elements(parts) WITH ORDINALITY AS piece(value, n)
        WHERE jsonb_typeof(value) = 'string';
        EXIT WHEN btrim(label) <> '';
      END IF;
    END LOOP;
    IF standalone AND coalesce(btrim(label), '') = '' THEN
      label := coalesce(nullif(a->>'pattern', ''), surface);
    END IF;
    expression_key := btrim(regexp_replace(
      translate(lower(normalize(label, NFKC)), '‘’', ''''''), '\.{3,}|[[:space:]]+', ' ', 'g'));
    expression_key := btrim(regexp_replace(expression_key, ' +', ' ', 'g'));
    IF expression_key <> '' THEN RETURN NEXT; END IF;
  END LOOP;
END;
$$;

-- Only the trigger maintains this derived index. The calling user must already
-- have passed the annotations policy. The trigger takes its owner from NEW.
CREATE OR REPLACE FUNCTION engs_internal.index_saved_expressions()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    DELETE FROM engs_internal.saved_expressions WHERE annotation_id = OLD.id;
  END IF;
  IF NEW.type = 'highlight' THEN
    INSERT INTO engs_internal.saved_expressions(annotation_id, ordinal, user_id, expression_key, standalone)
    SELECT NEW.id, n, NEW.user_id, k, p
    FROM engs_internal.expression_names(NEW.ai_analysis_json, NEW.selected_text) WITH ORDINALITY AS e(k, p, n);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION engs_internal.index_saved_expressions() FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE TRIGGER index_saved_expressions
AFTER INSERT OR UPDATE OF type, ai_analysis_json, selected_text, user_id ON public.annotations
FOR EACH ROW EXECUTE FUNCTION engs_internal.index_saved_expressions();

-- Existing rows use exactly the same extraction rule as new ones.
INSERT INTO engs_internal.saved_expressions(annotation_id, ordinal, user_id, expression_key, standalone)
SELECT a.id, e.n, a.user_id, e.k, e.p
FROM public.annotations a
CROSS JOIN LATERAL engs_internal.expression_names(a.ai_analysis_json, a.selected_text)
  WITH ORDINALITY AS e(k, p, n)
WHERE a.type = 'highlight' AND a.ai_analysis_json IS NOT NULL
ON CONFLICT (annotation_id, ordinal) DO NOTHING;

-- A saved pattern (+P) also counts as known in a sentence. Prefer it if both exist.
CREATE OR REPLACE FUNCTION public.saved_expression_matches(p_keys TEXT[], p_ignored BIGINT[] DEFAULT '{}')
RETURNS TABLE (expression_key TEXT, standalone BOOLEAN)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT requested.k, hit.standalone
  FROM (SELECT DISTINCT unnest(p_keys) AS k) requested
  CROSS JOIN LATERAL (
    SELECT e.standalone
    FROM engs_internal.saved_expressions e
    WHERE e.user_id = auth.uid() AND e.prefix = left(requested.k, 128)
      AND e.expression_key = requested.k AND e.annotation_id <> ALL(p_ignored)
    ORDER BY e.standalone DESC
    LIMIT 1
  ) hit;
$$;
REVOKE ALL ON FUNCTION public.saved_expression_matches(TEXT[], BIGINT[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.saved_expression_matches(TEXT[], BIGINT[]) TO authenticated;

-- ============================================
-- 자료 검색 (migrations/20261129_source_search.sql)
-- /api/index-source 가 사용자 권한으로 색인을 쓰고, /api/search 가 search_sources 를 호출.
-- ============================================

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
