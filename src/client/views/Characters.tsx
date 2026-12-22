import { useState } from 'react';
import { useWs } from '../App';
import { DepictionBadge, Empty, ErrorBox, Header, Icon, Loading, Modal, useToast } from '../components/ui';
import { ApiError, invalidate, patch, post, useApi } from '../lib/api';
import { rel } from '../lib/format';
import { Link, href } from '../lib/router';
import { DEPICTIONS, DEPICTION_LABEL, type Depiction } from '../../shared/domain';
import type { RuleSet } from '../../shared/rules';

interface Character {
  id: string; slug: string; name: string; name_native: string; role: string; visual_description: string; wardrobe: string[]; depiction: Depiction;
  depiction_rules: string[]; token: string | null; palette: string[]; voice_ids: Record<string, string>; do_not_change: string[]; updated_at: string;
  projects: { id: string; key: string; name: string; color: string }[]; shot_count: number;
}

const DEP_ICON: Record<Depiction, string> = { full: 'user-round', no_face: 'user-round', light_only: 'sun', silhouette: 'user-round', offscreen: 'eye-off' };

/** A plain stand-in for the reference sheet: the character's palette and depiction, never a face. */
function Swatch({ c }: { c: Character }) {
  const [a, b] = [c.palette[0] || '#3a3a46', c.palette[1] || '#8a8a9a'];
  return (
    <div className="art" style={{ background: `linear-gradient(135deg, ${a}, ${b})`, display: 'grid', placeItems: 'center', color: 'rgba(255,255,255,.75)' }}>
      <span style={{ transform: 'scale(2.2)', display: 'inline-flex' }} aria-hidden="true"><Icon name={DEP_ICON[c.depiction]} /></span>
    </div>
  );
}

export function CharactersView() {
  const { ws } = useWs();
  const { data, error } = useApi<Character[]>(`/api/workspaces/${ws.slug}/characters`);
  const presets = useApi<{ is_default: boolean; rules: RuleSet }[]>(`/api/workspaces/${ws.slug}/presets`);
  const startAs = presets.data?.find(p => p.is_default)?.rules.depiction_default ?? 'full';
  const [edit, setEdit] = useState<Character | 'new' | null>(null);
  return (
    <>
      <Header crumbs={['Characters']} right={ws.role !== 'viewer' && <button className="btn sm" onClick={() => setEdit('new')}><Icon name="plus" sm />New character</button>} />
      <div className="subbar"><span className="dimmer" style={{ fontSize: 12.5 }}>Shared across every project in {ws.name}. Depiction is set per character and every thread follows it.</span></div>
      <div className="body">
        {error ? <ErrorBox error={error} /> : !data ? <Loading /> : !data.length ? <Empty>No characters yet.</Empty> : (
          <div className="cgrid">
            {data.map(c => (
              <div className="ccard" key={c.id} data-nav="" onClick={() => setEdit(c)} role="button" tabIndex={0} onKeyDown={e => { if (e.key === 'Enter') setEdit(c); }}>
                <Swatch c={c} />
                <div className="in">
                  <div className="nm">{c.name}{c.name_native && <span className="ar">{c.name_native}</span>}</div>
                  <div className="meta"><span>{c.role}</span>{c.token && <span className="mono">{c.token}</span>}<DepictionBadge depiction={c.depiction} /></div>
                  <div className="dim" style={{ fontSize: 12.5, lineHeight: 1.45 }}>{c.visual_description}</div>
                  <div className="meta">{c.projects.map(p => <Link key={p.id} className="chip btnish" to={href.project(ws.slug, p.key)} onClick={e => e.stopPropagation()}><span className="pdot" style={{ background: p.color }} />{p.key}</Link>)}<span>{c.shot_count} shots</span><span className="grow" /><span>{rel(c.updated_at)}</span></div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      {edit && <CharacterModal c={edit === 'new' ? null : edit} startAs={startAs} onClose={() => setEdit(null)} />}
    </>
  );
}

function CharacterModal({ c, startAs, onClose }: { c: Character | null; startAs: Depiction; onClose: () => void }) {
  const { ws } = useWs();
  const toast = useToast();
  const [f, setF] = useState({
    name: c?.name || '', name_native: c?.name_native || '', role: c?.role || '', visual_description: c?.visual_description || '',
    depiction: c?.depiction || startAs, token: c?.token || '', depiction_rules: (c?.depiction_rules || []).join('\n'), do_not_change: (c?.do_not_change || []).join('\n'),
  });
  const [err, setErr] = useState('');
  const lines = (s: string) => s.split('\n').map(x => x.trim()).filter(Boolean);
  const canEdit = ws.role !== 'viewer';
  const save = async () => {
    const body = { name: f.name.trim(), name_native: f.name_native, role: f.role, visual_description: f.visual_description, depiction: f.depiction, token: f.token.trim() || null, depiction_rules: lines(f.depiction_rules), do_not_change: lines(f.do_not_change) };
    try {
      if (c) await patch(`/api/characters/${c.id}`, body); else await post(`/api/workspaces/${ws.slug}/characters`, body);
      toast({ title: c ? `Saved ${body.name}` : `Added ${body.name}`, body: 'Threads read the new sheet from their next step.' }); invalidate(); onClose();
    } catch (e) { setErr((e as ApiError).message); }
  };
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF(x => ({ ...x, [k]: e.target.value }));
  return (
    <Modal title={c ? c.name : 'New character'} onClose={onClose} wide
      footer={canEdit ? <><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn pri" disabled={!f.name.trim()} onClick={save}>Save</button></> : undefined}>
      <fieldset disabled={!canEdit} style={{ border: 0, padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
          <div className="field"><label htmlFor="ch-name">Name</label><input id="ch-name" className="inp" autoFocus value={f.name} onChange={set('name')} /></div>
          <div className="field"><label htmlFor="ch-native">Name in the source language</label><input id="ch-native" className="inp" dir="auto" value={f.name_native} onChange={set('name_native')} /></div>
          <div className="field"><label htmlFor="ch-role">Role</label><input id="ch-role" className="inp" value={f.role} onChange={set('role')} placeholder="Lead, narrator, companion…" /></div>
          <div className="field"><label htmlFor="ch-token">Reference token</label><input id="ch-token" className="inp mono" value={f.token} onChange={set('token')} placeholder="@name_ref" /></div>
        </div>
        <div className="field"><label htmlFor="ch-dep">Depiction</label>
          <div className="seg" role="radiogroup" aria-label="Depiction" id="ch-dep" style={{ flexWrap: 'wrap' }}>{DEPICTIONS.map(d => <button key={d} type="button" role="radio" aria-checked={f.depiction === d} className={f.depiction === d ? 'on' : ''} onClick={() => setF(x => ({ ...x, depiction: d }))}>{DEPICTION_LABEL[d]}</button>)}</div>
          <small className="dimmer" style={{ fontSize: 12 }}>Image and video jobs for this character follow this setting. The workspace's default preset sets what a new character starts with.</small></div>
        <div className="field"><label htmlFor="ch-vis">Look</label><textarea id="ch-vis" className="inp" value={f.visual_description} onChange={set('visual_description')} /></div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
          <div className="field"><label htmlFor="ch-rules">Depiction rules, one per line</label><textarea id="ch-rules" className="inp" value={f.depiction_rules} onChange={set('depiction_rules')} /></div>
          <div className="field"><label htmlFor="ch-dnc">Never change, one per line</label><textarea id="ch-dnc" className="inp" value={f.do_not_change} onChange={set('do_not_change')} /></div>
        </div>
      </fieldset>
      {err && <div className="flag" style={{ marginTop: 12 }}><Icon name="triangle-alert" sm /><div>{err}</div></div>}
    </Modal>
  );
}
