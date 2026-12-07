-- Sound design per scene (offline phase one, step 4).
--   * An ambience bed belongs to a scene (assets.scene_id), whether generated or imported.
--   * mix settings: a scene's ambience level, and a sound cue's level and offset from the line it sits before.
--   * timelines.levels: the project's level per layer (narration, recitation, ambience, effects, music, ducking).

ALTER TABLE assets ADD COLUMN IF NOT EXISTS scene_id uuid REFERENCES scenes(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS assets_scene_idx ON assets (scene_id) WHERE scene_id IS NOT NULL;

ALTER TABLE scenes ADD COLUMN IF NOT EXISTS mix jsonb NOT NULL DEFAULT '{}'::jsonb;   -- { ambience_db }
ALTER TABLE lines ADD COLUMN IF NOT EXISTS mix jsonb NOT NULL DEFAULT '{}'::jsonb;    -- { gain_db, offset_ms } for sound cues
ALTER TABLE timelines ADD COLUMN IF NOT EXISTS levels jsonb NOT NULL DEFAULT '{}'::jsonb;
