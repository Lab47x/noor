// The rule settings, used by a preset on the Rules page and by a project's Rules tab. Every rule here is set by the
// people who use Noor: written rules in their own words, then the settings Noor holds a project to.
import { useState, type ReactNode } from 'react';
import { DEPICTIONS, DEPICTION_LABEL, type Depiction } from '../../shared/domain';
import {
  GATES, GATE_LABEL, MAX_CUSTOM_RULES, MAX_RULE_LENGTH, MUSIC_LABEL, MUSIC_SETTINGS, RECITATION_LABEL, RECITATION_SETTINGS, type Gate, type RuleSet,
} from '../../shared/rules';
import { Icon } from './ui';

export type SetRule = <K extends keyof RuleSet>(key: K, value: RuleSet[K]) => void;

function Choice<T extends string | boolean>({ label, value, options, onPick }: { label: string; value: T; options: readonly (readonly [T, string])[]; onPick: (v: T) => void }) {
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map(([v, l]) => <button key={String(v)} type="button" role="radio" aria-checked={value === v} className={value === v ? 'on' : ''} onClick={() => { if (v !== value) onPick(v); }}>{l}</button>)}
    </div>
  );
}
const ON_OFF = [[true, 'On'], [false, 'Off']] as const;

function Row({ icon, title, badge, note, children }: { icon: string; title: string; badge?: ReactNode; note: ReactNode; children?: ReactNode }) {
  return <div className="setrow"><div className="grow"><b><Icon name={icon} sm />{title} {badge}</b><small>{note}</small></div>{children}</div>;
}

/** Rules in people's own words: add, edit in place, remove. */
function WrittenRules({ rules, canEdit, badge, onChange }: { rules: string[]; canEdit: boolean; badge?: ReactNode; onChange: (r: string[]) => void }) {
  const [draft, setDraft] = useState('');
  const [edit, setEdit] = useState<{ i: number; text: string } | null>(null);
  const full = rules.length >= MAX_CUSTOM_RULES;
  const add = () => {
    const t = draft.trim();
    if (!t || full) return;
    if (!rules.includes(t)) onChange([...rules, t]);
    setDraft('');
  };
  const saveEdit = () => {
    if (!edit) return;
    const t = edit.text.trim();
    setEdit(null);
    if (t && t !== rules[edit.i]) onChange([...new Set(rules.map((r, i) => (i === edit.i ? t : r)))]);
  };
  return (
    <div className="setrow written">
      <div className="grow"><b><Icon name="list-checks" sm />Your rules {badge}</b>
        <small>In your own words. The coordinator, the writing agents and every picture follow them.</small></div>
      {rules.length > 0 && (
        <ul className="wr-list" aria-label="Your rules">
          {rules.map((r, i) => (
            <li key={r}>
              {edit?.i === i ? (
                <form className="wr-form" onSubmit={e => { e.preventDefault(); saveEdit(); }}>
                  <input className="inp" autoFocus aria-label="Edit the rule" maxLength={MAX_RULE_LENGTH} value={edit.text} onChange={e => setEdit({ i, text: e.target.value })}
                    onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setEdit(null); } }} />
                  <button className="btn" type="submit" disabled={!edit.text.trim()}>Save</button>
                  <button className="btn ghost" type="button" onClick={() => setEdit(null)}>Cancel</button>
                </form>
              ) : <>
                <span className="wr-text" dir="auto">{r}</span>
                {canEdit && <span className="wr-acts">
                  <button className="ib sm" type="button" aria-label={`Edit rule: ${r}`} data-tip="Edit" onClick={() => setEdit({ i, text: r })}><Icon name="square-pen" sm /></button>
                  <button className="ib sm" type="button" aria-label={`Remove rule: ${r}`} data-tip="Remove" onClick={() => onChange(rules.filter((_, j) => j !== i))}><Icon name="x" sm /></button>
                </span>}
              </>}
            </li>
          ))}
        </ul>
      )}
      {!canEdit && !rules.length && <span className="dimmer" style={{ fontSize: 12.5 }}>No written rules.</span>}
      {canEdit && (
        <form className="wr-form" onSubmit={e => { e.preventDefault(); add(); }}>
          <input className="inp" aria-label="Add a rule" maxLength={MAX_RULE_LENGTH} disabled={full} value={draft} onChange={e => setDraft(e.target.value)}
            placeholder={full ? `Up to ${MAX_CUSTOM_RULES} rules` : 'Write a rule, for example: The lighthouse is always seen from the sea'} />
          <button className="btn" type="submit" disabled={!draft.trim() || full}>Add rule</button>
        </form>
      )}
    </div>
  );
}

export function RuleFields({ rules: r, set, canEdit, badge, depiction, gateNote, slots = {} }: {
  rules: RuleSet; set: SetRule; canEdit: boolean;
  /** Shown after a rule's name, such as a project's Override badge. */
  badge?: (k: keyof RuleSet) => ReactNode;
  /** Replaces the choice of what new characters start with (a project links to its characters instead). */
  depiction?: ReactNode;
  /** Shown when pointing at a gate, such as who answered it in a project. */
  gateNote?: (g: Gate) => string | undefined;
  /** Extra rows under Music and Recitation. */
  slots?: { music?: ReactNode; recitation?: ReactNode };
}) {
  const [approver, setApprover] = useState('');
  const sr = r.source_review;
  const b = (k: keyof RuleSet) => badge?.(k);
  const addApprover = () => {
    const a = approver.trim();
    if (a && !sr.approvers.includes(a)) set('source_review', { ...sr, approvers: [...sr.approvers, a] });
    setApprover('');
  };
  return (
    <>
      <WrittenRules rules={r.custom} canEdit={canEdit} badge={b('custom')} onChange={v => set('custom', v)} />
      {depiction ?? (
        <Row icon="users" title="Depiction" note="How a new character starts. You can change it on each character.">
          <select className="inp" aria-label="Depiction of new characters" value={r.depiction_default} onChange={e => set('depiction_default', e.target.value as Depiction)}>
            {DEPICTIONS.map(d => <option key={d} value={d}>{DEPICTION_LABEL[d]}</option>)}</select>
        </Row>
      )}
      <Row icon="music" title="Music" badge={b('music')} note={r.music === 'none' ? 'No music. Voice and ambience only.' : r.music === 'imported' ? 'Only tracks you import. Nothing is generated.' : 'The Composer may generate music.'}>
        <Choice label="Music setting" value={r.music} options={MUSIC_SETTINGS.map(v => [v, MUSIC_LABEL[v]] as const)} onPick={v => set('music', v)} />
      </Row>
      {slots.music}
      <Row icon="mic" title="Recitation" badge={b('recitation')} note={r.recitation === 'recorded' ? 'Never voiced by AI. A line without a recording holds the render.' : 'A line can be voiced by AI, recorded in Noor or uploaded.'}>
        <Choice label="Recitation" value={r.recitation} options={RECITATION_SETTINGS.map(v => [v, RECITATION_LABEL[v]] as const)} onPick={v => set('recitation', v)} />
      </Row>
      {slots.recitation}
      <Row icon="volume-2" title="Silence around recitation" badge={b('recitation_quiet')} note={r.recitation_quiet ? 'Ambience, effects and music stop while a recitation plays.' : 'Ambience and music dip under recitation, as they do under any voice.'}>
        <Choice label="Silence around recitation" value={r.recitation_quiet} options={ON_OFF} onPick={v => set('recitation_quiet', v)} />
      </Row>
      <Row icon="book-open" title="Source review" badge={b('source_review')}
        note={sr.enabled ? `On. ${sr.approvers.length ? sr.approvers.join(' and ') : 'Nobody yet'} ${sr.approvers.length === 1 ? 'approves' : 'approve'} the sources a script rests on.` : 'Off. Sources need nobody\'s approval.'}>
        <Choice label="Source review" value={sr.enabled} options={ON_OFF} onPick={v => set('source_review', { ...sr, enabled: v })} />
      </Row>
      {sr.enabled && (
        <div className="setrow sub"><div className="grow" style={{ display: 'flex', flexDirection: 'row', gap: 6, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-start' }}>
          <span className="dimmer" style={{ fontSize: 12.5 }}>Approvers</span>
          {sr.approvers.map(a => <span className="chip" key={a}>{a}<button className="ib sm" type="button" aria-label={`Remove ${a}`} onClick={() => set('source_review', { ...sr, approvers: sr.approvers.filter(x => x !== a) })}><Icon name="x" sm /></button></span>)}
        </div>
          <form style={{ display: 'flex', gap: 6 }} onSubmit={e => { e.preventDefault(); addApprover(); }}>
            <input className="inp" style={{ width: 180 }} maxLength={80} placeholder="Name and role" aria-label="Add an approver" value={approver} onChange={e => setApprover(e.target.value)} /><button className="btn" type="submit" disabled={!approver.trim()}>Add</button></form></div>
      )}
      <Row icon="check" title="Approval gates" badge={b('gates')} note="A person approves before work moves past each gate that is on.">
        <div className="gates">{GATES.map(g => {
          const on = r.gates.includes(g), dis = g === 'sources' && !sr.enabled;
          return <button key={g} type="button" className={`chip btnish${on && !dis ? ' on' : ''}`} aria-pressed={on && !dis} disabled={dis} title={dis ? 'Turn on source review first' : gateNote?.(g)}
            onClick={() => set('gates', on ? r.gates.filter(x => x !== g) : GATES.filter(x => x === g || r.gates.includes(x)))}>{on && !dis && <Icon name="check" sm />}{GATE_LABEL[g]}</button>;
        })}</div>
      </Row>
      <Row icon="audio-lines" title="Narration only" badge={b('narration_only')} note={r.narration_only ? 'A narrator tells everything. Nobody speaks on screen.' : 'Characters may speak their own lines.'}>
        <Choice label="Narration only" value={r.narration_only} options={ON_OFF} onPick={v => set('narration_only', v)} />
      </Row>
      <Row icon="user-round" title="Lip sync" badge={b('lip_sync')} note={r.lip_sync ? 'Speaking characters get lip sync in animation.' : 'No lip sync.'}>
        <Choice label="Lip sync" value={r.lip_sync} options={ON_OFF} onPick={v => set('lip_sync', v)} />
      </Row>
    </>
  );
}
