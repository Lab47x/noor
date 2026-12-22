// "Claude Code on this computer". Noor drives the person's own, unmodified Claude Code: it finds the
// `claude` program, reads `claude auth status --json`, opens a terminal running `claude auth login` for
// signing in, and runs prompts through the Claude Agent SDK with pathToClaudeCodeExecutable.
// Noor never reads, stores or passes on Claude Code's sign-in tokens.
import { execFile, spawn } from 'node:child_process';
import { promises as fs, constants as fsc } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { mayHaveCharged, type LlmRequest, type Provider, type ProviderResult } from '../../api/providers/types';
import type { Billing } from '../../shared/budget';
import { mostItCosts } from './prices';

const isWin = process.platform === 'win32';

export interface ClaudeCodeStatus {
  path: string | null;
  version: string | null;
  loggedIn: boolean;
  authMethod: string | null;
  apiProvider: string | null;
  email: string | null;
  subscriptionType: string | null;
  orgName: string | null;
  /** Where Claude Code takes an API key from, when it uses one. */
  apiKeySource?: string | null;
  /** The person has a sign-in of their own, so an API key in the environment is left out and never billed. */
  ignoresEnvKey?: boolean;
  error: string | null;
}

/** Whether an apiKeySource names an API key (billed by use) rather than a plan sign-in. */
const isKey = (source: string | null | undefined) => !!source && source !== 'none' && source !== 'oauth';

/**
 * How requests through this sign-in are paid for: a Claude plan covers them, or they are billed by use (an API key,
 * the Claude Console, Amazon Bedrock, Google Vertex AI).
 */
export function claudeBilling(s: ClaudeCodeStatus): Exclude<Billing, 'free'> {
  if (s.apiProvider && s.apiProvider !== 'firstParty') return 'paid';
  if (isKey(s.apiKeySource)) return 'paid';
  return /api|console|third/i.test(s.authMethod ?? '') ? 'paid' : 'plan';
}

// A Claude Code session that started Noor (for example during development) exports these. A claude we
// start with them would act as part of that session, so they are removed (same list as codenine).
const HOST_SESSION_VARS = [
  'CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_HOST_SESSION_ID', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN', 'CLAUDE_CODE_EXECPATH', 'CLAUDE_CODE_DESKTOP_APP_VERSION',
  'CLAUDE_EFFORT', 'CLAUDE_PID', 'CLAUDE_AGENT_SDK_VERSION', 'CLAUDE_CODE_ENTRYPOINT',
];

/**
 * Claude Code uses a key it finds here before the plan the person signed in with, and bills it, without asking when a
 * program runs it. A key like this is often there for other tools.
 */
const KEY_VARS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'];

/**
 * The environment for a claude process: the person's own, minus Noor's launch secret and host-session variables, and
 * minus API keys unless `keys` says the person signs in with one.
 */
export function claudeEnv(base: NodeJS.ProcessEnv = process.env, o: { keys?: boolean } = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (!o.keys && KEY_VARS.includes(k)) continue;
    if (v === undefined || k.startsWith('NOOR_') || k === 'AUTH_MODE' || k === 'DEV_USER_EMAIL' || k === 'ELECTRON_RUN_AS_NODE') continue;
    if (HOST_SESSION_VARS.includes(k)) continue;
    env[k] = v;
  }
  env.CLAUDE_AGENT_SDK_CLIENT_APP = 'noor-desktop';
  return env;
}

async function executable(p: string): Promise<boolean> {
  try {
    const st = await fs.stat(p);
    if (!st.isFile()) return false;
    if (!isWin) await fs.access(p, fsc.X_OK);
    return true;
  } catch { return false; }
}

/**
 * npm on Windows installs `claude.cmd`, a shim that names the real program. Programs cannot start a .cmd
 * without a shell, so read the shim and use its target (claude.exe, or cli.js run with node).
 */
export async function resolveCmdShim(file: string): Promise<string | null> {
  const text = await fs.readFile(file, 'utf8').catch(() => '');
  const targets = [...text.matchAll(/"%(?:~?dp0%?|dp0)%?\\([^"]+)"/gi)].map(m => m[1]).filter(t => !/node(\.exe)?$/i.test(t));
  const last = targets.at(-1);
  if (!last) return null;
  const full = path.resolve(path.dirname(file), ...last.split(/[\\/]+/));
  return (await executable(full)) ? full : null;
}

function candidates(home = os.homedir()): string[] {
  const exe = isWin ? 'claude.exe' : 'claude';
  const fromPath = (process.env.PATH || '').split(path.delimiter).filter(Boolean)
    .flatMap(d => isWin ? [path.join(d, 'claude.exe'), path.join(d, 'claude.cmd')] : [path.join(d, 'claude')]);
  const known = isWin
    ? [
        path.join(home, '.local', 'bin', exe),
        path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'npm', 'claude.cmd'),
        path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Programs', 'claude', exe),
      ]
    : [
        // Apps opened from the Dock or Finder get a short PATH, so look where installers put claude.
        path.join(home, '.local', 'bin', exe),
        path.join(home, '.claude', 'local', exe),
        '/opt/homebrew/bin/claude',
        '/usr/local/bin/claude',
        path.join(home, '.npm-global', 'bin', exe),
        path.join(home, '.bun', 'bin', exe),
        path.join(home, '.volta', 'bin', exe),
      ];
  return [...new Set([...fromPath, ...known])];
}

/** Asks the person's login shell where claude is (macOS and Linux), for installs on a PATH only the shell knows. */
function fromLoginShell(): Promise<string | null> {
  if (isWin) return Promise.resolve(null);
  const shell = process.env.SHELL || '/bin/zsh';
  return new Promise(resolve => {
    execFile(shell, ['-ilc', 'command -v claude'], { timeout: 5000, env: claudeEnv() }, (err, stdout) => {
      const line = String(stdout || '').trim().split('\n').pop()?.trim();
      resolve(!err && line && path.isAbsolute(line) ? line : null);
    });
  });
}

/** Finds Claude Code. A path the person set wins; returns the program to run (never a .cmd). */
export async function findClaude(override?: string | null): Promise<string | null> {
  const resolve = async (p: string) => {
    if (!(await executable(p))) return null;
    if (isWin && /\.cmd$/i.test(p)) return resolveCmdShim(p);
    return p;
  };
  if (override) return resolve(override);
  for (const c of candidates()) {
    const r = await resolve(c);
    if (r) return r;
  }
  const shell = await fromLoginShell();
  return shell ? resolve(shell) : null;
}

/** Runs claude with arguments. A cli.js (npm install) runs with node. */
function run(program: string, args: string[], timeoutMs = 20_000, env = claudeEnv()): Promise<{ code: number; stdout: string; stderr: string }> {
  const [cmd, argv] = program.endsWith('.js') ? ['node', [program, ...args]] : [program, args];
  return new Promise(resolve => {
    execFile(cmd, argv, { timeout: timeoutMs, env, windowsHide: true, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : -1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

export async function claudeCodeStatus(override?: string | null): Promise<ClaudeCodeStatus> {
  const empty: ClaudeCodeStatus = { path: null, version: null, loggedIn: false, authMethod: null, apiProvider: null, email: null, subscriptionType: null, orgName: null, error: null };
  const program = await findClaude(override);
  if (!program) return { ...empty, error: override ? 'Nothing that runs was found at that path.' : null };
  const v = await run(program, ['--version'], 15_000);
  const version = /(\d+\.\d+\.\d+)/.exec(v.stdout)?.[1] ?? null;
  if (!version) return { ...empty, path: program, error: 'This program did not answer like Claude Code.' };
  // Exits with 1 when signed out, and still prints the JSON.
  const ask = async (keys: boolean): Promise<Record<string, unknown> | null> => {
    const s = await run(program, ['auth', 'status', '--json'], 20_000, claudeEnv(process.env, { keys }));
    try { return JSON.parse(s.stdout); } catch { return null; }
  };
  // The person's own sign-in comes first. A key in the environment counts only when there is no other sign-in.
  const hasKey = KEY_VARS.some(k => process.env[k]);
  let j = await ask(false);
  const own = j?.loggedIn === true;
  if (hasKey && !own) j = await ask(true);
  if (!j) {
    return { ...empty, path: program, version, error: 'Claude Code did not report its sign-in. Update Claude Code and try again.' };
  }
  return {
    path: program, version,
    loggedIn: j.loggedIn === true,
    authMethod: str(j.authMethod), apiProvider: str(j.apiProvider),
    email: str(j.email) ?? str((j.account as Record<string, unknown> | undefined)?.email),
    subscriptionType: str(j.subscriptionType),
    orgName: str(j.orgName) ?? str(j.organization),
    apiKeySource: str(j.apiKeySource),
    ignoresEnvKey: hasKey && own,
    error: null,
  };
}

/** One plain sentence about how Claude Code is signed in. */
export function describeClaudeSignIn(s: ClaudeCodeStatus): string {
  if (s.apiProvider && s.apiProvider !== 'firstParty') return `Claude Code uses ${s.apiProvider === 'bedrock' ? 'Amazon Bedrock' : s.apiProvider === 'vertex' ? 'Google Vertex AI' : s.apiProvider} on this computer.`;
  const who = s.email ? ` as ${s.email}` : '';
  const plan = s.subscriptionType ? `, Claude ${s.subscriptionType[0].toUpperCase()}${s.subscriptionType.slice(1)} plan` : '';
  if (isKey(s.apiKeySource) && !s.email) return `Claude Code uses an API key (${s.apiKeySource}) on this computer, billed to that account.`;
  const how = claudeBilling(s) === 'paid' ? ', billed to an Anthropic Console account' : '';
  return `Signed in${who}${plan}${how}.${s.ignoresEnvKey ? ' Noor leaves out the Anthropic API key set on this computer, so it is not billed.' : ''}`;
}

const quoteSh = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * Opens a terminal window that runs Claude Code's own sign-in. Claude Code shows its sign-in page and keeps
 * its tokens; Noor only checks `claude auth status` afterwards.
 */
export async function openClaudeSignIn(program: string): Promise<{ opened: boolean; command: string }> {
  const runner = program.endsWith('.js') ? `node ${quoteSh(program)}` : quoteSh(program);
  const command = 'claude auth login';
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'noor-claude-'));
  try {
    if (process.platform === 'darwin' || process.platform === 'linux') {
      const script = path.join(dir, 'Claude Code sign-in.command');
      await fs.writeFile(script, [
        '#!/bin/sh',
        'clear',
        'echo "Sign in to Claude Code for Noor."',
        'echo "Claude Code keeps your sign-in. Noor never sees your password or token."',
        'echo',
        `${runner} auth login`,
        'echo',
        'echo "Done. You can close this window and go back to Noor."',
        '',
      ].join('\n'), { mode: 0o700 });
      if (process.platform === 'darwin') {
        await detached('open', ['-a', 'Terminal', script]);
        return { opened: true, command };
      }
      for (const [term, args] of [['x-terminal-emulator', ['-e', script]], ['gnome-terminal', ['--', script]], ['konsole', ['-e', script]], ['xterm', ['-e', script]]] as const) {
        if (await detached(term, [...args]).then(() => true, () => false)) return { opened: true, command };
      }
      return { opened: false, command };
    }
    if (isWin) {
      const script = path.join(dir, 'claude-sign-in.cmd');
      const exe = program.endsWith('.js') ? `node "${program}"` : `"${program}"`;
      await fs.writeFile(script, [
        '@echo off',
        'title Claude Code sign-in',
        'echo Sign in to Claude Code for Noor.',
        'echo Claude Code keeps your sign-in. Noor never sees your password or token.',
        'echo.',
        `${exe} auth login`,
        'echo.',
        'echo Done. You can close this window and go back to Noor.',
        'pause',
        '',
      ].join('\r\n'));
      await detached('cmd.exe', ['/d', '/s', '/c', `start "" "${script}"`], true);
      return { opened: true, command };
    }
    return { opened: false, command };
  } catch {
    return { opened: false, command };
  }
}

function detached(cmd: string, args: string[], verbatim = false): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore', env: claudeEnv(), windowsVerbatimArguments: verbatim });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

/** What a run told about the plan it used: until when the plan's own usage is used up, and whether paid credits took over. */
export interface PlanSpent { until: number; onCredits: boolean }

const MAX_OUTPUT = 32000;

/**
 * Prompts run through the person's Claude Code, with no tools, no settings files and no saved session. `billing` is how
 * the sign-in is paid for. On a plan, each run is watched: Noor stops one that would bill an API key instead, and
 * reports when the plan's own usage is used up (`onPlanSpent`), so the next request can ask first.
 */
export function claudeCodeLlm(o: {
  program: string; model: string | null; workDir: string; billing: Exclude<Billing, 'free'>;
  /** The person signs in with the API key in their environment. */
  envKey?: boolean;
  onPlanSpent?: (p: PlanSpent) => void;
  onSignInChanged?: () => void;
}): Provider<'llm'> {
  const limit = (req: LlmRequest) => Math.min(req.maxTokens ?? MAX_OUTPUT, MAX_OUTPUT);
  const most = (req: LlmRequest) => mostItCosts('anthropic', o.model || 'claude-code-default', req, limit(req));
  return {
    id: 'claude_code',
    capability: 'llm',
    model: o.model || 'claude-code-default',
    billing: o.billing,
    estimate: req => (o.billing === 'paid' ? most(req) : 0),
    async run(req: LlmRequest): Promise<ProviderResult> {
      await fs.mkdir(o.workDir, { recursive: true });
      let stderr = '';
      // Turns 'paid' when the plan's own usage runs out half way and Claude Code goes on with paid credits.
      let billing: Billing = o.billing;
      const env = claudeEnv(process.env, { keys: o.envKey });
      if (o.billing === 'paid') env.CLAUDE_CODE_MAX_OUTPUT_TOKENS = String(limit(req));
      const q = query({
        prompt: req.prompt,
        options: {
          pathToClaudeCodeExecutable: o.program,
          ...(o.program.endsWith('.js') ? { executable: 'node' as const } : {}),
          systemPrompt: req.system ?? 'You help a creator make a story with Noor. Answer in plain prose.',
          tools: [],
          maxTurns: 1,
          settingSources: [],
          persistSession: false,
          cwd: o.workDir,
          env,
          ...(o.model ? { model: o.model } : {}),
          stderr: d => { stderr = (stderr + d).slice(-2000); },
        },
      });
      const failed = (why: string, costUsd = 0): ProviderResult => {
        const signedOut = SIGNED_OUT.test(why);
        if (signedOut) o.onSignInChanged?.();
        return { status: 'failed', error: friendlyClaudeError(why), billing, costUsd: billing === 'paid' && !signedOut ? costUsd : 0 };
      };
      try {
        for await (const m of q) {
          if (m.type === 'system' && m.subtype === 'init' && billing === 'plan' && isKey(m.apiKeySource)) {
            o.onSignInChanged?.();
            return { status: 'failed', billing, costUsd: 0, error: 'Claude Code was about to bill an API key instead of your Claude plan, so Noor stopped it. Check how Claude Code is signed in in Settings, Accounts.' };
          }
          if (m.type === 'rate_limit_event' && o.billing === 'plan') {
            const r = m.rate_limit_info;
            const onCredits = !!(r.isUsingOverage || r.overageInUse);
            if (onCredits) billing = 'paid';
            if (onCredits || r.status === 'rejected') o.onPlanSpent?.({ until: resetTime(r.resetsAt), onCredits });
            continue;
          }
          if (m.type !== 'result') continue;
          // Claude Code reports what the run costs at API prices; a plan covers it, and paid credits or a key do not.
          const price = m.total_cost_usd ?? 0;
          if (m.subtype === 'success' && !m.is_error) {
            return {
              status: 'succeeded', billing, costUsd: billing === 'paid' ? price : 0,
              outputs: [{ kind: 'subtitle', role: 'text', mime: 'text/plain', ext: 'txt', body: m.result, meta: { via: 'claude_code' } }],
            };
          }
          const why = ('errors' in m && m.errors?.length ? m.errors.join(' ') : '') || ('result' in m ? String(m.result) : '') || m.subtype;
          return failed(why, price);
        }
        return failed(stderr || 'Claude Code stopped without an answer.', most(req));
      } catch (e) {
        return failed(`${(e as Error).message} ${stderr}`, mayHaveCharged(e) ? most(req) : 0);
      } finally {
        q.close();
      }
    },
  };
}

/** When a plan's usage comes back: Claude Code says in seconds. An hour from now when it does not say. */
const resetTime = (at: number | undefined) => (at ? (at < 1e12 ? at * 1000 : at) : Date.now() + 60 * 60_000);

const SIGNED_OUT = /not (logged|signed) in|log ?in|authenticat|\/login|401/i;

function friendlyClaudeError(text: string): string {
  if (SIGNED_OUT.test(text)) return 'Claude Code is not signed in. Sign in again in Settings, Accounts.';
  if (/usage limit|rate limit|429/i.test(text)) return 'Claude Code has reached a usage limit. Try again later.';
  return `Claude Code: ${text.trim().slice(0, 300)}`;
}

