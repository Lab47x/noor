import { useState } from 'react';
import type { SpendQuote, SpendState } from '../../shared/spend';
import { ErrorBox, Loading } from '../components/ui';
import { useApi } from '../lib/api';

interface Account {
  provider: string; account_id: string; source: 'simulation' | 'provider'; unit: 'credits' | 'USD';
  held: string; charged: string; refunded: string;
}

interface Balance extends Account {
  scope: string; scope_key: string; ceiling: string; remaining: string; expired: boolean;
  unresolved: string; failed: string;
}

interface Attempt extends Account {
  id: string; stage: string; model: string; state: SpendState; maximum: string;
}

const amount = (n: string) => n.includes('.') ? n.replace(/0+$/, '').replace(/\.$/, '') : n;
const account = (a: Account) => [a.provider, a.account_id, a.source, a.unit].join(' · ');
const label = (value: string) => value.replaceAll('_', '-');

export function Spend({ projectId, role }: { projectId: string; role: string }) {
  const path = '/api/projects/' + projectId + '/spend';
  const canRead = ['owner', 'admin', 'editor'].includes(role);
  const { data, error } = useApi<{ balances: Balance[]; attempts: Attempt[] }>(canRead ? path : null);
  if (!canRead) return null;
  return <section aria-label="Connector spending" style={{ overflowWrap: 'anywhere' }}>
    <h2 className="t2">Connector spending</h2>
    {error ? <ErrorBox error={error} /> : !data ? <Loading /> : <>
      <p className="dimmer">Paid connector generation is off. Local motion previews use no credits.</p>
      {data.balances.length > 0 && <div className="mini">
        {data.balances.map(b => <div key={account(b) + b.scope + b.scope_key} style={{ padding: '10px 14px' }}>
          <div><b>{amount(b.remaining)} {b.unit} available</b> of {amount(b.ceiling)} · {b.scope} {b.scope === 'stage' ? label(b.scope_key) : b.scope_key}
            {b.expired && ' · expired'}</div>
          <div className="dimmer">{account(b)}</div>
          <div>Held {amount(b.held)} · Charged {amount(b.charged)} · Refunded {amount(b.refunded)}</div>
          {amount(b.unresolved) !== '0' && <div>{amount(b.unresolved)} held pending confirmation</div>}
          {amount(b.failed) !== '0' && <div>{amount(b.failed)} charged for failed requests</div>}
        </div>)}
      </div>}
      {data.attempts.length > 0 && <div className="mini" style={{ marginTop: 8 }}>
        {data.attempts.map(a => <Quote key={a.id} path={path + '/quotes/' + a.id} attempt={a} />)}
      </div>}
    </>}
  </section>;
}

function Quote({ path, attempt: a }: { path: string; attempt: Attempt }) {
  const [open, setOpen] = useState(false);
  const { data, error } = useApi<SpendQuote>(open ? path : null);
  const state = a.state === 'unknown' || a.state === 'claimed' ? 'awaiting confirmation' : a.state;
  return <details onToggle={e => setOpen(e.currentTarget.open)} style={{ padding: '10px 14px' }}>
    <summary style={{ cursor: 'pointer' }}>
      {label(a.stage)} · {a.model} · {state} · {amount(a.maximum)} {a.unit} maximum {a.source === 'simulation' && '· simulation'}
    </summary>
    {open && (error ? <ErrorBox error={error} /> : !data ? <Loading /> : <>
      <p>{account(a)}<br />Connection {data.request.connectionId}<br />
        Held {amount(a.held)} · Charged {amount(a.charged)} · Refunded {amount(a.refunded)}</p>
      <p>{data.request.action} · Cut {data.request.cutId} · {data.request.width} × {data.request.height} · {data.request.audio}<br />
        {data.request.frames} frames + {data.request.extraFrames} extra at {data.request.fps} fps · 1 attempt<br />
        {data.pricing.billableMs} ms billable in {data.pricing.roundingMs} ms steps</p>
      <p>Media {amount(data.pricing.mediaMaximum)} · Audio {amount(data.pricing.audioMaximum)} · Transfers {amount(data.pricing.transferMaximum)}<br />
        Estimate {data.pricing.estimate ? amount(data.pricing.estimate) : 'unknown'} · Balance at quote {data.pricing.balance ? amount(data.pricing.balance) : 'unknown'}<br />
        Rate {data.pricing.evidenceId} · Expires {new Date(data.pricing.expiresAt).toLocaleString()}</p>
      <p>{data.request.prompt}</p>
      {data.request.inputs.length > 0 && <ol>{data.request.inputs.map((input, i) =>
        <li key={i}>{input.role} · {input.assetId} · {input.version}</li>)}</ol>}
      <p>Requested outputs · {data.request.outputs.join(', ')}</p>
    </>)}
  </details>;
}
