import { useEffect, useRef, useState } from 'react';
import { useWs } from '../App';
import { AudioPlayer, ErrorBox, Header, Icon, Loading, Modal, StateIcon, useToast } from '../components/ui';
import { ApiError, del, invalidate, post, put, useApi } from '../lib/api';
import { rel } from '../lib/format';
import { Link, href } from '../lib/router';
import type { AccountsOverview, ConnectionId, ConnectionState, ConnectionStatus } from '../../api/accounts';
import { HIGGSFIELD, HIGGSFIELD_CAPABILITIES, type DiscoveryOutcome, type HiggsfieldStatus } from '../../shared/connectors';
import { VIDEO_COMING_SOON } from '../../shared/domain';
import '../styles/connectors.css';
import {
  MEDIA_CAPABILITIES, MEDIA_CAPABILITY_LABEL, PROVIDER_KEY, PROVIDER_LABEL,
  type MediaCapability, type MediaKeyStatus, type MediaModel, type MediaSettings, type ProviderVoice,
} from '../../shared/media';

const NAME: Record<ConnectionId, string> = {
  claude_code: 'Claude Code on this computer',
  anthropic_key: 'Anthropic API key',
  chatgpt: 'ChatGPT',
  openai_key: 'OpenAI API key',
};

const STATE: Record<ConnectionState, { icon: 'done' | 'waiting' | 'working' | 'input'; word: string }> = {
  connected: { icon: 'done', word: 'Connected' },
  not_connected: { icon: 'waiting', word: 'Not connected' },
  signing_in: { icon: 'working', word: 'Signing in' },
  needs_attention: { icon: 'input', word: 'Needs you' },
};

const CONSENT_SEEN = 'noor-chatgpt-plan-notice';

type Section = 'accounts' | 'media' | 'connectors';

/**
 * Settings. Accounts: the model the coordinator and agents write with. Media providers: the keys and models that make
 * images, narration and sound.
 */
export function SettingsView({ section = 'accounts' }: { section?: Section }) {
  const { ws } = useWs();
  const tabs = (
    <nav className="tabs" aria-label="Settings sections">
      {([['accounts', 'Accounts', 'settings'], ['media', 'Media providers', 'settings/media'], ['connectors', 'Connectors', 'settings/connectors']] as const).map(([id, label, path]) => (
        <Link key={id} className={`tab${id === section ? ' cur' : ''}`} to={href.page(ws.slug, path)} aria-current={id === section ? 'page' : undefined}>{label}</Link>
      ))}
    </nav>
  );
  if (section === 'connectors') return <ConnectorsPage key={ws.id} tabs={tabs} />;
  return section === 'media' ? <MediaProvidersPage tabs={tabs} /> : <AccountsPage tabs={tabs} />;
}

const CHECK_RESULT: Record<DiscoveryOutcome, string> = {
  discovered: 'Tool list received',
  sign_in_required: 'Higgsfield requires sign-in to list tools.',
  forbidden: 'Higgsfield denied access to the tool list.',
  incompatible: 'Noor could not verify the MCP response.',
  unavailable: 'The server did not respond successfully. Try again later.',
};

function ConnectorsPage({ tabs }: { tabs: React.ReactNode }) {
  const { ws } = useWs();
  const path = `/api/workspaces/${ws.slug}/connectors/higgsfield`;
  const { data, error } = useApi<HiggsfieldStatus>(path);
  const { busy, run } = useAction();
  const check = data?.lastCheck;
  return (
    <>
      <Header crumbs={['Settings']} mid={tabs} />
      <div className="body">
        <div className="settings" data-section="connectors">
          <h1 className="t1">Connectors</h1>
          <p className="dim lede">Choose which external services Noor can contact for <b>{ws.name}</b>. Each workspace has its own permissions.</p>
          {error ? <ErrorBox error={error} /> : !data ? <Loading /> : (
            <section className="acct connector" aria-labelledby="connector-higgsfield">
              <div className="acct-h">
                <b id="connector-higgsfield">Higgsfield</b>
                <span className="acct-state"><StateIcon state="waiting" label={false} />No account connected</span>
              </div>
              <p className="acct-detail">Noor needs verified OAuth registration before you can sign in. Balance checks, uploads and generation are disabled.</p>
              <p className="acct-note">Higgsfield requires a paid subscription. MCP generations use credits even on unlimited website plans.</p>
              <div className="connector-check">
                <div className="acct-h">
                  <b>Read-only discovery</b>
                  <span className="acct-state">{data.discoveryAllowed ? 'Allowed' : 'Off'}</span>
                </div>
                <p className="acct-detail">A manual test asks <span className="mono">{HIGGSFIELD.endpoint}</span> for its tool list. It sends no project files or prompts and spends no generation credits.</p>
                <div role="status" className="acct-note">
                  {busy === 'test' ? 'Checking server…' : check ? (
                    <>
                      <time dateTime={check.checkedAt}>{new Date(check.checkedAt).toLocaleString()}</time>
                      {' · '}{CHECK_RESULT[check.outcome]}
                      {check.outcome === 'discovered' && <> · MCP {check.protocol} · {check.toolCount} tools, all disabled.</>}
                      {check.schemaChanged && <> The tool list or schema changed since the last successful check.</>}
                    </>
                  ) : 'No test on record.'}
                </div>
                {!data.available && <p className="acct-note">Run tests in the Noor desktop app.</p>}
                {!data.canManage ? <p className="acct-note">Only workspace owners and admins can allow or run a test.</p> : (
                  <div className="acct-actions">
                    {data.discoveryAllowed ? <>
                      <button className="btn pri" disabled={!!busy || !data.available} onClick={() => run('test', () => post(`${path}/test`), 'Could not check Higgsfield')}>Test server</button>
                      <button className="btn ghost" disabled={!!busy} onClick={() => run('remove', () => del(path), 'Could not remove access')}>Turn off and clear result</button>
                    </> : (
                      <button className="btn" disabled={!!busy || !data.available} onClick={() => run('allow', () => put(path, { operation: 'discovery' }), 'Could not allow discovery')}>Allow read-only tests</button>
                    )}
                  </div>
                )}
              </div>
              <details>
                <summary>Capabilities and evidence</summary>
                <p className="acct-note">No tools have been verified for an account. A server test never enables them.</p>
                <dl>
                  {HIGGSFIELD_CAPABILITIES.map(({ label, source }) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>{source ? (
                        <a href={HIGGSFIELD[source]} target="_blank" rel="noreferrer" aria-label={`Higgsfield documentation for ${label}`}>
                          Provider docs <Icon name="external-link" sm />
                        </a>
                      ) : 'Unverified'}</dd>
                    </div>
                  ))}
                </dl>
              </details>
            </section>
          )}
        </div>
      </div>
    </>
  );
}

function AccountsPage({ tabs }: { tabs: React.ReactNode }) {
  const { data, error } = useApi<AccountsOverview>('/api/accounts');
  const [notice, setNotice] = useState(false);
  const chatgpt = data?.connections.find(c => c.id === 'chatgpt');
  useEffect(() => {
    // Shown once, the first time ChatGPT plan usage is on (OpenAI's guidelines).
    if (chatgpt?.state === 'connected' && !localStorage.getItem(CONSENT_SEEN)) setNotice(true);
  }, [chatgpt?.state]);

  return (
    <>
      <Header crumbs={['Settings']} mid={tabs} />
      <div className="body">
        <div className="settings">
          <h1 className="t1">Accounts</h1>
          <p className="dim lede">Connect the model the coordinator and agents write with. Noor keeps keys and sign-ins sealed with your system keychain on this computer and sends them only to the company they belong to.</p>
          {error ? <ErrorBox error={error} /> : !data ? <Loading /> : <>
            <InUse data={data} />
            <h2 className="acct-group">Anthropic</h2>
            <ClaudeCodeCard c={data.connections.find(c => c.id === 'claude_code')!} />
            <KeyCard c={data.connections.find(c => c.id === 'anthropic_key')!} vendor="Anthropic" prefix="sk-ant-"
              where={<>Create one in the <a href="https://platform.claude.com/settings/keys" target="_blank" rel="noreferrer">Claude Console</a>.</>} />
            <h2 className="acct-group">OpenAI</h2>
            <ChatGptCard c={chatgpt!} />
            <KeyCard c={data.connections.find(c => c.id === 'openai_key')!} vendor="OpenAI" prefix="sk-"
              where={<>Create one on the <a href="https://platform.openai.com/api-keys" target="_blank" rel="noreferrer">OpenAI platform</a>.</>} />
          </>}
        </div>
      </div>
      {notice && (
        <Modal title="You're using your ChatGPT plan" onClose={() => { localStorage.setItem(CONSENT_SEEN, '1'); setNotice(false); }}
          footer={<button className="btn pri" autoFocus onClick={() => { localStorage.setItem(CONSENT_SEEN, '1'); setNotice(false); }}>Got it</button>}>
          <p style={{ marginTop: 0 }}>Eligible AI requests in Noor now use your ChatGPT plan or credits balance. You can manage this in ChatGPT settings. Noor does not charge for these requests.</p>
        </Modal>
      )}
    </>
  );
}

function InUse({ data }: { data: AccountsOverview }) {
  const toast = useToast();
  const connected = data.connections.filter(c => c.state === 'connected');
  const set = async (id: string) => {
    try { await put('/api/accounts/preferred', { id }); invalidate(); }
    catch (e) { toast({ title: 'Could not change the model', body: (e as ApiError).message, kind: 'error' }); }
  };
  return (
    <div className="acct-inuse">
      <Icon name="brain" />
      <div>
        <b>{data.active ? `The coordinator and agents use ${NAME[data.active]}` : 'No model connected'}</b>
        <p>{data.active
          ? 'Images, narration and sound come from the keys in Media providers. Video generation is coming soon.'
          : 'The coordinator runs offline: it routes your asks to threads by keyword, and text work produces placeholders. Connect one below.'}</p>
      </div>
      {connected.length > 1 && (
        <label className="acct-pick">
          <span className="sr">Model to use</span>
          <select className="inp" value={data.preferred} onChange={e => set(e.target.value)}>
            <option value="auto">Automatic (first connected)</option>
            {connected.map(c => <option key={c.id} value={c.id}>{NAME[c.id]}</option>)}
          </select>
        </label>
      )}
    </div>
  );
}

type CardStatus = { id: string; state: ConnectionState; detail: string };

function Card({ c, title, children, actions, note }: { c: CardStatus; title?: string; children?: React.ReactNode; actions?: React.ReactNode; note?: React.ReactNode }) {
  const st = STATE[c.state];
  return (
    <section className={`acct acct-${c.state}`} aria-labelledby={`acct-${c.id}`} data-connection={c.id}>
      <div className="acct-h">
        <b id={`acct-${c.id}`}>{title ?? NAME[c.id as ConnectionId]}</b>
        <span className="acct-state"><StateIcon state={st.icon} label={false} />{st.word}</span>
      </div>
      <p className="acct-detail">{c.detail}</p>
      {children}
      {actions && <div className="acct-actions">{actions}</div>}
      {note && <p className="acct-note">{note}</p>}
    </section>
  );
}

function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const run = async <T,>(name: string, f: () => Promise<T>, failTitle: string): Promise<T | undefined> => {
    setBusy(name);
    try { const r = await f(); invalidate(); return r; }
    catch (e) { toast({ title: failTitle, body: (e as ApiError).message, kind: 'error' }); invalidate(); return undefined; }
    finally { setBusy(null); }
  };
  return { busy, run, toast };
}

function ModelPicker({ c }: { c: ConnectionStatus }) {
  const { run } = useAction();
  if (c.state !== 'connected' || !c.models.length) return null;
  return (
    <div className="acct-row">
      <label htmlFor={`model-${c.id}`}>Model</label>
      <select id={`model-${c.id}`} className="inp" value={c.model ?? ''} onChange={e => run('model', () => put(`/api/accounts/${c.id}/model`, { model: e.target.value || null }), 'Could not change the model')}>
        {c.model && !c.models.some(m => m.id === c.model) && <option value={c.model}>{c.model}</option>}
        {c.models.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
      </select>
    </div>
  );
}

/** Polls the overview while the person finishes a sign-in somewhere else (terminal or browser). */
function usePolling(active: boolean, ms: number, limitMs: number) {
  useEffect(() => {
    if (!active) return;
    const started = Date.now();
    const t = setInterval(() => { if (Date.now() - started > limitMs) clearInterval(t); else invalidate(); }, ms);
    return () => clearInterval(t);
  }, [active, ms, limitMs]);
}

function ClaudeCodeCard({ c }: { c: ConnectionStatus }) {
  const { busy, run, toast } = useAction();
  const [waiting, setWaiting] = useState(false);
  const [editPath, setEditPath] = useState(false);
  const [pathText, setPathText] = useState(c.path ?? '');
  const [command, setCommand] = useState<string | null>(null);
  usePolling(waiting && c.state !== 'connected', 3000, 5 * 60_000);
  useEffect(() => { if (c.state === 'connected') { setWaiting(false); setCommand(null); } }, [c.state]);

  const found = !!c.path && !!c.version;
  const signedIn = found && !!c.signedIn;
  const signIn = async () => {
    const r = await run('signin', () => post<{ opened: boolean; command: string }>('/api/accounts/claude_code/sign-in'), 'Could not start Claude Code sign-in');
    if (!r) return;
    setWaiting(true);
    setCommand(r.opened ? null : r.command);
    if (r.opened) toast({ title: 'Finish signing in in the Terminal window', body: 'Claude Code opens its sign-in page. Noor checks every few seconds.' });
  };

  const actions = c.state === 'connected'
    ? <>
        <button className="btn" disabled={!!busy} onClick={() => run('check', () => post('/api/accounts/claude_code/check'), 'Could not check Claude Code')}><Icon name="refresh-cw" sm />Check again</button>
        <button className="btn ghost" disabled={!!busy} onClick={() => run('stop', () => del('/api/accounts/claude_code'), 'Could not stop using Claude Code')}>Stop using</button>
      </>
    : !found
      ? <>
          <a className="btn pri" href="https://code.claude.com/docs/en/setup" target="_blank" rel="noreferrer"><Icon name="external-link" sm />Install Claude Code</a>
          <button className="btn" disabled={!!busy} onClick={() => run('check', () => post('/api/accounts/claude_code/check'), 'Could not check Claude Code')}><Icon name="refresh-cw" sm />Check again</button>
          <button className="btn ghost" onClick={() => setEditPath(v => !v)}>Set where it is</button>
        </>
      : signedIn
        ? <>
            <button className="btn pri" disabled={!!busy} onClick={() => run('use', () => post('/api/accounts/claude_code/use'), 'Could not use Claude Code')}>Use Claude Code</button>
            <button className="btn ghost" disabled={!!busy} onClick={signIn}>Sign in with another account</button>
          </>
        : <>
            <button className="btn pri" disabled={!!busy} onClick={signIn}><Icon name="terminal" sm />Sign in to Claude Code</button>
            <button className="btn" disabled={!!busy} onClick={() => run('check', () => post('/api/accounts/claude_code/check'), 'Could not check Claude Code')}><Icon name="refresh-cw" sm />Check again</button>
          </>;

  return (
    <Card c={c} actions={actions}
      note={<>Noor runs your own Claude Code with your plan. Claude Code keeps its sign-in; Noor never sees your password or token.{c.path && <> Found at <span className="mono">{c.path}</span>{c.version ? `, version ${c.version}` : ''}{c.checkedAt ? `, checked ${rel(c.checkedAt)}` : ''}.</>}</>}>
      <ModelPicker c={c} />
      {waiting && c.state !== 'connected' && (
        <div className="acct-wait"><StateIcon state="working" label={false} />{command
          ? <span>Noor could not open a terminal. Open one and run <code className="mono">{command}</code>, then come back.</span>
          : <span>Waiting for Claude Code. Finish signing in in the Terminal window.</span>}</div>
      )}
      {editPath && (
        <form className="acct-row" onSubmit={e => { e.preventDefault(); void run('path', () => put('/api/accounts/claude_code/path', { path: pathText.trim() || null }), 'Could not use that path').then(() => setEditPath(false)); }}>
          <label htmlFor="cc-path">Path to claude</label>
          <input id="cc-path" className="inp mono" value={pathText} onChange={e => setPathText(e.target.value)} placeholder="/Users/you/.local/bin/claude" spellCheck={false} />
          <button className="btn" disabled={!!busy}>Save</button>
        </form>
      )}
    </Card>
  );
}

function KeyCard({ c, vendor, prefix, where }: { c: ConnectionStatus; vendor: string; prefix: string; where: React.ReactNode }) {
  const { busy, run } = useAction();
  const [key, setKey] = useState('');
  const [replace, setReplace] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const has = !!c.keyHint;
  const save = async () => {
    const r = await run('save', () => put(`/api/accounts/${c.id}/key`, { key: key.trim() }), `${vendor} did not take the key`);
    if (r) { setKey(''); setReplace(false); }
  };
  const form = (
    <form className="acct-row" onSubmit={e => { e.preventDefault(); void save(); }}>
      <label htmlFor={`key-${c.id}`}>API key</label>
      <input ref={input} id={`key-${c.id}`} className="inp mono" type="password" autoComplete="off" spellCheck={false}
        placeholder={`${prefix}…`} value={key} onChange={e => setKey(e.target.value)} />
      <button className="btn pri" disabled={!!busy || key.trim().length < 8}>{busy === 'save' ? 'Checking…' : 'Save key'}</button>
    </form>
  );
  return (
    <Card c={c}
      actions={has ? <>
        <button className="btn" disabled={!!busy} onClick={() => run('check', () => post(`/api/accounts/${c.id}/check`), 'Could not check the key')}><Icon name="refresh-cw" sm />Check again</button>
        <button className="btn ghost" disabled={!!busy} onClick={() => { setReplace(true); setTimeout(() => input.current?.focus(), 0); }}>Replace key</button>
        <button className="btn ghost" disabled={!!busy} onClick={() => run('remove', () => del(`/api/accounts/${c.id}`), 'Could not remove the key')}><Icon name="trash-2" sm />Remove</button>
      </> : undefined}
      note={<>{where} Noor checks the key with {vendor} before saving it.</>}>
      <ModelPicker c={c} />
      {(!has || replace) && form}
    </Card>
  );
}

function ChatGptCard({ c }: { c: ConnectionStatus }) {
  const { busy, run, toast } = useAction();
  usePolling(c.state === 'signing_in', 2000, 11 * 60_000);
  const start = async (differentAccount = false) => {
    const r = await run('signin', () => post<{ url: string }>('/api/accounts/chatgpt/sign-in', { differentAccount }), 'Could not start ChatGPT sign-in');
    if (r?.url) window.open(r.url, '_blank', 'noopener');
  };
  const signOut = async () => {
    const r = await run('signout', () => del<{ warning?: string }>('/api/accounts/chatgpt'), 'Could not sign out');
    if (r?.warning) toast({ title: 'Signed out on this computer', body: r.warning });
  };
  const actions = c.state === 'signing_in'
    ? <button className="btn" onClick={() => run('cancel', () => post('/api/accounts/chatgpt/cancel'), 'Could not cancel')}>Cancel sign-in</button>
    : c.state === 'connected'
      ? <>
          <button className="btn" disabled={!!busy} onClick={() => run('check', () => post('/api/accounts/chatgpt/check'), 'Could not check ChatGPT')}><Icon name="refresh-cw" sm />Check again</button>
          <button className="btn ghost" disabled={!!busy} onClick={() => start(true)}>Use a different account</button>
          <button className="btn ghost" disabled={!!busy} onClick={signOut}>Sign out</button>
        </>
      : <>
          <button className="btn chatgpt" disabled={!!busy} onClick={() => start()}>Continue with ChatGPT</button>
          {c.account && <button className="btn ghost" disabled={!!busy} onClick={() => start(true)}>Use a different account</button>}
        </>;
  return (
    <Card c={c} actions={actions}
      note={<>Complete eligible AI requests in Noor with usage included in your ChatGPT plan or credits balance (Plus or Pro). Text only: image generation and audio are not available this way. Your browser opens OpenAI's sign-in page.</>}>
      <ModelPicker c={c} />
    </Card>
  );
}

// ---- Media providers

interface ProviderLine { capability: string; provider: string; model: string; label: string; stub: boolean; reason?: string | null }
interface WorkspaceMedia { settings: MediaSettings; models: MediaModel[]; providers: ProviderLine[] }

const KEY_TITLE: Record<string, string> = { gemini_key: 'Google Gemini API key', elevenlabs_key: 'ElevenLabs API key', openai_key: 'OpenAI API key' };

function MediaProvidersPage({ tabs }: { tabs: React.ReactNode }) {
  const { ws } = useWs();
  const keys = useApi<{ keys: MediaKeyStatus[] }>('/api/media/keys');
  const media = useApi<WorkspaceMedia>(`/api/workspaces/${ws.slug}/media`);
  const k = (id: string) => keys.data?.keys.find(x => x.id === id);
  return (
    <>
      <Header crumbs={['Settings']} mid={tabs} />
      <div className="body">
        <div className="settings" data-section="media">
          <h1 className="t1">Media providers</h1>
          <p className="dim lede">Noor makes images, narration and scene sound with your own accounts at these companies, and you pay them directly. Keys are sealed with your system keychain on this computer and sent only to the company they belong to. {VIDEO_COMING_SOON} <Link to={href.page(ws.slug, 'settings/connectors')}>Manage connectors</Link></p>
          {keys.error ? <ErrorBox error={keys.error} /> : !keys.data ? <Loading /> : <>
            <h2 className="acct-group">Keys on this computer</h2>
            <MediaKeyCard c={k('gemini_key')!} vendor="Google"
              where={<>Create one in <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">Google AI Studio</a>. Image generation needs billing turned on for its project.</>} />
            <MediaKeyCard c={k('elevenlabs_key')!} vendor="ElevenLabs"
              where={<>Create one in <a href="https://elevenlabs.io/app/settings/api-keys" target="_blank" rel="noreferrer">ElevenLabs, API keys</a>. Allow Text to Speech, Sound Effects and Voices (read).</>} />
            <Card c={k('openai_key')!} title={KEY_TITLE.openai_key}
              note={<Link to={href.page(ws.slug, 'settings')}>Add, change or remove it in Settings, Accounts</Link>} />
          </>}
          <h2 className="acct-group">{ws.name}</h2>
          {media.error ? <ErrorBox error={media.error} /> : !media.data ? <Loading /> : <WorkspaceMediaForm data={media.data} keys={keys.data?.keys ?? []} />}
        </div>
      </div>
    </>
  );
}

function MediaKeyCard({ c, vendor, where }: { c: MediaKeyStatus; vendor: string; where: React.ReactNode }) {
  const { busy, run } = useAction();
  const [key, setKey] = useState('');
  const [replace, setReplace] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const has = !!c.keyHint;
  const save = async () => {
    const r = await run('save', () => put(`/api/media/keys/${c.id}`, { key: key.trim() }), `${vendor} did not take the key`);
    if (r) { setKey(''); setReplace(false); }
  };
  return (
    <Card c={c} title={KEY_TITLE[c.id]}
      actions={has ? <>
        <button className="btn" disabled={!!busy} onClick={() => run('check', () => post(`/api/media/keys/${c.id}/check`), 'Could not check the key')}><Icon name="refresh-cw" sm />Check again</button>
        <button className="btn ghost" disabled={!!busy} onClick={() => { setReplace(true); setTimeout(() => input.current?.focus(), 0); }}>Replace key</button>
        <button className="btn ghost" disabled={!!busy} onClick={() => run('remove', () => del(`/api/media/keys/${c.id}`), 'Could not remove the key')}><Icon name="trash-2" sm />Remove</button>
      </> : undefined}
      note={<>{where} Noor checks the key with {vendor} before saving it.</>}>
      {(!has || replace) && (
        <form className="acct-row" onSubmit={e => { e.preventDefault(); void save(); }}>
          <label htmlFor={`key-${c.id}`}>API key</label>
          <input ref={input} id={`key-${c.id}`} className="inp mono" type="password" autoComplete="off" spellCheck={false}
            placeholder="Paste the key" value={key} onChange={e => setKey(e.target.value)} />
          <button className="btn pri" disabled={!!busy || key.trim().length < 20}>{busy === 'save' ? 'Checking…' : 'Save key'}</button>
        </form>
      )}
    </Card>
  );
}

const AUTO_HINT: Record<MediaCapability, string> = {
  image: 'Automatic: Gemini, else OpenAI',
  speech: 'Automatic: ElevenLabs v4',
  sfx: 'Automatic: ElevenLabs Sound Effects',
};

function WorkspaceMediaForm({ data, keys }: { data: WorkspaceMedia; keys: MediaKeyStatus[] }) {
  const { ws } = useWs();
  const { busy, run } = useAction();
  const s = data.settings;
  const save = (patch: Partial<MediaSettings>) => run('save', () => put(`/api/workspaces/${ws.slug}/media`, patch), 'Could not save the choice');
  const keyOk = (provider: string) => keys.find(k => k.id === PROVIDER_KEY[provider as keyof typeof PROVIDER_KEY])?.state === 'connected';
  return (
    <section className="acct media-ws" aria-label={`Media choices for ${ws.name}`}>
      <p className="acct-detail" style={{ marginTop: 0 }}>Which model makes each kind of media in this workspace. Automatic uses the first provider with a key; placeholders cost nothing and let you try a whole story first.</p>
      {MEDIA_CAPABILITIES.map(cap => {
        const now = data.providers.find(p => p.capability === cap);
        const models = data.models.filter(m => m.capability === cap);
        const picked = models.find(m => `${m.provider}/${m.model}` === s[cap]);
        return (
          <div key={cap} className="media-choice" data-capability={cap}>
            <div className="acct-row">
              <label htmlFor={`media-${cap}`}>{MEDIA_CAPABILITY_LABEL[cap]}</label>
              <select id={`media-${cap}`} className="inp" value={s[cap]} disabled={!!busy} onChange={e => save({ [cap]: e.target.value })}>
                <option value="auto">{AUTO_HINT[cap]}</option>
                {(['gemini', 'openai', 'elevenlabs'] as const).filter(p => models.some(m => m.provider === p)).map(p => (
                  <optgroup key={p} label={`${PROVIDER_LABEL[p]}${keyOk(p) ? '' : ' (needs a key)'}`}>
                    {models.filter(m => m.provider === p).map(m => <option key={m.model} value={`${m.provider}/${m.model}`}>{m.label}, {m.price}</option>)}
                  </optgroup>
                ))}
                <option value="stub">Placeholders (free)</option>
              </select>
            </div>
            <p className="acct-note media-now">
              {now?.stub
                ? <><Icon name="triangle-alert" sm /> Placeholders for now. {now.reason}</>
                : <><Icon name="check" sm /> Uses {now?.label}{picked ? `. ${picked.note}` : ''}</>}
            </p>
          </div>
        );
      })}
      <NarratorVoice settings={s} save={save} busy={!!busy} />
      <div className="acct-row">
        <label htmlFor="media-candidates">Images per shot</label>
        <select id="media-candidates" className="inp" value={s.candidates} disabled={!!busy} onChange={e => save({ candidates: Number(e.target.value) })}>
          {[1, 2, 3, 4].map(n => <option key={n} value={n}>{n === 1 ? 'One image' : `${n} candidates to pick from`}</option>)}
        </select>
      </div>
      <p className="acct-note">Every image costs money, so more candidates cost more. You pick one per shot in the storyboard.</p>
    </section>
  );
}

function NarratorVoice({ settings, save, busy }: { settings: MediaSettings; save: (p: Partial<MediaSettings>) => unknown; busy: boolean }) {
  const { data, error } = useApi<{ voices: ProviderVoice[]; needs_key?: boolean }>('/api/media/voices');
  const voices = data?.voices ?? [];
  const current = settings.narrator_voice;
  const pick = (id: string) => {
    if (!id) return save({ narrator_voice: null });
    const v = voices.find(x => x.id === id);
    return save({ narrator_voice: { id, name: v?.name ?? id } });
  };
  const chosen = current ? voices.find(v => v.id === current.id) : null;
  const describe = (v: ProviderVoice) => [v.labels.accent, v.labels.gender, v.labels.age, v.labels.use_case ?? v.labels.descriptive].filter(Boolean).join(', ');
  return (
    <div className="media-choice" data-capability="voice">
      <div className="acct-row">
        <label htmlFor="media-voice">Narrator voice</label>
        <select id="media-voice" className="inp" value={current?.id ?? ''} disabled={busy || !voices.length} onChange={e => pick(e.target.value)}>
          <option value="">{data?.needs_key ? 'Add an ElevenLabs key first' : 'The first narration voice in your account'}</option>
          {current && !voices.some(v => v.id === current.id) && <option value={current.id}>{current.name}</option>}
          {voices.map(v => <option key={v.id} value={v.id}>{v.name}{describe(v) ? ` (${describe(v)})` : ''}</option>)}
        </select>
        {chosen?.preview ? <AudioPlayer src={`/api/media/voices/${encodeURIComponent(chosen.id)}/preview`} label="voice sample" /> : <span />}
      </div>
      <p className="acct-note">{error ? `Could not list voices: ${error.message}` : 'Voices come from your ElevenLabs account, including ones you designed or cloned there with consent.'}</p>
    </div>
  );
}
