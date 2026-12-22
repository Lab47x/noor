-- Rehearsals have their own media keys and never participate in production asset selection.
CREATE TABLE shot_guide_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shot_id uuid NOT NULL REFERENCES shots(id) ON DELETE CASCADE,
  version int NOT NULL CHECK (version > 0),
  parent_id uuid REFERENCES shot_guide_revisions(id),
  source jsonb NOT NULL,
  source_hash text NOT NULL,
  settings jsonb NOT NULL,
  scene jsonb NOT NULL,
  media_hash text NOT NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shot_id, version)
);

-- A newer draft never replaces the original sign-off. Only the current version can be approved.
CREATE TABLE shot_guide_approvals (
  revision_id uuid PRIMARY KEY REFERENCES shot_guide_revisions(id) ON DELETE CASCADE,
  approved_by uuid REFERENCES users(id) ON DELETE SET NULL,
  approved_at timestamptz NOT NULL DEFAULT now()
);
