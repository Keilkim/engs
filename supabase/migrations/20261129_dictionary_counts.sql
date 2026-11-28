-- Dictionary tab counts (My Dictionary: 단어 / 문법 / 문장 패턴) in one call, so the
-- numbers show before the lists, which carry every analysis, arrive.
--
-- ai_analysis_json is TEXT, and a substring filter such as '%"type":"grammar"%' also
-- matches a nested value (a word's examples). These counts read each row's analysis as
-- JSON and test the top-level fields, the same rule the lists apply on the device
-- (getVocabularyWithSource, getGrammarPatterns, getSentencePatterns in
-- src/services/annotation.ts).
--
-- words: distinct base words, from the stored lemmaKey ("go|동사" -> "go"), else the
-- stored lemma, else the saved text. An estimate: rows saved before base forms were
-- stored group by forms the device infers later, so the list's own count is final.
--
-- SECURITY INVOKER: row-level security on annotations applies as for any select, and
-- auth.uid() scopes the rows to the caller. Idempotent. Mirrored in supabase-schema.sql.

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
