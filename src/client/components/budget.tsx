// Budgets on screen: the meter, the dialog that changes one, and the links to what a plan has left.
import { useState } from 'react';
import { ApiError, invalidate } from '../lib/api';
import { usd } from '../lib/format';
import { MAX_BUDGET_USD, money } from '../../shared/budget';
import { Icon, Modal } from './ui';

/** Where the person sees and limits what a plan does for them. Noor links there (OpenAI asks apps to). */
export const PLAN_USAGE: Record<string, { name: string; url: string }> = {
  claude_code: { name: 'Claude plan', url: 'https://claude.ai/settings/usage' },
  chatgpt: { name: 'ChatGPT plan', url: 'https://chatgpt.com/settings/usage' },
};

export function PlanUsageLink({ id }: { id: string }) {
  const p = PLAN_USAGE[id];
  if (!p) return null;
  return <span className="plan-use">Using {p.name}<a href={p.url} target="_blank" rel="noreferrer">Manage usage<Icon name="external-link" sm /></a></span>;
}

export type BudgetLevel = 'ok' | 'near' | 'over';
/** How close spending is to a limit: near from 80%, over once nothing is left. */
export function budgetLevel(spent: number, limit: number | null): BudgetLevel {
  if (limit === null || (limit === 0 && spent === 0)) return 'ok';
  return spent >= limit ? 'over' : spent >= limit * 0.8 ? 'near' : 'ok';
}

export function BudgetBar({ spent, limit, label }: { spent: number; limit: number | null; label: string }) {
  if (!limit) return null;
  const pct = Math.min(100, Math.round(spent / limit * 100));
  return <span className={`bbar ${budgetLevel(spent, limit)}`} role="img" aria-label={`${label}: ${pct}% used`}><i style={{ width: `${pct}%` }} /></span>;
}

/** "$3.10 of $25", "$3.10, no limit" or "$0, plans only". */
export const spentOf = (spent: number, limit: number | null) => limit === null ? `${usd(spent)}, no limit` : `${usd(spent)} of ${usd(limit)}`;

type Choice = 'limit' | 'none' | 'zero';

export interface BudgetTarget {
  /** "The Lighthouse Keeper", in the title. */
  name: string;
  /** What the limit covers, in a sentence. */
  covers: string;
  /** What "no limit" means here. */
  noLimit: string;
  value: number | null;
  spent: number;
  save: (usd: number | null) => Promise<unknown>;
  /** The button, when saving does more than save. */
  action?: string;
}

/** Changes one budget: an amount, no limit, or nothing beyond plans. */
export function BudgetModal({ t, onClose }: { t: BudgetTarget; onClose: () => void }) {
  const [choice, setChoice] = useState<Choice>(t.value === null ? 'none' : t.value === 0 ? 'zero' : 'limit');
  const [amount, setAmount] = useState(t.value ? String(t.value) : '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const n = Number(amount);
  const ok = choice !== 'limit' || (amount.trim() !== '' && Number.isFinite(n) && n > 0 && n <= MAX_BUDGET_USD);
  const save = async () => {
    setBusy(true); setErr('');
    try { await t.save(choice === 'none' ? null : choice === 'zero' ? 0 : Math.round(n * 100) / 100); invalidate(); onClose(); }
    catch (e) { setErr((e as ApiError).message); setBusy(false); }
  };
  const option = (id: Choice, title: string, text: string, extra?: React.ReactNode) => (
    <label className={`choice${choice === id ? ' on' : ''}`}>
      <input type="radio" name="budget" value={id} checked={choice === id} onChange={() => setChoice(id)} />
      <span><b>{title}</b><small>{text}</small>{extra}</span>
    </label>
  );
  return (
    <Modal title={`Budget for ${t.name}`} onClose={onClose}
      footer={<><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn pri" form="budget-form" disabled={!ok || busy}>{t.action ?? 'Save'}</button></>}>
      <form id="budget-form" onSubmit={e => { e.preventDefault(); if (ok && !busy) void save(); }}>
        <p className="dim" style={{ marginTop: 0 }}>{t.covers} {money(t.spent)} is spent so far.</p>
        <fieldset className="choices"><legend className="sr">Budget</legend>
          {option('limit', 'Up to an amount', 'Noor stops before a job that would pass it, and asks you.', choice === 'limit' && (
            <span className="amount"><label htmlFor="budget-amount">US dollars</label>
              <input id="budget-amount" className="inp" type="number" inputMode="decimal" min={0.01} max={MAX_BUDGET_USD} step="any" autoFocus value={amount} onChange={e => setAmount(e.target.value)} /></span>
          ))}
          {option('none', 'No limit', t.noLimit)}
          {option('zero', 'Spend nothing', 'Only work your Claude or ChatGPT plan covers, and free placeholders.')}
        </fieldset>
        {choice === 'limit' && ok && n <= t.spent && <p className="budget-warn"><Icon name="triangle-alert" sm />That is not more than what is spent already, so paid work stays stopped.</p>}
        {err && <div className="flag" style={{ marginTop: 12 }}><Icon name="triangle-alert" sm /><div>{err}</div></div>}
      </form>
    </Modal>
  );
}
