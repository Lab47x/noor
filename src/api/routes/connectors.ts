import { Hono } from 'hono';
import { z } from 'zod';
import type { DiscoveryOutcome, HiggsfieldStatus } from '../../shared/connectors';
import { roleRank } from '../../shared/domain';
import { fail, json, workspaceAccess, type AppEnv } from '../context';

export const connectors = new Hono<AppEnv>();
const path = '/workspaces/:ws/connectors/higgsfield';

// Settings is polled. Reading this route must never create a session or contact Higgsfield.
connectors.get(path, async c => {
  const ws = await workspaceAccess(c, c.req.param('ws'));
  const [row] = await c.get('sql')<{
    checked_at: Date | null; outcome: DiscoveryOutcome | null; tool_count: number | null;
    protocol: string | null; schema_changed: boolean;
  }[]>`SELECT checked_at, outcome, protocol, tool_count, schema_changed FROM connector_discovery
        WHERE workspace_id = ${ws.id} AND connector = 'higgsfield'`;
  const status: HiggsfieldStatus = {
    available: !!c.env.CONNECTORS,
    canManage: roleRank(ws.role) >= roleRank('admin'),
    discoveryAllowed: !!row,
    lastCheck: row?.checked_at && row.outcome ? {
      checkedAt: row.checked_at.toISOString(), outcome: row.outcome, protocol: row.protocol,
      toolCount: row.tool_count, schemaChanged: row.schema_changed,
    } : null,
  };
  return c.json(status);
});

connectors.put(path, async c => {
  const ws = await workspaceAccess(c, c.req.param('ws'), 'admin');
  await json(c, z.object({ operation: z.literal('discovery') }).strict());
  if (!c.env.CONNECTORS) fail(501, 'Connector checks need the Noor desktop app.');
  await c.get('sql')`INSERT INTO connector_discovery (workspace_id, connector, granted_by)
    VALUES (${ws.id}, 'higgsfield', ${c.get('user').id}) ON CONFLICT DO NOTHING`;
  return c.json({ ok: true });
});

connectors.delete(path, async c => {
  const ws = await workspaceAccess(c, c.req.param('ws'), 'admin');
  await c.get('sql')`DELETE FROM connector_discovery WHERE workspace_id = ${ws.id} AND connector = 'higgsfield'`;
  return c.json({ ok: true });
});

connectors.post(`${path}/test`, async c => {
  const ws = await workspaceAccess(c, c.req.param('ws'), 'admin');
  await json(c, z.object({}).strict());
  const service = c.env.CONNECTORS ?? fail(501, 'Connector checks need the Noor desktop app.');
  const sql = c.get('sql');
  // Do not keep a transaction open over the network. A newer check or revocation supersedes this one.
  const [check] = await sql<{ check_id: string }[]>`UPDATE connector_discovery SET check_id = gen_random_uuid()
    WHERE workspace_id = ${ws.id} AND connector = 'higgsfield' RETURNING check_id`;
  if (!check) fail(403, 'Allow read-only discovery for this workspace first.', 'discovery_disabled');
  // Even an unexpected transport exception must not reach the generic API error logger.
  const result = await service.discoverHiggsfield().catch(() => ({ outcome: 'unavailable' } as const));
  const info = result.outcome === 'discovered' ? result : null;
  const updated = await sql`UPDATE connector_discovery SET
    checked_at = now(), outcome = ${result.outcome}, protocol = ${info?.protocol ?? null},
    tool_count = ${info?.toolCount ?? null},
    schema_changed = coalesce(fingerprint <> ${info?.fingerprint ?? null}, false),
    fingerprint = coalesce(${info?.fingerprint ?? null}, fingerprint)
    WHERE workspace_id = ${ws.id} AND connector = 'higgsfield' AND check_id = ${check.check_id}`;
  if (!updated.count) fail(409, 'The workspace access or check changed. This result was discarded.', 'check_superseded');
  return c.json({ outcome: result.outcome });
});
