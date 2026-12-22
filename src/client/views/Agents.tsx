import { useState } from 'react';
import { useWs } from '../App';
import { AgentAvatar, Empty, ErrorBox, Header, Icon, Loading, Modal } from '../components/ui';
import { useApi } from '../lib/api';
import { usd } from '../lib/format';
import { Link, href } from '../lib/router';
import { COMING_SOON, THREAD_TYPE_LABEL, VIDEO_COMING_SOON, threadTypeComingSoon, type ThreadType } from '../../shared/domain';

interface Agent {
  id: string; slug: string; name: string; abbrev: string; color: string; thread_type: ThreadType | null; description: string; system_prompt: string;
  model: string; tools: string[]; skills: string[]; memory_access: string; default_budget_usd: number | null; platform: boolean; runs: number; working: number;
}

export function AgentsView() {
  const { ws } = useWs();
  const { data, error } = useApi<Agent[]>(`/api/workspaces/${ws.slug}/agents`);
  const providers = useApi<{ providers: { capability: string; provider: string; model: string; stub: boolean; coming_soon?: boolean }[] }>(`/api/providers?ws=${ws.slug}`);
  const [open, setOpen] = useState<Agent | null>(null);
  const stubs = (providers.data?.providers || []).filter(p => p.stub && !p.coming_soon);
  return (
    <>
      <Header crumbs={['Agents']} />
      {stubs.length > 0 && <div className="subbar"><Icon name="triangle-alert" sm /><span className="dim" style={{ fontSize: 12.5 }}>Placeholders for {stubs.map(s => s.capability).join(', ')}. Agents run end to end with placeholder media until keys are added in <Link to={href.page(ws.slug, 'settings/media')}>Settings, Media providers</Link>.</span></div>}
      <div className="body">
        {error ? <ErrorBox error={error} /> : !data ? <Loading /> : !data.length ? <Empty>No agents.</Empty> : (
          <table className="tbl">
            <thead><tr><th>Agent</th><th>Handles</th><th className="hide-sm">Model</th><th className="hide-sm">Memory</th><th>Runs</th><th style={{ textAlign: 'right' }}>Budget a thread</th></tr></thead>
            <tbody>
              {data.map(a => (
                <tr key={a.id} className="r" data-nav="" onClick={() => setOpen(a)}>
                  <td><span className="pn"><AgentAvatar abbrev={a.abbrev} color={a.color} name={a.name} />{a.name}{!a.platform && <span className="chip">Custom</span>}{a.thread_type && threadTypeComingSoon(a.thread_type) && <span className="soon" title={VIDEO_COMING_SOON}>{COMING_SOON}</span>}</span></td>
                  <td className="dim">{a.thread_type ? THREAD_TYPE_LABEL[a.thread_type] : 'The project chat'}</td>
                  <td className="dim mono hide-sm" style={{ fontSize: 12 }}>{a.model}</td>
                  <td className="dim hide-sm">{a.memory_access === 'read_write' ? 'Reads and writes (after approval)' : a.memory_access === 'read' ? 'Reads' : 'None'}</td>
                  <td className="dim">{a.working ? `${a.working} working · ` : ''}{a.runs}</td>
                  <td className="num dim">{a.default_budget_usd === null ? 'No limit' : usd(a.default_budget_usd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {open && (
        <Modal title={<span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}><AgentAvatar abbrev={open.abbrev} color={open.color} name={open.name} lg />{open.name}</span>} onClose={() => setOpen(null)} wide>
          <p style={{ marginTop: 0 }}>{open.description}</p>
          {open.thread_type && threadTypeComingSoon(open.thread_type) && <div className="flag" style={{ marginBottom: 12 }}><Icon name="clapperboard" sm /><div>{VIDEO_COMING_SOON}</div></div>}
          <div className="prop-row"><span className="chip mono">{open.model}</span>{open.thread_type && <span className="chip">{THREAD_TYPE_LABEL[open.thread_type]}</span>}<span className="chip">{open.default_budget_usd === null ? 'No budget of its own' : `Budget ${usd(open.default_budget_usd)} a thread`}</span></div>
          <h2 className="t2" style={{ fontSize: 13 }}>Instructions</h2>
          <div className="outdoc"><pre style={{ whiteSpace: 'pre-wrap', fontSize: 13 }}>{open.system_prompt}</pre></div>
          <h2 className="t2" style={{ fontSize: 13 }}>Tools</h2>
          <div className="prop-row">{open.tools.length ? open.tools.map(t => <span key={t} className="chip mono">{t}</span>) : <span className="dimmer">None</span>}</div>
          <p className="dimmer" style={{ fontSize: 12.5, marginBottom: 0 }}>Every agent's media jobs go through the same rules: the project's preset and overrides, and the fixed rule that AI never generates Quran recitation.</p>
        </Modal>
      )}
    </>
  );
}
