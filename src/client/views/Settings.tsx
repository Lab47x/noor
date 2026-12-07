import { useEffect, useRef, useState } from 'react';
import { ErrorBox, Header, Icon, Loading, Modal, StateIcon, useToast } from '../components/ui';
import { ApiError, del, invalidate, post, put, useApi } from '../lib/api';
import { rel } from '../lib/format';
import type { AccountsOverview, ConnectionId, ConnectionState, ConnectionStatus } from '../../api/accounts';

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

/** Settings. For now one section: Accounts, where a person connects the model the coordinator and agents use. */
export function SettingsView() {
  const { data, error } = useApi<AccountsOverview>('/api/accounts');
  const [notice, setNotice] = useState(false);
  const chatgpt = data?.connections.find(c => c.id === 'chatgpt');
  useEffect(() => {
    // Shown once, the first time ChatGPT plan usage is on (OpenAI's guidelines).
    if (chatgpt?.state === 'connected' && !localStorage.getItem(CONSENT_SEEN)) setNotice(true);
  }, [chatgpt?.state]);

  return (
    <>
      <Header crumbs={['Settings', 'Accounts']} />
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
          ? 'Images, voices and sound still use placeholders until their provider keys are added. Video generation is coming soon.'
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

function Card({ c, children, actions, note }: { c: ConnectionStatus; children?: React.ReactNode; actions?: React.ReactNode; note?: React.ReactNode }) {
  const st = STATE[c.state];
  return (
    <section className={`acct acct-${c.state}`} aria-labelledby={`acct-${c.id}`} data-connection={c.id}>
      <div className="acct-h">
        <b id={`acct-${c.id}`}>{NAME[c.id]}</b>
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
