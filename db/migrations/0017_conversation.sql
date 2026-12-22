-- A direction is attached to the original creator message so decisions survive a model change.
ALTER TABLE coordinator_messages
  ADD COLUMN pinned_at timestamptz,
  ADD COLUMN pinned_by uuid REFERENCES users(id) ON DELETE SET NULL,
  ADD CONSTRAINT direction_source CHECK (pinned_at IS NULL OR author_kind = 'user');
CREATE INDEX pinned_project_messages ON coordinator_messages(project_id, pinned_at) WHERE pinned_at IS NOT NULL;
