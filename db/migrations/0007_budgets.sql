-- Spending limits for people who bring their own accounts.
--   * A limit is a number or nothing. NULL means no limit, and 0 now means "spend nothing": only work a plan covers,
--     and work that is free, runs. Before this, 0 meant no limit, so stored zeros become NULL.
--   * A job says how it is paid for: 'plan' (covered by a Claude or ChatGPT plan), 'paid' (billed to the person's own
--     key or credits) or 'free' (a placeholder, or made on this computer). Only 'paid' counts toward a limit.
--   * jobs.spent_usd is the one definition of what a job counts for: its cost once it ended (also when it failed), and
--     its estimate while it runs, so jobs that run side by side cannot pass a limit together.

ALTER TABLE workspaces ALTER COLUMN monthly_budget_usd DROP NOT NULL;
ALTER TABLE workspaces ALTER COLUMN monthly_budget_usd DROP DEFAULT;
UPDATE workspaces SET monthly_budget_usd = NULL WHERE monthly_budget_usd = 0;

ALTER TABLE projects ALTER COLUMN budget_usd DROP NOT NULL;
ALTER TABLE projects ALTER COLUMN budget_usd DROP DEFAULT;
UPDATE projects SET budget_usd = NULL WHERE budget_usd = 0;

ALTER TABLE threads ALTER COLUMN budget_usd DROP NOT NULL;
UPDATE threads SET budget_usd = NULL WHERE budget_usd = 0;

ALTER TABLE agent_definitions ALTER COLUMN default_budget_usd DROP NOT NULL;
UPDATE agent_definitions SET default_budget_usd = NULL WHERE default_budget_usd = 0;

-- Set when a run starts and cleared when it ends, unless a budget stopped it or Noor closed: then the next run keeps
-- what the thread made since this time instead of buying it again.
ALTER TABLE threads ADD COLUMN resume_since timestamptz;

DROP VIEW project_spend;
DROP VIEW thread_spend;

-- Small text requests cost fractions of a cent.
ALTER TABLE jobs ALTER COLUMN est_cost_usd TYPE numeric(12,6);
ALTER TABLE jobs ALTER COLUMN cost_usd TYPE numeric(12,6);
ALTER TABLE jobs ADD COLUMN billing text NOT NULL DEFAULT 'paid' CHECK (billing IN ('plan', 'paid', 'free'));
ALTER TABLE jobs ADD COLUMN refusal_code text;

-- Placeholders recorded made-up costs. The sample projects keep theirs: their jobs carry a note.
UPDATE jobs SET billing = 'free', cost_usd = 0, est_cost_usd = 0 WHERE provider = 'stub' AND request->>'note' IS NULL;
UPDATE jobs SET billing = 'plan' WHERE provider = 'chatgpt' OR (provider = 'claude_code' AND cost_usd = 0);

ALTER TABLE jobs ADD COLUMN spent_usd numeric(12,6) NOT NULL GENERATED ALWAYS AS (
  CASE WHEN billing <> 'paid' OR status = 'refused' THEN 0
       WHEN status IN ('submitted', 'running') THEN est_cost_usd
       ELSE cost_usd END) STORED;
CREATE INDEX jobs_workspace_created_idx ON jobs (workspace_id, created_at);

CREATE VIEW project_spend AS
SELECT p.id AS project_id, coalesce(sum(j.spent_usd), 0)::numeric(14,6) AS spent_usd
FROM projects p LEFT JOIN jobs j ON j.project_id = p.id
GROUP BY p.id;

CREATE VIEW thread_spend AS
SELECT t.id AS thread_id, coalesce(sum(j.spent_usd), 0)::numeric(14,6) AS cost_usd
FROM threads t LEFT JOIN jobs j ON j.thread_id = t.id
GROUP BY t.id;
