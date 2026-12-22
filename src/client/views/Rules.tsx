import { useState } from 'react';
import { useWs } from '../App';
import { RuleFields } from '../components/RuleFields';
import { Empty, ErrorBox, Header, Icon, Loading, Modal, useToast } from '../components/ui';
import { ApiError, del, invalidate, patch, post, useApi, useSaved } from '../lib/api';
import { Link, href } from '../lib/router';
import { rulesInBrief, type RuleOverrides, type RuleSet } from '../../shared/rules';

interface Preset { id: string; slug: string; name: string; description: string; rules: RuleSet; is_default: boolean; projects: { id: string; key: string; name: string; color: string; overrides: RuleOverrides }[] }
type Dialog = { kind: 'new' } | { kind: 'rename' | 'delete'; preset: Preset };

/** The workspace's rules: presets its people write, and the projects that follow them. Noor adds none of its own. */
export function RulesView() {
  const { ws } = useWs();
  const { data, error } = useApi<Preset[]>(`/api/workspaces/${ws.slug}/presets`);
  // The default preset is open until someone opens or closes another.
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const canEdit = ws.role === 'owner' || ws.role === 'admin';
  return (
    <>
      <Header crumbs={['Rules']} right={canEdit && <button className="btn sm" onClick={() => setDialog({ kind: 'new' })}><Icon name="plus" sm />New preset</button>} />
      <div className="body">
        <div style={{ padding: '24px clamp(16px,3.5vw,48px) 60px', maxWidth: 900 }}>
          <p className="dim" style={{ marginTop: 0 }}>Noor has no rules of its own. Set yours here: a preset is a set of rules that projects follow, and a project can change any of them for itself.{canEdit ? '' : ' Workspace admins can edit presets.'}</p>
          {error ? <ErrorBox error={error} /> : !data ? <Loading /> : !data.length ? <Empty>No presets in this workspace.</Empty> : data.map((p, i) => {
            const isOpen = open[p.id] ?? i === 0;
            return <PresetCard key={p.id} p={p} open={isOpen} canEdit={canEdit} only={data.length === 1} onToggle={() => setOpen(o => ({ ...o, [p.id]: !isOpen }))} onDialog={kind => setDialog({ kind, preset: p })} />;
          })}
        </div>
      </div>
      {dialog?.kind === 'new' && <PresetModal presets={data ?? []} onClose={() => setDialog(null)} onMade={id => setOpen(o => ({ ...o, [id]: true }))} />}
      {dialog?.kind === 'rename' && <PresetModal preset={dialog.preset} presets={[]} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'delete' && <DeletePreset p={dialog.preset} onClose={() => setDialog(null)} />}
    </>
  );
}

function PresetCard({ p, open, canEdit, only, onToggle, onDialog }: { p: Preset; open: boolean; canEdit: boolean; only: boolean; onToggle: () => void; onDialog: (k: 'rename' | 'delete') => void }) {
  const { ws } = useWs();
  const toast = useToast();
  const failed = (e: ApiError) => toast({ title: 'Rules not changed', body: e.message, kind: 'error' });
  const [rules, setRules] = useSaved(p.rules, v => patch(`/api/presets/${p.id}`, { rules: v }), failed);
  const brief = rulesInBrief(rules);
  const makeDefault = async () => {
    try { await patch(`/api/presets/${p.id}`, { is_default: true }); invalidate(); toast({ title: `${p.name} is the default`, body: 'New projects start with it.' }); }
    catch (e) { failed(e as ApiError); }
  };
  return (
    <section className="ruleset" aria-label={p.name}>
      <button className="rs-h" aria-expanded={open} onClick={onToggle}>
        <Icon name={open ? 'chevron-down' : 'chevron-right'} sm />
        <span className="grow"><b>{p.name}{p.is_default && <span className="chip">Default</span>}</b>
          {p.description && <small>{p.description}</small>}
          <small>{brief.length ? brief.join(' · ') : 'No rules yet'}</small></span>
      </button>
      {open && <fieldset disabled={!canEdit}><RuleFields rules={rules} canEdit={canEdit} set={(k, v) => setRules({ ...rules, [k]: v })} /></fieldset>}
      <div className="rs-f">
        {p.projects.length ? <>Used by {p.projects.map(x => {
          const n = Object.keys(x.overrides || {}).length;
          return <Link key={x.id} className="chip btnish" to={href.project(ws.slug, x.key, 'rules')}><span className="pdot" style={{ background: x.color }} />{x.name}{n ? ` · ${n} override${n === 1 ? '' : 's'}` : ''}</Link>;
        })}</> : 'No project uses this preset yet.'}
        {canEdit && <span className="rs-acts">
          {!p.is_default && <button className="btn sm ghost" onClick={makeDefault}>Make default</button>}
          <button className="btn sm ghost" onClick={() => onDialog('rename')}>Rename</button>
          {!only && <button className="btn sm ghost" disabled={p.projects.length > 0} title={p.projects.length ? 'Move its projects to another preset first' : undefined} onClick={() => onDialog('delete')}>Delete</button>}
        </span>}
      </div>
    </section>
  );
}

/** Makes a preset, empty or as a copy, or renames one. */
function PresetModal({ preset, presets, onClose, onMade }: { preset?: Preset; presets: Preset[]; onClose: () => void; onMade?: (id: string) => void }) {
  const { ws } = useWs();
  const [f, setF] = useState({ name: preset?.name ?? '', description: preset?.description ?? '', from: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const save = async () => {
    setBusy(true); setErr('');
    const body = { name: f.name.trim(), description: f.description.trim() };
    try {
      if (preset) await patch(`/api/presets/${preset.id}`, body);
      else onMade?.((await post<{ id: string }>(`/api/workspaces/${ws.slug}/presets`, { ...body, rules: presets.find(p => p.id === f.from)?.rules })).id);
      invalidate(); onClose();
    } catch (e) { setErr((e as ApiError).message); setBusy(false); }
  };
  return (
    <Modal title={preset ? 'Rename preset' : 'New preset'} onClose={onClose}
      footer={<><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn pri" disabled={!f.name.trim() || busy} onClick={save}>{preset ? 'Save' : 'Create preset'}</button></>}>
      <form style={{ display: 'flex', flexDirection: 'column', gap: 12 }} onSubmit={e => { e.preventDefault(); if (f.name.trim() && !busy) save(); }}>
        <div className="field"><label htmlFor="pr-name">Name</label><input id="pr-name" className="inp" autoFocus maxLength={80} value={f.name} onChange={e => setF(x => ({ ...x, name: e.target.value }))} placeholder="Bedtime stories" /></div>
        <div className="field"><label htmlFor="pr-desc">What is it for? (optional)</label><input id="pr-desc" className="inp" maxLength={500} value={f.description} onChange={e => setF(x => ({ ...x, description: e.target.value }))} /></div>
        {!preset && <div className="field"><label htmlFor="pr-from">Start from</label><select id="pr-from" className="inp" value={f.from} onChange={e => setF(x => ({ ...x, from: e.target.value }))}>
          <option value="">No rules</option>{presets.map(p => <option key={p.id} value={p.id}>A copy of {p.name}</option>)}</select></div>}
        <button type="submit" hidden />
      </form>
      {err && <div className="flag" style={{ marginTop: 12 }}><Icon name="triangle-alert" sm /><div>{err}</div></div>}
    </Modal>
  );
}

function DeletePreset({ p, onClose }: { p: Preset; onClose: () => void }) {
  const toast = useToast();
  const [err, setErr] = useState('');
  const go = async () => {
    try { await del(`/api/presets/${p.id}`); invalidate(); onClose(); toast({ title: `Deleted ${p.name}` }); }
    catch (e) { setErr((e as ApiError).message); }
  };
  return (
    <Modal title={`Delete ${p.name}?`} onClose={onClose} footer={<><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn pri" onClick={go}>Delete preset</button></>}>
      <p className="dim" style={{ margin: 0 }}>Its rules are removed from this workspace. No project uses it.</p>
      {err && <div className="flag" style={{ marginTop: 12 }}><Icon name="triangle-alert" sm /><div>{err}</div></div>}
    </Modal>
  );
}
