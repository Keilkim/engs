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
CREATE INDEX IF NOT EXISTS idx_review_items_annotation_id
  ON public.review_items(annotation_id);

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
