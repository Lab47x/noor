// Model connections ("Accounts" in Settings). The desktop backend (src/server/accounts) implements this;
// the API only routes to it, so tests can pass a fake. Keys and tokens never leave the backend: the API
// returns status lines, never a secret.
import type { Billing } from '../shared/budget';
import type { Provider } from './providers/types';

export const CONNECTION_IDS = ['claude_code', 'anthropic_key', 'chatgpt', 'openai_key'] as const;
export type ConnectionId = (typeof CONNECTION_IDS)[number];

export type ConnectionState =
  | 'connected'        // ready to use
  | 'not_connected'    // nothing set up
  | 'signing_in'       // waiting for the person to finish signing in
  | 'needs_attention'; // set up, but not usable right now (signed out, key rejected, plan usage off, ...)

export interface ModelChoice { id: string; label: string }

export interface ConnectionStatus {
  id: ConnectionId;
  state: ConnectionState;
  /** One plain sentence for the person, e.g. "Signed in as sam@example.com, Claude Max plan." */
  detail: string;
  account: string | null;
  model: string | null;
  models: ModelChoice[];
  /** Claude Code only: whether Claude Code itself is signed in, where it was found and its version. */
  signedIn?: boolean;
  path?: string | null;
  version?: string | null;
  /** API keys only: the last four characters, to tell keys apart. */
  keyHint?: string | null;
  /** How its requests are paid for: covered by a plan, or billed to the person's account. */
  billing?: Exclude<Billing, 'free'>;
  /** A plan whose own usage is used up: when it comes back (ISO time). */
  spentUntil?: string | null;
  checkedAt: string | null;
}

export interface AccountsOverview {
  connections: ConnectionStatus[];
  /** 'auto' picks the first connected one in the order above, plans before anything billed by use. */
  preferred: ConnectionId | 'auto';
  /** The connection the coordinator and agents use now, or null (offline mode, or paused). */
  active: ConnectionId | null;
  /**
   * What happens when a plan is used up or signed out. Off (the start): text work pauses until the person says so.
   * On: it goes on with paid credits or an API key, within the budgets.
   */
  paidFallback: boolean;
  /** Why text work is paused although a paid way to go on is connected, in a sentence; null when it is not. */
  paused: string | null;
}

export interface AccountsService {
  overview(): Promise<AccountsOverview>;
  check(id: ConnectionId): Promise<ConnectionStatus>;
  setKey(id: 'anthropic_key' | 'openai_key', key: string): Promise<ConnectionStatus>;
  /** Removes a key, signs out of ChatGPT, or stops using Claude Code. Returns a warning when something could not be confirmed. */
  disconnect(id: ConnectionId): Promise<{ warning?: string }>;
  setModel(id: ConnectionId, model: string | null): Promise<ConnectionStatus>;
  setPreferred(id: ConnectionId | 'auto'): Promise<AccountsOverview>;
  /** Whether text work may go on with paid credits or an API key when a plan can't be used. */
  setPaidFallback(on: boolean): Promise<AccountsOverview>;
  /** Starts using the person's Claude Code (it is never used without this). */
  useClaudeCode(): Promise<ConnectionStatus>;
  /** Opens a terminal running Claude Code's own `claude auth login`. Noor never sees the sign-in. */
  claudeSignIn(): Promise<{ opened: boolean; command: string }>;
  setClaudePath(path: string | null): Promise<ConnectionStatus>;
  /** Starts "Continue with ChatGPT". The window opens `url` in the system browser. */
  chatgptSignIn(opts: { differentAccount?: boolean }): Promise<{ url: string }>;
  chatgptCancel(): Promise<void>;
  /** The language model connected now, or null. Synchronous: it reads the last known status. */
  activeLlm(): Provider<'llm'> | null;
  /** Why activeLlm() is null although the person set up a plan: work waits rather than spend money unasked. */
  llmPaused?(): string | null;
  /** Resolves once stored keys and sign-ins are loaded, so activeLlm() sees them. */
  whenReady?(): Promise<void>;
}

/** A failure the person can act on, with the message to show them. */
export class AccountError extends Error {
  constructor(message: string, public status: 400 | 401 | 403 | 404 | 409 | 422 | 429 | 502 | 503 = 400, public code = 'account_error') {
    super(message);
  }
}
