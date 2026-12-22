-- Each save, including a return to automatic timing, appends a revision.
-- A script import never applies an older cut to unrelated shot IDs.
CREATE TABLE film_timing_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  script_id uuid NOT NULL REFERENCES scripts(id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version > 0),
  parent_id uuid REFERENCES film_timing_revisions(id),
  fps integer CHECK (fps IN (24, 25, 30, 60)),
  shots jsonb NOT NULL CHECK (jsonb_typeof(shots) = 'array'),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (script_id, version),
  CHECK ((fps IS NULL) = (jsonb_array_length(shots) = 0))
);
