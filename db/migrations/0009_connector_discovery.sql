-- Presence grants only manual, anonymous MCP tool discovery. There is no account or spending grant.
-- A new check replaces check_id. Revoking the grant deletes it, so late results cannot restore access.
CREATE TABLE connector_discovery (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  connector text NOT NULL CHECK (connector = 'higgsfield'),
  granted_by uuid REFERENCES users(id) ON DELETE SET NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  check_id uuid,
  checked_at timestamptz,
  outcome text CHECK (outcome IN ('discovered','sign_in_required','forbidden','incompatible','unavailable')),
  protocol text,
  tool_count int CHECK (tool_count >= 0),
  -- Retain the last successful digest across failed checks. Never store tool text, session IDs or responses.
  fingerprint text CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  schema_changed boolean NOT NULL DEFAULT false,
  PRIMARY KEY (workspace_id, connector),
  CHECK ((checked_at IS NULL) = (outcome IS NULL)),
  CHECK (CASE WHEN outcome = 'discovered'
    THEN protocol IS NOT NULL AND tool_count IS NOT NULL AND fingerprint IS NOT NULL
    ELSE protocol IS NULL AND tool_count IS NULL AND NOT schema_changed END)
);
