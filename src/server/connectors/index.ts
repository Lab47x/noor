import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { ListToolsResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { version } from '../../../package.json';
import type { ConnectorService, DiscoveryResult } from '../../api/connectors';
import { HIGGSFIELD } from '../../shared/connectors';

const MAX_PAGES = 12, MAX_TOOLS = 512, MAX_BYTES = 2 * 1024 * 1024;
const METHODS = new Set(['initialize', 'notifications/initialized', 'tools/list']);

/** Compare schema content independent of tool order, page breaks, descriptions and JSON key order. */
function fingerprint(schemas: Map<string, unknown>): string {
  const ordered = [...schemas.keys()].sort().map(name => [name, schemas.get(name)]);
  const json = JSON.stringify(ordered, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])) : value);
  return createHash('sha256').update(json).digest('hex');
}

/** One bounded Streamable HTTP session per explicit check. No credentials or automatic retries. */
export class LocalConnectors implements ConnectorService {
  constructor(private readonly send: FetchLike = fetch) {}

  async discoverHiggsfield(): Promise<DiscoveryResult> {
    const deadline = AbortSignal.timeout(10_000);
    let remaining = MAX_BYTES;
    let failure: Exclude<DiscoveryResult['outcome'], 'discovered'> = 'incompatible';
    const discoveryOnly: FetchLike = async (url, init) => {
      if (String(url) !== HIGGSFIELD.endpoint) throw new Error('Unexpected MCP endpoint');
      // Decline the optional long-lived subscription. POST replies can still use SSE.
      if (init?.method === 'GET') return new Response(null, { status: 405 });
      if (init?.method !== 'DELETE' && !(init?.method === 'POST' && typeof init.body === 'string'
        && METHODS.has(JSON.parse(init.body)?.method))) throw new Error('Unexpected discovery method');

      const signal = init.signal ? AbortSignal.any([deadline, init.signal]) : deadline;
      const res = await this.send(HIGGSFIELD.endpoint, { ...init, signal, redirect: 'error', credentials: 'omit' })
        .catch(() => { failure = 'unavailable'; throw new Error('MCP unavailable'); });
      if (!res.ok) {
        if (res.status === 401) failure = 'sign_in_required';
        else if (res.status === 403) failure = 'forbidden';
        else if (res.status === 429 || res.status >= 500) failure = 'unavailable';
        // Discard error bodies and challenges. No auth provider, redirects or external links in this check.
        await res.body?.cancel();
        return new Response(null, { status: res.status });
      }
      if (!res.body) return res;
      const body = res.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          remaining -= chunk.byteLength;
          if (remaining < 0) throw new Error('Discovery response too large');
          controller.enqueue(chunk);
        },
      }));
      return new Response(body, { status: res.status, headers: res.headers });
    };

    const client = new Client({ name: 'noor', version }, { capabilities: {} });
    const transport = new StreamableHTTPClientTransport(new URL(HIGGSFIELD.endpoint), {
      fetch: discoveryOnly, requestInit: { redirect: 'error' },
    });
    try {
      await client.connect(transport, { signal: deadline });
      if (!client.getServerCapabilities()?.tools || !transport.protocolVersion) return { outcome: 'incompatible' };
      const schemas = new Map<string, unknown>(), cursors = new Set<string>();
      let cursor: string | undefined;
      for (let page = 0; page < MAX_PAGES; page++) {
        // Validate the MCP envelope without compiling server-supplied output schemas as validators.
        const result = await client.request({ method: 'tools/list', params: cursor ? { cursor } : {} },
          ListToolsResultSchema, { signal: deadline });
        for (const tool of result.tools) {
          if (!tool.name.trim() || tool.name.length > 128 || schemas.has(tool.name) || schemas.size >= MAX_TOOLS)
            return { outcome: 'incompatible' };
          schemas.set(tool.name, [tool.inputSchema, tool.outputSchema]);
        }
        cursor = result.nextCursor;
        if (cursor === undefined) return {
          outcome: 'discovered', protocol: transport.protocolVersion, toolCount: schemas.size, fingerprint: fingerprint(schemas),
        };
        if (!cursor || cursor.length > 4096 || cursors.has(cursor)) return { outcome: 'incompatible' };
        cursors.add(cursor);
      }
      return { outcome: 'incompatible' };
    } catch {
      // MCP error text, sessions, instructions and tool names are untrusted and stay out of logs and the API.
      return { outcome: deadline.aborted ? 'unavailable' : failure };
    } finally {
      if (transport.sessionId && !deadline.aborted) await transport.terminateSession().catch(() => {});
      await client.close();
    }
  }
}
