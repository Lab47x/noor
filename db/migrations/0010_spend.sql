-- Separate books for connector spending. Existing USD budgets and job totals retain
-- their original meaning. All amounts are in the named account's native unit.
CREATE TABLE spend_limits (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id   uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  provider     text NOT NULL,
  account_id   text NOT NULL,
  source       text NOT NULL CHECK (source IN ('provider','simulation')),
  unit         text NOT NULL CHECK (unit IN ('credits','USD')),
  scope        text NOT NULL CHECK (scope IN ('project','stage','thread','batch')),
  scope_key    text NOT NULL,
  ceiling      numeric(18,4) NOT NULL CHECK (ceiling >= 0),
  expires_at   timestamptz,
  changed_by   uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX spend_limits_project ON spend_limits (project_id, id DESC);

-- One immutable, priced operation. A second take requires a new quote and approval.
CREATE TABLE spend_quotes (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id   uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  project_id     uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  connection_id  uuid NOT NULL,
  provider       text NOT NULL,
  account_id     text NOT NULL,
  source         text NOT NULL CHECK (source IN ('provider','simulation')),
  unit           text NOT NULL CHECK (unit IN ('credits','USD')),
  action         text NOT NULL,
  operation_key  text NOT NULL,
  request        jsonb NOT NULL,
  pricing        jsonb NOT NULL,
  maximum        numeric(18,4) NOT NULL CHECK (maximum > 0),
  expires_at     timestamptz NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (workspace_id, project_id, connection_id, action, operation_key)
);
CREATE INDEX spend_quotes_project ON spend_quotes (project_id, created_at DESC);

-- An attempt's whole history is durable. The claim commits before any remote I/O.
-- No retry can replace the first claim, release, charge or provider receipt.
CREATE TABLE spend_events (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  quote_id     uuid NOT NULL REFERENCES spend_quotes(id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN
                 ('approved','reserved','claimed','running','unknown','released','succeeded','failed','refund')),
  actor_id     uuid REFERENCES users(id),
  job_id       uuid UNIQUE REFERENCES jobs(id),
  external_id  text,
  receipt      text,
  amount       numeric(18,4) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((kind = 'approved') = (actor_id IS NOT NULL)),
  CHECK ((kind = 'running') = (external_id IS NOT NULL)),
  CHECK (job_id IS NULL OR kind = 'reserved'),
  CHECK (kind NOT IN ('released','succeeded','failed','refund') OR receipt IS NOT NULL),
  CHECK (kind IN ('reserved','succeeded','failed','refund') OR amount = 0),
  CHECK (kind <> 'refund' OR amount > 0),
  UNIQUE (quote_id, receipt)
);
CREATE UNIQUE INDEX spend_event_once ON spend_events (quote_id, kind) WHERE kind <> 'refund';
CREATE UNIQUE INDEX spend_single_outcome ON spend_events (quote_id) WHERE kind IN ('released','succeeded','failed');

-- Project deletion still removes its own records by cascade.
CREATE FUNCTION noor_spend_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'Spending history is append-only';
END $$;
CREATE TRIGGER spend_limits_immutable BEFORE UPDATE OR DELETE ON spend_limits
  FOR EACH ROW EXECUTE FUNCTION noor_spend_immutable();
CREATE TRIGGER spend_quotes_immutable BEFORE UPDATE OR DELETE ON spend_quotes
  FOR EACH ROW EXECUTE FUNCTION noor_spend_immutable();
CREATE TRIGGER spend_events_immutable BEFORE UPDATE OR DELETE ON spend_events
  FOR EACH ROW EXECUTE FUNCTION noor_spend_immutable();

-- Read the latest non-refund state and billable totals from the same journal.
-- A crash between claim and acknowledgement counts as unresolved, even on restart.
CREATE VIEW spend_attempts AS
SELECT q.*, e.state, e.job_id, e.external_id, e.approved_by,
       CASE WHEN e.state IN ('reserved','claimed','running','unknown') THEN q.maximum ELSE 0 END AS held,
       e.charged, e.refunded
FROM spend_quotes q
CROSS JOIN LATERAL (
  SELECT coalesce((array_agg(kind ORDER BY id DESC) FILTER (WHERE kind <> 'refund'))[1], 'quoted') AS state,
         (array_agg(job_id) FILTER (WHERE job_id IS NOT NULL))[1] AS job_id,
         (array_agg(actor_id) FILTER (WHERE actor_id IS NOT NULL))[1] AS approved_by,
         max(external_id) AS external_id,
         coalesce(sum(amount) FILTER (WHERE kind IN ('succeeded','failed')), 0) AS charged,
         coalesce(sum(amount) FILTER (WHERE kind = 'refund'), 0) AS refunded
  FROM spend_events WHERE quote_id = q.id
) e;

-- Limits follow the account across reconnections. Expired limits still apply,
-- with zero remaining authority. No older, higher ceiling silently takes over.
CREATE VIEW spend_balances AS
WITH active AS (
  SELECT DISTINCT ON (project_id, provider, account_id, source, unit, scope, scope_key) *
  FROM spend_limits
  ORDER BY project_id, provider, account_id, source, unit, scope, scope_key, id DESC
)
SELECT l.project_id, l.provider, l.account_id, l.source, l.unit, l.scope, l.scope_key,
       l.ceiling, l.expires_at, s.held, s.charged, s.refunded, s.failed, s.unresolved,
       (l.expires_at IS NOT NULL AND l.expires_at <= clock_timestamp()) AS expired,
       CASE WHEN l.expires_at <= clock_timestamp() THEN 0
            ELSE greatest(0, l.ceiling - s.held - s.charged + s.refunded) END AS remaining
FROM active l
CROSS JOIN LATERAL (
  SELECT coalesce(sum(held), 0) AS held, coalesce(sum(charged), 0) AS charged,
         coalesce(sum(refunded), 0) AS refunded,
         coalesce(sum(charged) FILTER (WHERE state = 'failed'), 0) AS failed,
         coalesce(sum(held) FILTER (WHERE state IN ('claimed','unknown')), 0) AS unresolved
  FROM spend_attempts a
  WHERE a.project_id = l.project_id AND a.account_id = l.account_id AND a.provider = l.provider
    AND a.source = l.source AND a.unit = l.unit
    AND CASE l.scope
      WHEN 'project' THEN true
      WHEN 'stage' THEN a.request->>'stage' = l.scope_key
      WHEN 'thread' THEN a.request->>'threadId' = l.scope_key
      WHEN 'batch' THEN a.request->>'batchId' = l.scope_key
    END
) s;
