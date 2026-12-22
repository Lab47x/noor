-- Pin the plan at enqueue time. Older renders have no input snapshot.
ALTER TABLE renders ADD COLUMN input_plan jsonb;
ALTER TABLE renders ADD COLUMN timing_revision_id uuid REFERENCES film_timing_revisions(id) ON DELETE SET NULL;
