-- A pass sees one version of a creator's instructions. Event IDs identify the
-- exact inputs. Job IDs point to the actual requests, results and costs.
CREATE TABLE thread_passes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id uuid NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  revision integer NOT NULL CHECK (revision >= 1),
  effective_brief text NOT NULL,
  event_ids bigint[] NOT NULL,
  job_ids uuid[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'working' CHECK (status IN ('working', 'ready_for_review', 'waiting_on_you', 'failed', 'idle', 'superseded')),
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  CHECK (revision = cardinality(event_ids) + 1),
  CHECK ((finished_at IS NULL) = (status = 'working'))
);
CREATE INDEX thread_passes_history ON thread_passes(thread_id, started_at DESC);

-- A late render must complete the pass that asked for it.
ALTER TABLE renders ADD COLUMN pass_id uuid REFERENCES thread_passes(id) ON DELETE SET NULL;
