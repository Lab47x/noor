/** Curated connectors only. These links and descriptions are local, never supplied by the MCP server. */
export const HIGGSFIELD = {
  endpoint: 'https://mcp.higgsfield.ai/mcp',
  overview: 'https://higgsfield.ai/creator-hub/help-center/integrations/what-is-higgsfield-mcp',
  guide: 'https://higgsfield.ai/creator-hub/help-center/integrations/how-do-i-connect-higgsfield-to-ai-agent',
} as const;

// Provider documentation is not evidence of account access. Nothing listed here authorises a tool.
export const HIGGSFIELD_CAPABILITIES = [
  { label: 'OAuth sign-in and account credits', source: 'overview' },
  { label: 'Balance and generation history', source: 'guide' },
  { label: 'Media uploads, generation and upscaling', source: 'guide' },
  { label: 'Desktop registration, callback and account identity', source: null },
  { label: 'HappyWan availability and input limits', source: null },
  { label: 'Motion guide with stills and first and last frame control', source: null },
  { label: 'Price quotes, maximum charges and receipts', source: null },
  { label: 'Job tracking, cancellation, retention and duplicate protection', source: null },
] as const;

export type DiscoveryOutcome = 'discovered' | 'sign_in_required' | 'forbidden' | 'incompatible' | 'unavailable';

export interface HiggsfieldStatus {
  available: boolean;
  canManage: boolean;
  discoveryAllowed: boolean;
  lastCheck: {
    checkedAt: string;
    outcome: DiscoveryOutcome;
    protocol: string | null;
    toolCount: number | null;
    schemaChanged: boolean;
  } | null;
}
