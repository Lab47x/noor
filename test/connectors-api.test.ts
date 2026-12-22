import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DiscoveryResult } from '../src/api/connectors';
import { createHttpApp } from '../src/server/http';
import { api, makeEnv, resetDb } from './helpers';

const path = '/api/workspaces/al-noor-studio/connectors/higgsfield';
const other = '/api/workspaces/tidewater/connectors/higgsfield';
const grant = { operation: 'discovery' };
const discovered = {
  outcome: 'discovered', protocol: '2025-11-25', toolCount: 3, fingerprint: 'a'.repeat(64),
} as const;
const discoverHiggsfield = vi.fn<() => Promise<DiscoveryResult>>();
const env = makeEnv({ CONNECTORS: { discoverHiggsfield } });

beforeAll(resetDb);
beforeEach(async () => {
  discoverHiggsfield.mockReset().mockResolvedValue(discovered);
  expect((await api(env, 'DELETE', path)).status).toBe(200);
});

describe('workspace connector access', () => {
  it('keeps desktop and membership checks in front of discovery', async () => {
    const app = createHttpApp({ env, launchSecret: 'desktop-launch-secret' });
    expect((await app.request(path + '/test', { method: 'POST' })).status).toBe(403);
    expect((await api(env, 'GET', other, undefined, 'hana@example.com')).status).toBe(404);
    expect((await api(env, 'PUT', other, grant, 'maryam@example.com')).status).toBe(403);
    expect((await api(env, 'PUT', path, grant, 'maryam@example.com')).status).toBe(403);
    await api(env, 'PUT', path, grant);
    expect((await api(env, 'GET', path, undefined, 'maryam@example.com')).data.canManage).toBe(false);
    expect((await api(env, 'POST', path + '/test', {}, 'maryam@example.com')).status).toBe(403);
    expect((await api(env, 'DELETE', path, undefined, 'maryam@example.com')).status).toBe(403);
    expect(discoverHiggsfield).not.toHaveBeenCalled();
  });

  it('requires explicit consent and never probes on read, grant or media changes', async () => {
    expect((await api(env, 'GET', path)).data).toEqual({
      available: true, canManage: true, discoveryAllowed: false, lastCheck: null,
    });
    expect((await api(env, 'POST', path + '/test', {})).status).toBe(403);
    expect((await api(env, 'PUT', path, grant)).status).toBe(200);
    expect((await api(env, 'PUT', '/api/workspaces/al-noor-studio/media', { image: 'stub' })).status).toBe(200);
    expect((await api(env, 'GET', path)).data.discoveryAllowed).toBe(true);
    expect((await api(env, 'GET', other)).data.discoveryAllowed).toBe(false);
    expect((await api(env, 'POST', other + '/test', {})).status).toBe(403);
    expect(discoverHiggsfield).not.toHaveBeenCalled();
  });

  it('refuses custom endpoints and arbitrary requests even when discovery is allowed', async () => {
    expect((await api(env, 'PUT', path, { operation: 'generate' })).status).toBe(422);
    await api(env, 'PUT', path, grant);
    for (const body of [{ url: 'https://unapproved.invalid' }, { method: 'tools/call' }, { token: 'secret' }]) {
      expect((await api(env, 'POST', path + '/test', body)).status).toBe(422);
    }
    expect((await api(env, 'POST', path + '/call', {})).status).toBe(404);
    expect((await api(env, 'PUT', path.replace('higgsfield', 'custom'), grant)).status).toBe(404);
    expect(discoverHiggsfield).not.toHaveBeenCalled();
  });

  it('remembers only a bounded result per workspace and detects drift across a failed check', async () => {
    await api(env, 'PUT', path, grant);
    expect((await api(env, 'POST', path + '/test', {})).data).toEqual({ outcome: 'discovered' });
    expect((await api(env, 'GET', path)).data.lastCheck).toEqual({
      checkedAt: expect.any(String), outcome: 'discovered', protocol: discovered.protocol,
      toolCount: 3, schemaChanged: false,
    });
    expect((await api(env, 'GET', other)).data.lastCheck).toBeNull();
    discoverHiggsfield.mockResolvedValueOnce({ outcome: 'sign_in_required' });
    await api(env, 'POST', path + '/test', {});
    expect((await api(env, 'GET', path)).data.lastCheck).toMatchObject({
      outcome: 'sign_in_required', protocol: null, toolCount: null, schemaChanged: false,
    });
    discoverHiggsfield.mockResolvedValueOnce({ ...discovered, fingerprint: 'b'.repeat(64) });
    await api(env, 'POST', path + '/test', {});
    expect((await api(env, 'GET', path)).data.lastCheck.schemaChanged).toBe(true);
    expect(discoverHiggsfield).toHaveBeenCalledTimes(3);
  });

  it('discards a late result even if access is re-granted', async () => {
    await api(env, 'PUT', path, grant);
    let finish!: (result: DiscoveryResult) => void;
    discoverHiggsfield.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = api(env, 'POST', path + '/test', {});
    await vi.waitFor(() => expect(discoverHiggsfield).toHaveBeenCalledOnce());
    await api(env, 'DELETE', path);
    await api(env, 'PUT', path, grant);
    finish(discovered);
    expect((await pending).status).toBe(409);
    expect((await api(env, 'GET', path)).data.lastCheck).toBeNull();
  });

  it('keeps unexpected service errors out of settings and API logs', async () => {
    await api(env, 'PUT', path, grant);
    discoverHiggsfield.mockRejectedValueOnce(new Error('sensitive signed address'));
    const logger = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect((await api(env, 'POST', path + '/test', {})).data).toEqual({ outcome: 'unavailable' });
      expect((await api(env, 'GET', path)).data.lastCheck).toEqual({
        outcome: 'unavailable', checkedAt: expect.any(String), protocol: null, toolCount: null, schemaChanged: false,
      });
      expect(logger).not.toHaveBeenCalled();
    } finally {
      logger.mockRestore();
    }
  });

  it('keeps revocation available when the connector service is absent', async () => {
    await api(env, 'PUT', path, grant);
    const offline = makeEnv();
    expect((await api(offline, 'GET', path)).data.available).toBe(false);
    expect((await api(offline, 'POST', path + '/test', {})).status).toBe(501);
    expect((await api(offline, 'DELETE', path)).status).toBe(200);
    expect((await api(env, 'GET', path)).data.discoveryAllowed).toBe(false);
  });
});
