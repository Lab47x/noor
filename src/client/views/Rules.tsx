import { useWs } from '../App';
import { DepictionBadge, Empty, ErrorBox, Header, Icon, Loading } from '../components/ui';
import { useApi } from '../lib/api';
import { Link, href } from '../lib/router';
import { GATE_LABEL, MUSIC_LABEL, type RuleOverrides, type RuleSet } from '../../shared/rules';

interface Preset { id: string; slug: string; name: string; description: string; rules: RuleSet; is_default: boolean; projects: { id: string; key: string; name: string; color: string; overrides: RuleOverrides }[] }

/** Workspace rule presets, which projects use them, and the one rule that is not a setting. */
export function RulesView() {
  const { ws } = useWs();
  const { data, error } = useApi<Preset[]>(`/api/workspaces/${ws.slug}/presets`);
  return (
    <>
      <Header crumbs={['Rules']} />
      <div className="body">
        <div style={{ padding: '24px clamp(16px,3.5vw,48px) 60px', maxWidth: 1100 }}>
          <div className="platform-rule">
            <Icon name="lock" />
            <div><b>Platform rule: AI never generates Quran recitation</b>
              <p>This is not a setting. Recitation lines take only a recording a person makes in Noor or imports with a credit. Agents may notice a missing recording and ask for it. The job layer and the database refuse any generated recitation, and a missing recording blocks the render.</p></div>
          </div>
          <p className="dim" style={{ marginTop: 0 }}>Everything else is a choice. Each project picks a preset and can override music, source review, gates, narration and lip sync. Depiction is set per character.</p>
          {error ? <ErrorBox error={error} /> : !data ? <Loading /> : !data.length ? <Empty>No presets in this workspace.</Empty> : (
            <div className="presets">
              {data.map(p => (
                <div className="preset" key={p.id}>
                  <div className="ph"><b>{p.name}</b>{p.is_default && <span className="chip" style={{ marginLeft: 8 }}>Default</span>}<p>{p.description}</p></div>
                  <div className="pr"><span>Depiction</span><div><DepictionBadge depiction={p.rules.depiction_default} showFull /><span className="dimmer" style={{ fontSize: 12 }}>for new characters</span>{p.rules.depiction_notes.map(n => <span key={n} className="dim" style={{ width: '100%' }}>{n}</span>)}</div></div>
                  <div className="pr"><span>Music</span><div>{MUSIC_LABEL[p.rules.music]}</div></div>
                  <div className="pr"><span>Source review</span><div>{p.rules.source_review.enabled ? `On · ${p.rules.source_review.approvers.join(', ') || 'no approvers yet'}` : 'Off'}</div></div>
                  <div className="pr"><span>Gates</span><div>{p.rules.gates.length ? p.rules.gates.map(g => <span key={g} className="chip">{GATE_LABEL[g]}</span>) : 'None'}</div></div>
                  <div className="pr"><span>Voices</span><div>{p.rules.narration_only ? 'Narration only' : 'Characters speak'}{p.rules.lip_sync ? ' · lip sync' : ''}</div></div>
                  <div className="pr"><span>Recitation</span><div><Icon name="lock" sm />Recordings only</div></div>
                  <div className="pf">{p.projects.length ? <>Used by {p.projects.map(x => <Link key={x.id} className="chip btnish" to={href.project(ws.slug, x.key, 'rules')}><span className="pdot" style={{ background: x.color }} />{x.name}{Object.keys(x.overrides || {}).length ? ` · ${Object.keys(x.overrides).length} override${Object.keys(x.overrides).length === 1 ? '' : 's'}` : ''}</Link>)}</> : 'No project uses this preset yet.'}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
