import type { DiscoveryOutcome } from '../shared/connectors';

export type DiscoveryResult =
  | { outcome: 'discovered'; protocol: string; toolCount: number; fingerprint: string }
  | { outcome: Exclude<DiscoveryOutcome, 'discovered'> };

/** A fresh, anonymous check. No arbitrary URL, credentials, tool name or project data can cross this boundary. */
export interface ConnectorService {
  discoverHiggsfield(): Promise<DiscoveryResult>;
}
