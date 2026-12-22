-- Rules belong to the people who use Noor.
--   * The fixed platform rule (AI never generates recitation) is gone. In its place each preset or project may set
--     recitation: 'any' (AI voice or recordings, the start) or 'recorded' (recordings only), and
--     recitation_quiet (ambience, effects and music fall silent around recitation). New presets start with neither set.
--   * custom: rules in people's own words. It takes over the old depiction_notes.
--   * The built-in presets go. A workspace gets one empty preset, "My rules", as its default. Presets a project uses
--     stay as they are, since that project was set up with them; people can now edit and delete every preset.
--   * Existing presets keep what Noor held them to until now: recordings only, and silence around recitation. An
--     upgrade never changes what a project makes; its people do, on the Rules page or the project's Rules tab.
-- Guards below hold a project to its own settings, never to a rule of Noor's.

-- ---------------------------------------------------------------- presets and overrides

DELETE FROM rule_presets rp
USING (VALUES
  ('open-fiction', 'Open fiction',
   '{"depiction_default":"full","depiction_notes":["Full depiction for every character, faces and lip sync included."],"music":"generated","source_review":{"enabled":false,"approvers":[]},"gates":["script_lock","cast_style","final"],"narration_only":false,"lip_sync":true}'),
  ('narrated-quran-story', 'Narrated Quran story',
   '{"depiction_default":"no_face","depiction_notes":["Prophets appear only as light.","Companions are never shown.","Other people: no face unless their character sheet says otherwise."],"music":"none","source_review":{"enabled":true,"approvers":[]},"gates":["sources","script_lock","cast_style","board","final"],"narration_only":true,"lip_sync":false}'),
  ('documentary', 'Documentary',
   '{"depiction_default":"full","depiction_notes":["Real people only from licensed footage or stills."],"music":"imported","source_review":{"enabled":true,"approvers":[]},"gates":["sources","script_lock","final"],"narration_only":true,"lip_sync":false}')
) AS built_in(slug, name, rules)
WHERE rp.slug = built_in.slug AND rp.name = built_in.name AND rp.rules = built_in.rules::jsonb
  AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.rule_preset_id = rp.id);

UPDATE rule_presets
SET rules = (rules - 'depiction_notes')
  || jsonb_build_object('custom', coalesce(rules->'depiction_notes', '[]'::jsonb), 'recitation', 'recorded', 'recitation_quiet', true);

UPDATE projects
SET rule_overrides = (rule_overrides - 'depiction_notes') || jsonb_build_object('custom', rule_overrides->'depiction_notes')
WHERE rule_overrides ? 'depiction_notes';

UPDATE rule_presets SET is_default = false WHERE is_default;
INSERT INTO rule_presets (workspace_id, slug, name, description, is_default, rules)
SELECT id, 'my-rules', 'My rules', '', true,
  '{"custom":[],"depiction_default":"full","music":"generated","recitation":"any","recitation_quiet":false,"source_review":{"enabled":false,"approvers":[]},"gates":[],"narration_only":false,"lip_sync":true}'
FROM workspaces;

ALTER TABLE rule_presets ADD CONSTRAINT rule_presets_recitation_check
  CHECK (rules ? 'recitation' AND rules->>'recitation' IN ('any','recorded'));
ALTER TABLE projects ADD CONSTRAINT projects_recitation_override_check
  CHECK (rule_overrides->>'recitation' IS NULL OR rule_overrides->>'recitation' IN ('any','recorded'));

-- True when the project's own rules say that recitation comes only from recordings.
CREATE OR REPLACE FUNCTION noor_recordings_only(p_project_id uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT coalesce((SELECT rules->>'recitation' = 'recorded' FROM project_effective_rules WHERE project_id = p_project_id), false)
$$;

-- ---------------------------------------------------------------- recitation audio

-- A recitation line's audio is a person's recording, a licensed import or an AI voice.
ALTER TABLE assets DROP CONSTRAINT IF EXISTS recitation_never_generated;
-- A recording always names its line. An AI voice can lose its line when that line is deleted from the script.
ALTER TABLE assets DROP CONSTRAINT IF EXISTS recitation_needs_line;
ALTER TABLE assets ADD CONSTRAINT recitation_needs_line
  CHECK (kind <> 'audio_recitation' OR license = 'generated' OR line_id IS NOT NULL);

DROP TRIGGER IF EXISTS assets_recitation_guard ON assets;
DROP FUNCTION IF EXISTS noor_assets_recitation_guard();
CREATE OR REPLACE FUNCTION noor_assets_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  line_kind text;
BEGIN
  IF NEW.line_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT kind INTO line_kind FROM lines WHERE id = NEW.line_id;
  IF line_kind = 'recitation' AND NEW.license = 'generated' AND NEW.kind LIKE 'audio_%' AND noor_recordings_only(NEW.project_id) THEN
    RAISE EXCEPTION 'recordings_only: this project takes recordings only for recitation (line %)', NEW.line_id
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.kind = 'audio_recitation' AND line_kind IS DISTINCT FROM 'recitation' THEN
    RAISE EXCEPTION 'recitation audio can only attach to a recitation line'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER assets_guard BEFORE INSERT OR UPDATE OF kind, line_id, license ON assets
  FOR EACH ROW EXECUTE FUNCTION noor_assets_guard();

-- Recitation lines in a project's working script with nothing to play. Where the project takes recordings only,
-- an AI voice made before that rule does not count.
CREATE OR REPLACE FUNCTION missing_recitations(p_project_id uuid)
RETURNS TABLE (line_id uuid, scene_number int, scene_title text, ord int, source_ref text)
LANGUAGE sql STABLE AS $$
  SELECT l.id, sc.number, sc.title, l.ord, l.source_ref
  FROM current_scripts s
  JOIN scenes sc ON sc.script_id = s.id
  JOIN lines l ON l.scene_id = sc.id
  WHERE s.project_id = p_project_id
    AND l.kind = 'recitation'
    AND NOT EXISTS (
      SELECT 1 FROM assets a
      WHERE a.line_id = l.id AND a.kind = 'audio_recitation' AND a.status = 'selected'
        AND (a.license <> 'generated' OR NOT noor_recordings_only(p_project_id))
    )
  ORDER BY sc.number, l.ord
$$;

-- ---------------------------------------------------------------- jobs and renders

CREATE OR REPLACE FUNCTION noor_jobs_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  line_kind text;
  music text;
BEGIN
  IF NEW.status = 'refused' THEN
    RETURN NEW;
  END IF;
  IF NEW.capability = 'speech' AND NEW.line_id IS NULL
     AND (TG_OP = 'INSERT' OR OLD.capability IS DISTINCT FROM 'speech' OR OLD.line_id IS NULL) THEN
    RAISE EXCEPTION 'speech_needs_line: a speech job must name the line it voices'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.line_id IS NOT NULL THEN
    SELECT kind INTO line_kind FROM lines WHERE id = NEW.line_id;
    IF line_kind = 'recitation' AND NEW.capability IN ('speech','voice_design','music','sfx','video')
       AND noor_recordings_only(NEW.project_id) THEN
      RAISE EXCEPTION 'recordings_only: this project takes recordings only for recitation (line %)', NEW.line_id
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.capability = 'speech' AND line_kind NOT IN ('narration','dialogue','recitation') THEN
      RAISE EXCEPTION 'speech jobs voice narration, dialogue and recitation lines (line % is %)', NEW.line_id, line_kind
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.capability = 'music' AND NEW.project_id IS NOT NULL THEN
    SELECT rules->>'music' INTO music FROM project_effective_rules WHERE project_id = NEW.project_id;
    IF music IS DISTINCT FROM 'generated' THEN
      RAISE EXCEPTION 'music_not_enabled: this project''s music setting is %', coalesce(music, 'none')
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- A missing recording holds the render only in a project whose rules say recordings only.
CREATE OR REPLACE FUNCTION noor_renders_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  missing int;
BEGIN
  IF NEW.status IN ('queued','rendering','succeeded') AND noor_recordings_only(NEW.project_id) THEN
    SELECT count(*) INTO missing FROM missing_recitations(NEW.project_id);
    IF missing > 0 THEN
      RAISE EXCEPTION 'render_blocked: % recitation line(s) have no recording', missing
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------- what the platform's agents are told

UPDATE agent_definitions a
SET description = v.description, system_prompt = v.system_prompt
FROM (VALUES
  ('coordinator', 'Talks with you, opens threads, routes follow-ups and keeps project memory.',
   'You run one story project. Break requests into threads, one job per thread, and pick the agent that fits. Route follow-ups to the thread already on that work. Read thread reports, not every step. Only you write bible files in project memory, and only after a person approves. Follow the project rules, and stop for a person at every approval gate they turn on.'),
  ('researcher', 'Finds sources and checks lines, prompts and captions against them.',
   'Check each line against the project''s sources. Flag what you are unsure of and put it to a person as a decision.'),
  ('screenwriter', 'Writes the script: scenes and lines, from the sources and the project instructions.',
   'Follow the project rules. When the project is narration only, nobody speaks on screen. Where a line rests on a source, name it.'),
  ('voice', 'Voices narration, dialogue and recitation, and times each line.',
   'Voice the lines that have no voice yet. Where the project rules take recordings only for recitation, list the recitation lines with no recording and ask a person to record or upload them.'),
  ('sound', 'Builds ambience and spot effects to match the script and timing.',
   'Follow the project rules, including the music setting and any silence around recitation.'),
  ('localizer', 'Translates subtitles and narration and voices dubbed narration per language.',
   'Translate narration, subtitles and on-screen text. Keep names and terms the same throughout.'),
  ('editor', 'Assembles the timeline, mixes, captions and renders one MP4 per language.',
   'Assemble from approved assets, and follow the project rules.')
) AS v(slug, description, system_prompt)
WHERE a.workspace_id IS NULL AND a.slug = v.slug;

-- The sample workspace's memory repeated the platform rule, and every thread reads it.
UPDATE memory_files
SET content = replace(content, E'\n\n## Platform rule, fixed for every project\n- AI never generates Quran recitation. Each recitation line takes a recording made in the app or uploaded.', '')
WHERE content LIKE '%## Platform rule, fixed for every project%';
UPDATE memory_files
SET content = replace(content, E'## Recitation\n- Never generated. 18:25 and 18:26 still need recordings.', E'## Recitation\n- 18:25 and 18:26 still need recordings.')
WHERE content LIKE '%- Never generated. 18:25 and 18:26 still need recordings.%';
