-- Script to scenes (offline phase one, step 3).
--   * A scene names the sound of its place (the ambience bed under the whole scene).
--   * Shots belong to a script version: a new version brings its own shots, and the old ones stay with the old
--     version (with their keyframes) instead of being deleted. Shot numbers are unique within a scene.
--   * current_shots: the shots of each project's working script.

ALTER TABLE scenes ADD COLUMN IF NOT EXISTS ambience text NOT NULL DEFAULT '';

ALTER TABLE shots DROP CONSTRAINT IF EXISTS shots_project_id_number_key;
ALTER TABLE shots ADD CONSTRAINT shots_scene_number_key UNIQUE (scene_id, number);
CREATE INDEX IF NOT EXISTS shots_project_idx ON shots (project_id);

CREATE OR REPLACE VIEW current_shots AS
SELECT sh.*
FROM shots sh
JOIN scenes sc ON sc.id = sh.scene_id
JOIN current_scripts cs ON cs.id = sc.script_id;

-- A speech job names the narration or dialogue line it voices when it is made (so free text can't be voiced).
-- When the creator later deletes that line, the job's record stays, with its cost, and only loses the link.
-- So the rule moves from a CHECK (which also blocks the ON DELETE SET NULL) into the jobs guard.
ALTER TABLE jobs DROP CONSTRAINT IF EXISTS speech_needs_line;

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
    RAISE EXCEPTION 'speech_needs_line: a speech job must name the narration or dialogue line it voices'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.line_id IS NOT NULL THEN
    SELECT kind INTO line_kind FROM lines WHERE id = NEW.line_id;
    IF line_kind = 'recitation' AND NEW.capability NOT IN ('align','transcribe','llm') THEN
      RAISE EXCEPTION 'recitation_never_generated: % jobs cannot target recitation line %', NEW.capability, NEW.line_id
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.capability = 'speech' AND line_kind NOT IN ('narration','dialogue') THEN
      RAISE EXCEPTION 'speech jobs only voice narration or dialogue lines (line % is %)', NEW.line_id, line_kind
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
