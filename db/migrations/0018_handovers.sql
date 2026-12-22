-- A handover signs a frozen version of a whole film. Reopening keeps the
-- original signature, evidence and creator note available in the history.
CREATE TABLE film_handovers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  stage text NOT NULL CHECK (stage IN ('storyboard','prototype')),
  version integer NOT NULL CHECK (version > 0),
  parent_id uuid,
  input_key text NOT NULL CHECK (length(input_key) = 64),
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object' AND snapshot->>'stage' = stage),
  warnings jsonb NOT NULL CHECK (jsonb_typeof(warnings) = 'array'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','changes_requested','withdrawn')),
  requested_at timestamptz NOT NULL DEFAULT now(),
  requested_by uuid REFERENCES users(id) ON DELETE SET NULL,
  answered_at timestamptz,
  answered_by uuid REFERENCES users(id) ON DELETE SET NULL,
  note text NOT NULL DEFAULT '',
  acknowledged_warnings boolean NOT NULL DEFAULT false,
  reopened_at timestamptz,
  reopened_by uuid REFERENCES users(id) ON DELETE SET NULL,
  reopen_note text NOT NULL DEFAULT '',
  UNIQUE (project_id, stage, version),
  UNIQUE (project_id, id),
  FOREIGN KEY (project_id, parent_id) REFERENCES film_handovers(project_id, id),
  CHECK ((stage = 'storyboard') = (parent_id IS NULL)),
  CHECK ((status = 'pending') = (answered_at IS NULL)),
  CHECK (status <> 'approved' OR warnings = '[]'::jsonb OR acknowledged_warnings),
  CHECK (status <> 'changes_requested' OR btrim(note) <> ''),
  CHECK (reopened_at IS NULL OR (status = 'approved' AND btrim(reopen_note) <> ''))
);
CREATE UNIQUE INDEX film_handover_pending ON film_handovers(project_id, stage) WHERE status = 'pending';

ALTER TABLE coordinator_messages ADD COLUMN handover_id uuid;
ALTER TABLE coordinator_messages ADD FOREIGN KEY (project_id, handover_id)
  REFERENCES film_handovers(project_id, id) ON DELETE SET NULL (handover_id);
