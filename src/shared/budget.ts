// Budgets, in the words the API and the screens share. People bring their own accounts, so Noor never bills anyone:
// a budget is the most Noor may spend on the person's own keys. Work a plan covers never counts toward one.

/** How a job is paid for: covered by a Claude or ChatGPT plan, billed to the person's own key or credits, or free. */
export const BILLINGS = ['plan', 'paid', 'free'] as const;
export type Billing = (typeof BILLINGS)[number];

/** What a budget covers: everything in the workspace this month, a project from start to finish, or one thread. */
export type BudgetScope = 'thread' | 'project' | 'month';

/** The monthly budget a new workspace starts with, so a mistake can't run up a bill. The person can change it. */
export const NEW_WORKSPACE_BUDGET_USD = 25;
/** The largest budget a person can set. */
export const MAX_BUDGET_USD = 1_000_000;

/** When the price tables (src/server/accounts/prices.ts, src/api/providers) were last read from the companies' pages. */
export const PRICES_READ = 'December 2026';

/** A budget a job would pass. */
export interface OverBudget { scope: BudgetScope; limit: number; spent: number; held: number }

/** Money in a sentence: two decimals, and never "$0.00" for something that costs a little. */
export const money = (n: number) => (n > 0 && n < 0.01 ? 'less than $0.01' : `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

const WHOSE: Record<BudgetScope, string> = { thread: 'the thread', project: 'the project', month: 'the workspace' };
const WHERE: Record<BudgetScope, string> = {
  thread: 'You can raise it on the thread.', project: 'You can raise it on the project overview.', month: 'You can raise it in Settings, Budget.',
};

/** Why a job did not run, and what the person can do. `over` lists every budget it would pass, the narrowest first. */
export function overBudgetMessage(over: OverBudget[], estimate: number, month: string): string {
  const [o, ...rest] = over;
  const whose = WHOSE[o.scope], during = o.scope === 'month' ? ` for ${month}` : '';
  const needs = `up to ${money(estimate)}`.replace('up to less than', 'less than');
  const first = o.limit === 0
    ? `${whose[0].toUpperCase()}${whose.slice(1)}'s budget${during} is $0, so Noor only does work that your plans cover or that is free. This needs ${needs} on your own account.`
    : `This would take ${whose} past its ${money(o.limit)} budget${during} (${money(o.spent - o.held)} spent, ${o.held > 0 ? `${money(o.held)} held for work in progress, ` : ''}${needs} more).`;
  const others = rest.length ? ` It would also pass the budget of ${rest.map(r => WHOSE[r.scope]).join(' and ')}.` : '';
  return `${first}${others} ${WHERE[o.scope]}`;
}

/** Settings, Budget. */
export interface BudgetView {
  month: { name: string; limit_usd: number | null; spent_usd: number; held_usd: number; uncertain_usd: number };
  /** Work this month that a plan covered, by who did it and what it was: text today, pictures or scenes the same way. */
  covered: { provider: string; capability: string; jobs: number }[];
  /** What was billed to the person's own accounts this month. */
  paid: { provider: string; capability: string; jobs: number; spent_usd: number }[];
  projects: { id: string; key: string; name: string; color: string; mode: string; limit_usd: number | null; spent_usd: number; month_usd: number }[];
}
