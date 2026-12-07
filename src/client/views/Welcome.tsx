import { useState } from 'react';
import { Icon, Modal, useToast } from '../components/ui';
import { ApiError, invalidate, post } from '../lib/api';
import { href, navigate } from '../lib/router';

const initials = (name: string) => {
  const w = name.trim().split(/\s+/).filter(Boolean);
  return (w.length > 1 ? w[0][0] + w[1][0] : (w[0] ?? '').slice(0, 2)).toUpperCase();
};

/** First run: the person at this computer names themselves and their first workspace. No account, nothing leaves the computer. */
export function Welcome({ sampleAvailable }: { sampleAvailable: boolean }) {
  const toast = useToast();
  const [name, setName] = useState('');
  const [wsName, setWsName] = useState('');
  const [sample, setSample] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const workspace = wsName.trim() || (name.trim() ? `${name.trim().split(/\s+/)[0]}'s studio` : '');
  const submit = async () => {
    if (!name.trim() || !workspace || busy) return;
    setBusy(true); setErr('');
    try {
      const r = await post<{ slug: string; sample: boolean }>('/api/setup', { name: name.trim(), workspace_name: workspace, sample });
      if (sample && !r.sample) toast({ title: 'The sample projects could not be added', body: 'Your workspace is ready. Everything else works as usual.', kind: 'error' });
      invalidate();
      navigate(href.projects(r.slug), true);
    } catch (e) { setErr((e as ApiError).message); setBusy(false); }
  };
  return (
    <div className="welcome">
      <form className="welcome-card" onSubmit={e => { e.preventDefault(); void submit(); }}>
        <div className="welcome-mark" aria-hidden="true"><Icon name="wand-sparkles" /></div>
        <h1 className="t1">Welcome to Noor</h1>
        <p className="dim">Make stories from still images, a narrator's voice and the sound of each scene. Everything you make stays on this computer. There is no account to create.</p>
        <div className="field"><label htmlFor="wl-name">Your name</label>
          <input id="wl-name" className="inp" autoFocus value={name} onChange={e => setName(e.target.value)} placeholder="Sam" maxLength={80} /></div>
        <div className="field"><label htmlFor="wl-ws">Workspace</label>
          <div className="welcome-ws">
            <span className="ws-logo" style={{ background: '#e5a03c' }}>{initials(workspace) || 'N'}</span>
            <input id="wl-ws" className="inp" value={wsName} onChange={e => setWsName(e.target.value)} placeholder={workspace || 'My studio'} maxLength={80} />
          </div>
          <small className="dimmer">A workspace keeps your characters, styles, voices and rules. Projects live inside it.</small></div>
        {sampleAvailable && (
          <label className="welcome-check">
            <input type="checkbox" checked={sample} onChange={e => setSample(e.target.checked)} />
            <span><b>Add the sample projects</b><small className="dimmer">Two example workspaces with scripts, storyboards and threads to look around in. You can ignore them.</small></span>
          </label>
        )}
        {err && <div className="flag"><Icon name="triangle-alert" sm /><div>{err}</div></div>}
        <button className="btn pri" type="submit" disabled={!name.trim() || !workspace || busy}>{busy ? 'Setting up…' : 'Start'}</button>
      </form>
    </div>
  );
}

/** A new workspace, from the workspace menu. */
export function NewWorkspaceModal({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const [name, setName] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!name.trim() || busy) return;
    setBusy(true); setErr('');
    try {
      const r = await post<{ slug: string }>('/api/workspaces', { name: name.trim() });
      toast({ title: `Created ${name.trim()}`, body: 'It starts with the built-in rule presets. Add a project to begin.' });
      invalidate(); onClose(); navigate(href.projects(r.slug));
    } catch (e) { setErr((e as ApiError).message); setBusy(false); }
  };
  return (
    <Modal title="New workspace" onClose={onClose}
      footer={<><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn pri" disabled={!name.trim() || busy} onClick={submit}>Create workspace</button></>}>
      <form onSubmit={e => { e.preventDefault(); void submit(); }}>
        <div className="field"><label htmlFor="nw-name">Name</label>
          <input id="nw-name" className="inp" autoFocus value={name} onChange={e => setName(e.target.value)} placeholder="Tidewater Tales" maxLength={80} /></div>
        <p className="dimmer" style={{ fontSize: 12.5, marginBottom: 0 }}>Each workspace has its own characters, styles, voices, rule presets and projects.</p>
        {err && <div className="flag" style={{ marginTop: 12 }}><Icon name="triangle-alert" sm /><div>{err}</div></div>}
      </form>
    </Modal>
  );
}
