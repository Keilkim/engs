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
