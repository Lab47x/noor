-- Noor core schema (v1).
-- Workspace > Project > Thread, with workspace libraries (characters, styles, voices, agents, assets).
-- Content rules (depiction, music, source review, gates) are data: presets per workspace, overrides per project.
-- One platform rule is fixed and enforced here, not only in the app:
--   AI never generates Quran recitation. Recitation lines take only recordings a person makes or imports.

-- ---------------------------------------------------------------- helpers

CREATE OR REPLACE FUNCTION noor_touch_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------- people and tenancy

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_user_id  text UNIQUE,                 -- id from the auth provider (Neon Managed Better Auth)
  email         text NOT NULL,
  display_name  text NOT NULL,
  initials      text NOT NULL DEFAULT '',
  color         text NOT NULL DEFAULT '#d8973c',
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));
CREATE TRIGGER users_touch BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION noor_touch_updated_at();

CREATE TABLE workspaces (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug                text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,40}$'),
  name                text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  initials            text NOT NULL DEFAULT '',
  color               text NOT NULL DEFAULT '#e5a03c',
  plan                text NOT NULL DEFAULT 'creator',
  default_models      jsonb NOT NULL DEFAULT '{}'::jsonb,
  monthly_budget_usd  numeric(12,2) NOT NULL DEFAULT 0 CHECK (monthly_budget_usd >= 0),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER workspaces_touch BEFORE UPDATE ON workspaces FOR EACH ROW EXECUTE FUNCTION noor_touch_updated_at();

CREATE TABLE workspace_members (
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role          text NOT NULL CHECK (role IN ('owner','admin','editor','viewer')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX workspace_members_user_idx ON workspace_members (user_id);

-- ---------------------------------------------------------------- rules

-- rules jsonb: { depiction_default, depiction_notes[], music: none|imported|generated,
--   source_review: { enabled, approvers[] }, gates[]: sources|script_lock|cast_style|board|final,
--   narration_only, lip_sync }. Validated by the app (src/shared/rules.ts).
CREATE TABLE rule_presets (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  slug          text NOT NULL,
  name          text NOT NULL,
  description   text NOT NULL DEFAULT '',
  rules         jsonb NOT NULL,
  is_default    boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, slug),
  CHECK (rules->>'music' IN ('none','imported','generated'))
);
CREATE UNIQUE INDEX rule_presets_one_default ON rule_presets (workspace_id) WHERE is_default;
CREATE TRIGGER rule_presets_touch BEFORE UPDATE ON rule_presets FOR EACH ROW EXECUTE FUNCTION noor_touch_updated_at();

-- ---------------------------------------------------------------- libraries

CREATE TABLE styles (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id         uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name                 text NOT NULL,
  description          text NOT NULL DEFAULT '',
  token                text,                                   -- e.g. @noor_anime_v2
  palette              text[] NOT NULL DEFAULT '{}',
  rules                text NOT NULL DEFAULT '',
  lora                 jsonb,
  reference_asset_ids  uuid[] NOT NULL DEFAULT '{}',
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX styles_ws_idx ON styles (workspace_id);
CREATE TRIGGER styles_touch BEFORE UPDATE ON styles FOR EACH ROW EXECUTE FUNCTION noor_touch_updated_at();

CREATE TABLE voices (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id       uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name               text NOT NULL,
  provider           text NOT NULL,
  provider_voice_id  text,
  design_prompt      text NOT NULL DEFAULT '',
  languages          text[] NOT NULL DEFAULT '{}',
  words_per_minute   int,
  consent_note       text NOT NULL DEFAULT '',
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX voices_ws_idx ON voices (workspace_id);
CREATE TRIGGER voices_touch BEFORE UPDATE ON voices FOR EACH ROW EXECUTE FUNCTION noor_touch_updated_at();

CREATE TABLE characters (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id               uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  slug                       text NOT NULL,
  name                       text NOT NULL,
  name_native                text NOT NULL DEFAULT '',
  role                       text NOT NULL DEFAULT '',
  visual_description         text NOT NULL DEFAULT '',
  wardrobe                   text[] NOT NULL DEFAULT '{}',
  depiction                  text NOT NULL DEFAULT 'full'
                             CHECK (depiction IN ('full','no_face','light_only','silhouette','offscreen')),
  depiction_rules            text[] NOT NULL DEFAULT '{}',
  token                      text,
  palette                    text[] NOT NULL DEFAULT '{}',
  reference_sheet_asset_ids  uuid[] NOT NULL DEFAULT '{}',
  lora                       jsonb,
  voice_ids                  jsonb NOT NULL DEFAULT '{}'::jsonb,   -- { "en": "<voice uuid>" }
  do_not_change              text[] NOT NULL DEFAULT '{}',
  created_at                 timestamptz NOT NULL DEFAULT now(),
  updated_at                 timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, slug)
);
CREATE TRIGGER characters_touch BEFORE UPDATE ON characters FOR EACH ROW EXECUTE FUNCTION noor_touch_updated_at();

CREATE TABLE locations (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id         uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name                 text NOT NULL,
  description          text NOT NULL DEFAULT '',
  reference_asset_ids  uuid[] NOT NULL DEFAULT '{}',
  created_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX locations_ws_idx ON locations (workspace_id);

CREATE TABLE props (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id         uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name                 text NOT NULL,
  description          text NOT NULL DEFAULT '',
  reference_asset_ids  uuid[] NOT NULL DEFAULT '{}',
  created_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX props_ws_idx ON props (workspace_id);

-- Platform agents have workspace_id NULL; a workspace can add its own.
CREATE TABLE agent_definitions (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id        uuid REFERENCES workspaces(id) ON DELETE CASCADE,
  slug                text NOT NULL,
  name                text NOT NULL,
  abbrev              text NOT NULL DEFAULT '',
  color               text NOT NULL DEFAULT '#7d8fe0',
  thread_type         text,
  description         text NOT NULL DEFAULT '',     -- used by the coordinator for routing
  system_prompt       text NOT NULL DEFAULT '',
  model               text NOT NULL,
  tools               text[] NOT NULL DEFAULT '{}',
  skills              text[] NOT NULL DEFAULT '{}',
  memory_access       text NOT NULL DEFAULT 'read' CHECK (memory_access IN ('none','read','read_write')),
  default_budget_usd  numeric(10,2) NOT NULL DEFAULT 5,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (workspace_id, slug)
);
CREATE TRIGGER agent_definitions_touch BEFORE UPDATE ON agent_definitions FOR EACH ROW EXECUTE FUNCTION noor_touch_updated_at();

-- ---------------------------------------------------------------- projects

CREATE TABLE projects (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id        uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  key                 text NOT NULL CHECK (key ~ '^[A-Z][A-Z0-9]{1,5}$'),
  name                text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  name_native         text NOT NULL DEFAULT '',
  description         text NOT NULL DEFAULT '',
  source_note         text NOT NULL DEFAULT '',
  color               text NOT NULL DEFAULT '#e5a03c',
  mode                text NOT NULL DEFAULT 'stills_audio' CHECK (mode IN ('stills_audio','animation','hybrid')),
  status              text NOT NULL DEFAULT 'planning'
                      CHECK (status IN ('planning','scripting','storyboarding','production','assembly','delivered')),
  target_duration_s   int CHECK (target_duration_s IS NULL OR target_duration_s > 0),
  aspect_ratio        text NOT NULL DEFAULT '16:9' CHECK (aspect_ratio IN ('16:9','9:16','1:1','4:5','21:9')),
  source_language     text NOT NULL DEFAULT 'en',
  dub_languages       text[] NOT NULL DEFAULT '{}',
  subtitle_languages  text[] NOT NULL DEFAULT '{}',
  style_id            uuid REFERENCES styles(id) ON DELETE SET NULL,
  rule_preset_id      uuid NOT NULL REFERENCES rule_presets(id),
  rule_overrides      jsonb NOT NULL DEFAULT '{}'::jsonb,
  budget_usd          numeric(12,2) NOT NULL DEFAULT 0 CHECK (budget_usd >= 0),
  instructions        text NOT NULL DEFAULT '' CHECK (length(instructions) <= 16000),
  lead_user_id        uuid REFERENCES users(id) ON DELETE SET NULL,
  target_date         date,
  next_thread_number  int NOT NULL DEFAULT 1,
  created_by          uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  archived_at         timestamptz,
  UNIQUE (workspace_id, key),
  CHECK (rule_overrides = '{}'::jsonb OR rule_overrides->>'music' IS NULL
         OR rule_overrides->>'music' IN ('none','imported','generated'))
);
CREATE INDEX projects_ws_idx ON projects (workspace_id) WHERE archived_at IS NULL;
CREATE TRIGGER projects_touch BEFORE UPDATE ON projects FOR EACH ROW EXECUTE FUNCTION noor_touch_updated_at();

-- A preset must belong to the project's workspace.
CREATE OR REPLACE FUNCTION noor_project_preset_same_ws() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM rule_presets WHERE id = NEW.rule_preset_id AND workspace_id = NEW.workspace_id) THEN
    RAISE EXCEPTION 'rule preset % is not in workspace %', NEW.rule_preset_id, NEW.workspace_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER projects_preset_ws BEFORE INSERT OR UPDATE OF rule_preset_id, workspace_id ON projects
  FOR EACH ROW EXECUTE FUNCTION noor_project_preset_same_ws();

-- Effective rules: preset rules with the project's overrides on top (shallow merge).
CREATE VIEW project_effective_rules AS
SELECT p.id AS project_id, rp.id AS preset_id, rp.name AS preset_name,
       rp.rules || p.rule_overrides AS rules
FROM projects p JOIN rule_presets rp ON rp.id = p.rule_preset_id;

CREATE TABLE project_cast (
  project_id    uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  character_id  uuid NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  overrides     jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (project_id, character_id)
);
CREATE INDEX project_cast_character_idx ON project_cast (character_id);

-- Memory files. project_id NULL = workspace memory (house style, workspace rules).
-- Workers read; only the coordinator writes bible files, and only after a person approves.
CREATE TABLE memory_files (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id         uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  project_id           uuid REFERENCES projects(id) ON DELETE CASCADE,
  path                 text NOT NULL CHECK (path ~ '^[a-z0-9][a-z0-9_./-]*\.md$' OR path = 'MEMORY.md'),
  content              text NOT NULL DEFAULT '' CHECK (length(content) <= 64000),
  version              int NOT NULL DEFAULT 1,
  updated_by_kind      text NOT NULL CHECK (updated_by_kind IN ('user','coordinator')),
  updated_by_user_id   uuid REFERENCES users(id) ON DELETE SET NULL,
  approved_by_user_id  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (workspace_id, project_id, path),
  CHECK (updated_by_kind <> 'coordinator' OR approved_by_user_id IS NOT NULL),
  CHECK (updated_by_kind <> 'user' OR updated_by_user_id IS NOT NULL)
);
CREATE INDEX memory_files_project_idx ON memory_files (project_id);

CREATE TABLE memory_revisions (
  id                   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  file_id              uuid NOT NULL REFERENCES memory_files(id) ON DELETE CASCADE,
  version              int NOT NULL,
  content              text NOT NULL,
  updated_by_kind      text NOT NULL,
  updated_by_user_id   uuid,
  approved_by_user_id  uuid,
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (file_id, version)
);

CREATE OR REPLACE FUNCTION noor_memory_revision() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.content IS NOT DISTINCT FROM OLD.content THEN
      RETURN NEW;
    END IF;
    NEW.version := OLD.version + 1;
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER memory_files_version BEFORE UPDATE ON memory_files FOR EACH ROW EXECUTE FUNCTION noor_memory_revision();

CREATE OR REPLACE FUNCTION noor_memory_revision_log() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO memory_revisions (file_id, version, content, updated_by_kind, updated_by_user_id, approved_by_user_id)
  VALUES (NEW.id, NEW.version, NEW.content, NEW.updated_by_kind, NEW.updated_by_user_id, NEW.approved_by_user_id)
  ON CONFLICT (file_id, version) DO NOTHING;
  RETURN NULL;
END $$;
CREATE TRIGGER memory_files_log AFTER INSERT OR UPDATE ON memory_files FOR EACH ROW EXECUTE FUNCTION noor_memory_revision_log();

-- ---------------------------------------------------------------- script

CREATE TABLE scripts (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id         uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version            int NOT NULL CHECK (version > 0),
  title              text NOT NULL DEFAULT '',
  status             text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','in_review','locked','superseded')),
  language           text NOT NULL DEFAULT 'en',
  logline            text NOT NULL DEFAULT '',
  synopsis           text NOT NULL DEFAULT '',
  sources            jsonb NOT NULL DEFAULT '[]'::jsonb,
  source_ref         text NOT NULL DEFAULT '',        -- e.g. "18:9–26" or "Original"
  locked_at          timestamptz,
  locked_by_user_id  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, version),
  CHECK (status <> 'locked' OR locked_by_user_id IS NOT NULL)   -- only a person locks a script
);
CREATE TRIGGER scripts_touch BEFORE UPDATE ON scripts FOR EACH ROW EXECUTE FUNCTION noor_touch_updated_at();

-- The working script of a project: its highest version that is not superseded.
CREATE VIEW current_scripts AS
SELECT DISTINCT ON (project_id) *
FROM scripts
WHERE status <> 'superseded'
ORDER BY project_id, version DESC;

CREATE TABLE scenes (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  script_id          uuid NOT NULL REFERENCES scripts(id) ON DELETE CASCADE,
  number             int NOT NULL CHECK (number > 0),
  title              text NOT NULL DEFAULT '',
  slug               text NOT NULL DEFAULT '',          -- e.g. "EXT. THE CITY — DUSK"
  summary            text NOT NULL DEFAULT '',
  location_id        uuid REFERENCES locations(id) ON DELETE SET NULL,
  time_of_day        text NOT NULL DEFAULT '',
  character_ids      uuid[] NOT NULL DEFAULT '{}',
  target_duration_s  int,
  UNIQUE (script_id, number)
);

CREATE TABLE lines (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scene_id              uuid NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  ord                   int NOT NULL,
  kind                  text NOT NULL
                        CHECK (kind IN ('narration','dialogue','recitation','sfx_cue','music_cue','on_screen_text')),
  speaker_character_id  uuid REFERENCES characters(id) ON DELETE SET NULL,
  speaker_label         text NOT NULL DEFAULT '',
  text                  text NOT NULL DEFAULT '',
  direction             text NOT NULL DEFAULT '',
  source_ref            text NOT NULL DEFAULT '',        -- verse or source reference, e.g. "18:25"
  translations          jsonb NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (scene_id, ord),
  CHECK (kind <> 'recitation' OR source_ref <> '')       -- a recitation line names what is recited
);
CREATE INDEX lines_recitation_idx ON lines (scene_id) WHERE kind = 'recitation';

-- ---------------------------------------------------------------- media

CREATE TABLE assets (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  project_id       uuid REFERENCES projects(id) ON DELETE CASCADE,
  kind             text NOT NULL CHECK (kind IN ('image','video','audio_voice','audio_sfx','audio_music',
                                                 'audio_recitation','subtitle','render')),
  role             text NOT NULL DEFAULT '',          -- character_sheet, keyframe, clip, narration, ...
  r2_key           text,
  mime_type        text,
  bytes            bigint,
  duration_ms      int,
  width            int,
  height           int,
  language         text,
  status           text NOT NULL DEFAULT 'candidate' CHECK (status IN ('candidate','selected','rejected')),
  parent_asset_id  uuid REFERENCES assets(id) ON DELETE SET NULL,
  line_id          uuid REFERENCES lines(id) ON DELETE SET NULL,
  shot_id          uuid,                                -- FK added after shots
  character_id     uuid REFERENCES characters(id) ON DELETE SET NULL,
  provenance       jsonb NOT NULL DEFAULT '{}'::jsonb,  -- provider, model_id, prompt, refs, seed, cost_usd, job_id, thread_id
  license          text NOT NULL CHECK (license IN ('generated','user_recording','licensed_import')),
  license_credit   text,
  created_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  -- Fixed platform rule: recitation audio is never generated.
  CONSTRAINT recitation_never_generated
    CHECK (kind <> 'audio_recitation' OR license IN ('user_recording','licensed_import')),
  CONSTRAINT recitation_needs_line CHECK (kind <> 'audio_recitation' OR line_id IS NOT NULL),
  CONSTRAINT import_needs_credit CHECK (license <> 'licensed_import' OR coalesce(btrim(license_credit), '') <> '')
);
CREATE INDEX assets_project_idx ON assets (project_id, kind, created_at DESC);
CREATE INDEX assets_line_idx ON assets (line_id) WHERE line_id IS NOT NULL;
CREATE UNIQUE INDEX assets_one_selected_recitation ON assets (line_id)
  WHERE kind = 'audio_recitation' AND status = 'selected';

-- Audio attached to a recitation line must be a recitation recording, and a recitation
-- recording may only attach to a recitation line.
CREATE OR REPLACE FUNCTION noor_assets_recitation_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  line_kind text;
BEGIN
  IF NEW.line_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT kind INTO line_kind FROM lines WHERE id = NEW.line_id;
  IF line_kind = 'recitation' AND NEW.kind <> 'audio_recitation' AND NEW.kind LIKE 'audio_%' THEN
    RAISE EXCEPTION 'recitation_never_generated: line % is a recitation line; only a recording a person made or imported can be attached', NEW.line_id
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.kind = 'audio_recitation' AND line_kind IS DISTINCT FROM 'recitation' THEN
    RAISE EXCEPTION 'a recitation recording can only attach to a recitation line'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER assets_recitation_guard BEFORE INSERT OR UPDATE OF kind, line_id, license ON assets
  FOR EACH ROW EXECUTE FUNCTION noor_assets_recitation_guard();

CREATE TABLE shots (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id           uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  scene_id             uuid NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  number               text NOT NULL CHECK (number ~ '^[0-9]+\.[0-9]+$'),
  line_ids             uuid[] NOT NULL DEFAULT '{}',
  description          text NOT NULL DEFAULT '',
  prompt               text NOT NULL DEFAULT '',
  camera               jsonb NOT NULL DEFAULT '{}'::jsonb,   -- { size, angle, move }
  character_ids        uuid[] NOT NULL DEFAULT '{}',
  location_id          uuid REFERENCES locations(id) ON DELETE SET NULL,
  props                text[] NOT NULL DEFAULT '{}',
  continuity           jsonb NOT NULL DEFAULT '{}'::jsonb,
  duration_ms          int CHECK (duration_ms IS NULL OR duration_ms > 0),
  motion               jsonb NOT NULL DEFAULT '{}'::jsonb,   -- { type: ken_burns|parallax|loop|i2v, params }
  keyframe_asset_id    uuid REFERENCES assets(id) ON DELETE SET NULL,
  clip_asset_id        uuid REFERENCES assets(id) ON DELETE SET NULL,
  depends_on_shot_ids  uuid[] NOT NULL DEFAULT '{}',
  status               text NOT NULL DEFAULT 'planned'
                       CHECK (status IN ('planned','keyframe','approved','animating','done')),
  review_score         numeric(4,2),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, number)
);
CREATE INDEX shots_scene_idx ON shots (scene_id);
CREATE TRIGGER shots_touch BEFORE UPDATE ON shots FOR EACH ROW EXECUTE FUNCTION noor_touch_updated_at();
ALTER TABLE assets ADD CONSTRAINT assets_shot_fk FOREIGN KEY (shot_id) REFERENCES shots(id) ON DELETE SET NULL;

-- ---------------------------------------------------------------- threads

CREATE TABLE threads (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  number       int NOT NULL,
  type         text NOT NULL CHECK (type IN ('research','script','cast_style','voice','storyboard','continuity',
                                             'motion','animation','sound','music','localization','edit',
                                             'revision','general')),
  title        text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  brief        text NOT NULL DEFAULT '',
  status       text NOT NULL DEFAULT 'queued'
               CHECK (status IN ('queued','working','waiting_on_you','ready_for_review','idle','resolved','failed')),
  agent_id     uuid REFERENCES agent_definitions(id) ON DELETE SET NULL,
  model        text,
  inputs       jsonb NOT NULL DEFAULT '[]'::jsonb,
  outputs      jsonb NOT NULL DEFAULT '[]'::jsonb,
  checklist    jsonb NOT NULL DEFAULT '[]'::jsonb,    -- [{ text, state: done|doing|todo }]
  progress     smallint NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  budget_usd   numeric(10,2) NOT NULL DEFAULT 5 CHECK (budget_usd >= 0),
  priority     smallint NOT NULL DEFAULT 0 CHECK (priority BETWEEN 0 AND 4),
  labels       text[] NOT NULL DEFAULT '{}',
  wait_reason  text NOT NULL DEFAULT '',
  started_by_kind     text NOT NULL DEFAULT 'coordinator' CHECK (started_by_kind IN ('user','coordinator')),
  started_by_user_id  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  resolved_at  timestamptz,
  UNIQUE (project_id, number)
);
CREATE INDEX threads_project_status_idx ON threads (project_id, status, updated_at DESC);
CREATE TRIGGER threads_touch BEFORE UPDATE ON threads FOR EACH ROW EXECUTE FUNCTION noor_touch_updated_at();

-- Thread numbers are per project (CAVE-14) and never reused.
CREATE OR REPLACE FUNCTION noor_thread_number() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.number IS NULL OR NEW.number = 0 THEN
    UPDATE projects SET next_thread_number = next_thread_number + 1
    WHERE id = NEW.project_id
    RETURNING next_thread_number - 1 INTO NEW.number;
  ELSE
    UPDATE projects SET next_thread_number = greatest(next_thread_number, NEW.number + 1)
    WHERE id = NEW.project_id;
  END IF;
  IF NEW.status = 'resolved' AND NEW.resolved_at IS NULL THEN
    NEW.resolved_at := now();
  END IF;
  RETURN NEW;
END $$;
ALTER TABLE threads ALTER COLUMN number SET DEFAULT 0;
CREATE TRIGGER threads_number BEFORE INSERT ON threads FOR EACH ROW EXECUTE FUNCTION noor_thread_number();

CREATE OR REPLACE FUNCTION noor_thread_resolved_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'resolved' AND OLD.status <> 'resolved' THEN
    NEW.resolved_at := now();
  ELSIF NEW.status <> 'resolved' THEN
    NEW.resolved_at := NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER threads_resolved_at BEFORE UPDATE OF status ON threads FOR EACH ROW EXECUTE FUNCTION noor_thread_resolved_at();

CREATE TABLE thread_dependencies (
  thread_id             uuid NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  depends_on_thread_id  uuid NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  PRIMARY KEY (thread_id, depends_on_thread_id),
  CHECK (thread_id <> depends_on_thread_id)
);
CREATE INDEX thread_dependencies_rev_idx ON thread_dependencies (depends_on_thread_id);

CREATE TABLE thread_events (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  thread_id        uuid NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  kind             text NOT NULL CHECK (kind IN ('message','checklist','tool_call','job_update','decision',
                                                 'handoff','system','output','flag')),
  author_kind      text NOT NULL CHECK (author_kind IN ('user','agent','system')),
  author_user_id   uuid REFERENCES users(id) ON DELETE SET NULL,
  author_agent_id  uuid REFERENCES agent_definitions(id) ON DELETE SET NULL,
  body             text NOT NULL DEFAULT '',
  data             jsonb NOT NULL DEFAULT '{}'::jsonb,
  refs             jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (author_kind <> 'user' OR author_user_id IS NOT NULL)
);
CREATE INDEX thread_events_thread_idx ON thread_events (thread_id, id);

-- Approval cards. Only a person answers; an agent relaying "approved" never counts.
CREATE TABLE decisions (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id            uuid NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  gate                 text CHECK (gate IN ('sources','script_lock','cast_style','board','final')),
  question             text NOT NULL,
  options              jsonb NOT NULL CHECK (jsonb_typeof(options) = 'array' AND jsonb_array_length(options) BETWEEN 2 AND 4),
  recommended          smallint,
  status               text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','answered','withdrawn')),
  answered_option      smallint,
  answered_by_user_id  uuid REFERENCES users(id) ON DELETE SET NULL,
  answered_at          timestamptz,
  note                 text NOT NULL DEFAULT '',
  created_at           timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'answered' OR (answered_by_user_id IS NOT NULL AND answered_option IS NOT NULL AND answered_at IS NOT NULL)),
  CHECK (recommended IS NULL OR recommended < jsonb_array_length(options)),
  CHECK (answered_option IS NULL OR answered_option < jsonb_array_length(options))
);
CREATE INDEX decisions_thread_idx ON decisions (thread_id);
CREATE INDEX decisions_pending_idx ON decisions (created_at DESC) WHERE status = 'pending';

-- The project chat with the coordinator.
CREATE TABLE coordinator_messages (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id      uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  author_kind     text NOT NULL CHECK (author_kind IN ('user','coordinator','system')),
  author_user_id  uuid REFERENCES users(id) ON DELETE SET NULL,
  body            text NOT NULL,
  refs            jsonb NOT NULL DEFAULT '[]'::jsonb,     -- thread ids it started or mentions
  memory_path     text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (author_kind <> 'user' OR author_user_id IS NOT NULL)
);
CREATE INDEX coordinator_messages_project_idx ON coordinator_messages (project_id, id);

-- ---------------------------------------------------------------- jobs (one provider call each)

CREATE TABLE jobs (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id      uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  project_id        uuid REFERENCES projects(id) ON DELETE CASCADE,
  thread_id         uuid REFERENCES threads(id) ON DELETE SET NULL,
  shot_id           uuid REFERENCES shots(id) ON DELETE SET NULL,
  line_id           uuid REFERENCES lines(id) ON DELETE SET NULL,
  capability        text NOT NULL CHECK (capability IN ('llm','image','video','speech','voice_design','music','sfx',
                                                        'align','transcribe','render')),
  provider          text NOT NULL,
  model_id          text NOT NULL,
  request           jsonb NOT NULL DEFAULT '{}'::jsonb,
  external_id       text,
  status            text NOT NULL DEFAULT 'submitted'
                    CHECK (status IN ('submitted','running','succeeded','failed','cancelled','refused')),
  idempotency_key   text UNIQUE,
  est_cost_usd      numeric(10,4) NOT NULL DEFAULT 0,
  cost_usd          numeric(10,4) NOT NULL DEFAULT 0,
  attempts          int NOT NULL DEFAULT 0,
  error             text,
  output_asset_ids  uuid[] NOT NULL DEFAULT '{}',
  created_by        uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  -- A speech job always names the narration or dialogue line it voices, so free text can't slip through.
  CONSTRAINT speech_needs_line CHECK (capability <> 'speech' OR line_id IS NOT NULL OR status = 'refused')
);
CREATE INDEX jobs_project_idx ON jobs (project_id, created_at DESC);
CREATE INDEX jobs_thread_idx ON jobs (thread_id);
CREATE TRIGGER jobs_touch BEFORE UPDATE ON jobs FOR EACH ROW EXECUTE FUNCTION noor_touch_updated_at();

-- The job layer refuses generation for recitation lines and music the project hasn't turned on.
-- A refused attempt may be stored (status 'refused') as an audit record; it never runs.
CREATE OR REPLACE FUNCTION noor_jobs_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  line_kind text;
  music text;
BEGIN
  IF NEW.status = 'refused' THEN
    RETURN NEW;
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
CREATE TRIGGER jobs_guard BEFORE INSERT OR UPDATE OF capability, line_id, status ON jobs
  FOR EACH ROW EXECUTE FUNCTION noor_jobs_guard();

-- ---------------------------------------------------------------- timeline and render

CREATE TABLE timelines (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  language    text NOT NULL,
  fps         smallint NOT NULL DEFAULT 24 CHECK (fps IN (24,25,30,60)),
  tracks      jsonb NOT NULL DEFAULT '[]'::jsonb,   -- [{ kind, clips: [{ asset_id, start_ms, in_ms, out_ms, gain_db }] }]
  version     int NOT NULL DEFAULT 1,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, language)
);

-- Recitation lines in a project's working script that have no selected recording.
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
    )
  ORDER BY sc.number, l.ord
$$;

CREATE TABLE renders (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id       uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  timeline_id      uuid REFERENCES timelines(id) ON DELETE SET NULL,
  language         text NOT NULL,
  status           text NOT NULL DEFAULT 'queued' CHECK (status IN ('blocked','queued','rendering','succeeded','failed')),
  blocked_reason   jsonb,
  output_asset_id  uuid REFERENCES assets(id) ON DELETE SET NULL,
  loudness_lufs    numeric(5,2),
  job_id           uuid REFERENCES jobs(id) ON DELETE SET NULL,
  requested_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX renders_project_idx ON renders (project_id, created_at DESC);
CREATE TRIGGER renders_touch BEFORE UPDATE ON renders FOR EACH ROW EXECUTE FUNCTION noor_touch_updated_at();

-- A missing recitation recording blocks the render.
CREATE OR REPLACE FUNCTION noor_renders_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  missing int;
BEGIN
  IF NEW.status IN ('queued','rendering','succeeded') THEN
    SELECT count(*) INTO missing FROM missing_recitations(NEW.project_id);
    IF missing > 0 THEN
      RAISE EXCEPTION 'render_blocked: % recitation line(s) have no recording', missing
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER renders_guard BEFORE INSERT OR UPDATE OF status ON renders
  FOR EACH ROW EXECUTE FUNCTION noor_renders_guard();

-- ---------------------------------------------------------------- reporting views

CREATE VIEW project_spend AS
SELECT p.id AS project_id, coalesce(sum(j.cost_usd), 0)::numeric(12,2) AS spent_usd
FROM projects p LEFT JOIN jobs j ON j.project_id = p.id AND j.status = 'succeeded'
GROUP BY p.id;

CREATE VIEW thread_spend AS
SELECT t.id AS thread_id, coalesce(sum(j.cost_usd), 0)::numeric(12,4) AS cost_usd
FROM threads t LEFT JOIN jobs j ON j.thread_id = t.id AND j.status = 'succeeded'
GROUP BY t.id;
