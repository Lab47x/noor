import { useState } from 'react';
import { useWs } from '../App';
import { BudgetBar, BudgetModal, PLAN_USAGE, PlanUsageLink, budgetLevel, spentOf, type BudgetTarget } from '../components/budget';
import { ErrorBox, Header, Icon, Loading, ProjectMark, useToast } from '../components/ui';
import { ApiError, invalidate, patch, put, useApi } from '../lib/api';
import { usd } from '../lib/format';
import { Link, href } from '../lib/router';
import type { AccountsOverview } from '../../api/accounts';
import { PRICES_READ, money, type Billing, type BudgetView } from '../../shared/budget';
import type { Capability } from '../../shared/domain';

interface ProviderLine { capability: Capability; provider: string; label: string; stub: boolean; billing: Billing; paused: boolean; coming_soon: boolean }

/** The kinds of work, in the order a story is made. The first five always show; the others once they were used. */
const KINDS: [Capability, string][] = [
  ['llm', 'Writing and planning'], ['image', 'Pictures'], ['video', 'Animation and video'], ['speech', 'Narration'], ['sfx', 'Ambience and effects'],
  ['music', 'Music'], ['voice_design', 'Voice design'], ['align', 'Word timing'], ['transcribe', 'Transcripts'], ['render', 'Rendering'],
];
const ALWAYS = 5;

const WHO: Record<string, string> = {
  claude_code: 'Claude Code', chatgpt: 'ChatGPT', anthropic: 'your Anthropic key', openai: 'your OpenAI key', gemini: 'your Gemini key', elevenlabs: 'your ElevenLabs key', stub: 'sample data',
};
const who = (id: string) => WHO[id] ?? id;

/** Settings, Budget: what Noor may spend on the person's own accounts, and what their plans cover. */
export function BudgetPage({ tabs }: { tabs: React.ReactNode }) {
  const { ws } = useWs();
  const budget = useApi<BudgetView>(`/api/workspaces/${ws.slug}/budget`);
  const providers = useApi<{ providers: ProviderLine[] }>(`/api/providers?ws=${ws.slug}`);
  const accounts = useApi<AccountsOverview>('/api/accounts');
  const [edit, setEdit] = useState<BudgetTarget | null>(null);
  const b = budget.data;
  const admin = ws.role === 'owner' || ws.role === 'admin';
  return (
    <>
      <Header crumbs={['Settings']} mid={tabs} />
      <div className="body">
        <div className="settings" data-section="budget">
          <h1 className="t1">Budget</h1>
          <p className="dim lede">Noor never bills you. Work your Claude or ChatGPT plan covers does not count here. A budget is the most Noor may spend on your own API keys, and it stops before a job that would pass it.</p>
          {budget.error ? <ErrorBox error={budget.error} /> : !b ? <Loading /> : <>
            {accounts.data?.paused && <Paused data={accounts.data} />}
            <MonthCard b={b} onChange={admin ? () => setEdit({
              name: ws.name, value: b.month.limit_usd, spent: b.month.spent_usd,
              covers: `The most Noor may spend on your own keys each month, in all projects of ${ws.name}.`,
              noLimit: 'Only the budgets of projects and threads hold.',
              save: v => put(`/api/workspaces/${ws.slug}/budget`, { monthly_budget_usd: v }),
            }) : undefined} />

            <h2 className="acct-group">What each kind of work costs</h2>
            <section className="acct kinds" aria-label="What each kind of work costs">
              {KINDS.map(([cap, name], i) => {
                const covered = b.covered.filter(x => x.capability === cap), paid = b.paid.filter(x => x.capability === cap);
                if (i >= ALWAYS && !covered.length && !paid.length) return null;
                return <KindRow key={cap} cap={cap} name={name} now={providers.data?.providers.find(p => p.capability === cap)} covered={covered} paid={paid} month={b.month.name} />;
              })}
            </section>

            <h2 className="acct-group">When a plan is used up or signed out</h2>
            {accounts.data ? <PlanFallback data={accounts.data} /> : accounts.error ? <ErrorBox error={accounts.error} /> : <Loading />}

            <h2 className="acct-group">Projects</h2>
            {b.projects.length ? (
              <section className="acct kinds" aria-label="Project budgets">
                {b.projects.map(p => (
                  <div className="kind" key={p.id} data-project={p.key}>
                    <div className="grow">
                      <Link className="pn" to={href.project(ws.slug, p.key)}><ProjectMark color={p.color} mode={p.mode} />{p.name}</Link>
                      <p>{p.month_usd > 0 ? `${money(p.month_usd)} in ${b.month.name}` : `Nothing in ${b.month.name}`}</p>
                    </div>
                    <div className="kind-r"><span className="num">{spentOf(p.spent_usd, p.limit_usd)}</span><BudgetBar spent={p.spent_usd} limit={p.limit_usd} label={p.name} /></div>
                    {ws.role !== 'viewer' && <button className="btn sm" aria-label={`Change the budget of ${p.name}`} onClick={() => setEdit(projectBudget(p.id, p.name, p.limit_usd, p.spent_usd))}>Change</button>}
                  </div>
                ))}
              </section>
            ) : <p className="acct-note">No projects yet.</p>}

            <p className="acct-note budget-foot">Amounts are Noor's own count, from the prices each company listed in {PRICES_READ}. ElevenLabs is counted at its pay-as-you-go price, also when credits in your ElevenLabs plan cover it. The bill from each company is what you pay, and you can set a hard limit there too.</p>
          </>}
        </div>
      </div>
      {edit && <BudgetModal t={edit} onClose={() => setEdit(null)} />}
    </>
  );
}

/** What the dialog needs to change a project's budget. The project page uses it too. */
export const projectBudget = (id: string, name: string, value: number | null, spent: number): BudgetTarget => ({
  name, value, spent, covers: 'The most Noor may spend on your own keys for this project, from start to finish.',
  noLimit: 'The monthly budget still holds.', save: v => patch(`/api/projects/${id}`, { budget_usd: v }),
});

function MonthCard({ b, onChange }: { b: BudgetView; onChange?: () => void }) {
  const { limit_usd: limit, spent_usd: spent, held_usd: held, uncertain_usd: uncertain, name } = b.month;
  const level = budgetLevel(spent, limit);
  const notes = [
    limit === 0 ? 'Noor spends nothing on your keys. Only work your plans cover and free placeholders run.'
      : limit === null ? 'There is no monthly limit. Budgets of projects and threads still hold.'
        : level === 'over' ? `The budget is used up. Paid work waits until ${name} ends or you raise it. Work your plans cover goes on.`
          : level === 'near' ? 'Almost used up. Noor stops before a job that would pass it.' : null,
    held > 0 ? `${money(held)} of this is held for work in progress.` : null,
    uncertain > 0 ? `${money(uncertain)} of this is for work that failed but may have been charged.` : null,
  ].filter(Boolean);
  return (
    <section className={`acct month-budget ${level}`} aria-label={`Spending in ${name}`}>
      <div className="mb-h"><span className="mb-sum">{money(spent)}</span><span className="dim">{limit === null ? `spent in ${name}` : `of ${usd(limit)} in ${name}`}</span><span className="grow" />
        {onChange && <button className="btn sm" onClick={onChange}>Change</button>}</div>
      <BudgetBar spent={spent} limit={limit} label={`Budget for ${name}`} />
      {notes.length > 0 && <p className="acct-note">{notes.join(' ')}</p>}
    </section>
  );
}

function KindRow({ cap, name, now, covered, paid, month }: { cap: Capability; name: string; now?: ProviderLine; covered: BudgetView['covered']; paid: BudgetView['paid']; month: string }) {
  const tag = !now ? null : now.coming_soon ? <span className="soon">Coming soon</span>
    : now.paused ? <span className="nr-pill nr-pill--input">Paused</span>
      : now.billing === 'plan' ? <span className="nr-pill nr-pill--done">Covered by your plan</span>
        : now.billing === 'paid' ? <span className="nr-pill nr-pill--working">Counts toward your budget</span>
          : <span className="nr-pill nr-pill--queued">Free placeholders</span>;
  const plan = now?.billing === 'plan' && PLAN_USAGE[now.provider] ? now.provider : null;
  const line = !now ? '' : now.coming_soon ? 'Scenes your Claude or ChatGPT plan draws will be covered. Clips you buy will count toward your budget.'
    : now.paused ? 'Waiting for your plan.' : now.stub ? (cap === 'llm' ? 'No model is connected.' : 'No key is connected.') : plan ? '' : `Uses ${now.label}.`;
  const jobs = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'job' : 'jobs'}`;
  return (
    <div className="kind" data-kind={cap}>
      <div className="grow"><b>{name}</b>{tag}<p>{line}{line && plan ? ' ' : ''}{plan && <PlanUsageLink id={plan} />}</p></div>
      <div className="kind-r" title={`In ${month}`}>
        {covered.map(c => <span key={'c' + c.provider}><b className="num">$0</b> <span className="dimmer">{jobs(c.jobs)} by {who(c.provider)}</span></span>)}
        {paid.map(p => <span key={'p' + p.provider}><b className="num">{money(p.spent_usd)}</b> <span className="dimmer">{jobs(p.jobs)} on {who(p.provider)}</span></span>)}
        {!covered.length && !paid.length && <span className="dimmer">Nothing in {month}</span>}
      </div>
    </div>
  );
}

/** Why text work waits, with the way to the plan's own page when its usage is used up. */
function Paused({ data }: { data: AccountsOverview }) {
  const { ws } = useWs();
  const spent = data.connections.find(c => c.spentUntil);
  return (
    <div className="flag" role="status"><Icon name="triangle-alert" sm /><div>{data.paused} <span className="plan-use">{spent
      ? <a href={PLAN_USAGE[spent.id]?.url} target="_blank" rel="noreferrer">Manage usage<Icon name="external-link" sm /></a>
      : <Link to={href.page(ws.slug, 'settings')}>Open Accounts</Link>}</span></div></div>
  );
}

function PlanFallback({ data }: { data: AccountsOverview }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const set = async (on: boolean) => {
    if (on === data.paidFallback) return;
    setBusy(true);
    try { await put('/api/accounts/paid-fallback', { on }); invalidate(); }
    catch (e) { toast({ title: 'Could not change this', body: (e as ApiError).message, kind: 'error' }); }
    finally { setBusy(false); }
  };
  const option = (on: boolean, title: string, text: string) => (
    <label className={`choice${data.paidFallback === on ? ' on' : ''}`}>
      <input type="radio" name="plan-fallback" checked={data.paidFallback === on} disabled={busy} onChange={() => set(on)} />
      <span><b>{title}</b><small>{text}</small></span>
    </label>
  );
  return (
    <fieldset className="choices"><legend className="sr">When a plan is used up or signed out</legend>
      {option(false, 'Stop and ask me', 'Threads wait, and what they made is kept. If you connected both a Claude and a ChatGPT plan, the other one takes over.')}
      {option(true, 'Go on and pay', 'Noor uses the plan\'s paid credits or your API key, inside your budgets.')}
    </fieldset>
  );
}
