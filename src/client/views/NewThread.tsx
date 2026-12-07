import { useState } from 'react';
import { useWs } from '../App';
import { Icon, Modal, useToast, type ThreadRowData } from '../components/ui';
import { ApiError, invalidate, post, useApi } from '../lib/api';
import { href, navigate } from '../lib/router';
import { THREAD_TYPES, THREAD_TYPE_LABEL, threadTypeComingSoon, type ThreadType } from '../../shared/domain';
import { keyName } from '../lib/platform';

/** Start a thread by hand. Most threads come from the coordinator; this is for when you know exactly what you want. */
export function NewThreadModal({ onClose, defaultProjectId }: { onClose: () => void; defaultProjectId?: string }) {
  const { ws } = useWs();
  const toast = useToast();
  const [projectId, setProjectId] = useState(defaultProjectId || ws.projects[0]?.id || '');
  const [title, setTitle] = useState('');
  const [type, setType] = useState<ThreadType>('general');
  const [brief, setBrief] = useState('');
  const [deps, setDeps] = useState<string[]>([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const threads = useApi<ThreadRowData[]>(projectId ? `/api/projects/${projectId}/threads` : null);
  const project = ws.projects.find(p => p.id === projectId);
  const open = (threads.data || []).filter(t => t.status !== 'resolved');

  const submit = async () => {
    if (!title.trim() || !projectId) return;
    setBusy(true); setErr('');
    try {
      const r = await post<{ id: string; ref: string }>(`/api/projects/${projectId}/threads`, { title: title.trim(), type, brief, depends_on: deps });
      toast({ title: `Started ${r.ref}`, body: title.trim() });
      invalidate(); onClose(); navigate(href.thread(ws.slug, r.ref));
    } catch (e) { setErr((e as ApiError).message); } finally { setBusy(false); }
  };

  if (!ws.projects.length) return <Modal title="New thread" onClose={onClose}><p className="dim">Create a project first. Threads live inside projects.</p></Modal>;
  return (
    <Modal title="New thread" onClose={onClose} wide
      footer={<><span className="dimmer" style={{ fontSize: 12, marginRight: 'auto' }}>It starts queued. Press Run in the thread to do a pass.</span><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn pri" disabled={!title.trim() || busy} onClick={submit}>Start thread <span className="kbd">{keyName('Mod')} ↵</span></button></>}>
      <div onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); } }} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
          <div className="field"><label htmlFor="nt-proj">Project</label>
            <select id="nt-proj" className="inp" value={projectId} onChange={e => { setProjectId(e.target.value); setDeps([]); }}>{ws.projects.map(p => <option key={p.id} value={p.id}>{p.name} ({p.key})</option>)}</select></div>
          <div className="field"><label htmlFor="nt-type">Kind of work</label>
            <select id="nt-type" className="inp" value={type} onChange={e => setType(e.target.value as ThreadType)}>{THREAD_TYPES.map(t => <option key={t} value={t} disabled={threadTypeComingSoon(t)}>{THREAD_TYPE_LABEL[t]}{threadTypeComingSoon(t) ? ' (coming soon)' : ''}</option>)}</select></div>
        </div>
        <div className="field"><label htmlFor="nt-title">Title</label><input id="nt-title" className="inp" autoFocus value={title} onChange={e => setTitle(e.target.value)} placeholder="Keyframes for scene 4" /></div>
        <div className="field"><label htmlFor="nt-brief">Brief</label><textarea id="nt-brief" className="inp" value={brief} onChange={e => setBrief(e.target.value)} placeholder="What to make, what to read first, and what done looks like." style={{ minHeight: 96 }} /></div>
        {open.length > 0 && (
          <div className="field"><label>Waits on</label>
            <div className="gates" style={{ flexWrap: 'wrap', display: 'flex', gap: 6 }}>
              {open.map(t => {
                const on = deps.includes(t.ref);
                return <button key={t.id} type="button" className={`chip btnish${on ? ' on' : ''}`} aria-pressed={on} title={t.title} onClick={() => setDeps(d => on ? d.filter(x => x !== t.ref) : [...d, t.ref])}>{on && <Icon name="check" sm />}<span className="mono">{t.ref}</span></button>;
              })}
            </div>
          </div>
        )}
        {project && <div className="dimmer" style={{ fontSize: 12.5 }}>The thread reads {project.name}'s instructions and memory before it starts.</div>}
        {err && <div className="flag"><Icon name="triangle-alert" sm /><div>{err}</div></div>}
      </div>
    </Modal>
  );
}
