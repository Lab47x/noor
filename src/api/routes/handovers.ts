// Stage reviews are creative decisions. They never start a job, authorise spend
// or promote the legacy project status. The selected shot/asset IDs are evidence.
import { createHash } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import { roleRank, UUID_RE } from '../../shared/domain';
import {
  REVIEW_STAGES, type HandoverDetail, type HandoverState, type Review, type Stage,
  type StageSnapshot, type StageSummary,
} from '../../shared/handovers';
import { fail, json, projectAccess, type AppEnv, type CurrentUser, type Tx } from '../context';
import { checkStageMedia, readStageSnapshots, stageChanges } from '../stageSnapshot';
import { holdScript } from '../workingScript';

export const handovers = new Hono<AppEnv>();
const path = '/projects/:id/handovers';
const request = z.object({
  stage: z.enum(REVIEW_STAGES),
  key: z.string().regex(/^[0-9a-f]{64}$/),
}).strict();
const decision = z.object({
  action: z.enum(['approve', 'request_changes', 'withdraw', 'reopen']),
  note: z.string().trim().max(2000).default(''),
  acknowledge_warnings: z.boolean().default(false),
}).strict();

async function readState(tx: Tx, project: string, canEdit: boolean) {
  const inputs = await readStageSnapshots(tx, project);
  // Read only lightweight metadata for the list. Never reconstruct a historical
  // review's film from the current edit.
  const history = await tx<Review[]>`
    SELECT h.id, h.stage, h.version, h.parent_id, h.input_key AS key, h.status, h.requested_at,
      coalesce(r.display_name, 'Former member') AS requested_by, h.answered_at, a.display_name AS answered_by,
      h.note, h.acknowledged_warnings, h.reopened_at, o.display_name AS reopened_by, h.reopen_note, false AS stale
    FROM film_handovers h
    LEFT JOIN users r ON r.id = h.requested_by
    LEFT JOIN users a ON a.id = h.answered_by
    LEFT JOIN users o ON o.id = h.reopened_by
    WHERE h.project_id = ${project} ORDER BY h.requested_at DESC, h.version DESC`;

  function stageState(stage: Stage, parent: Review | null): StageSummary {
    const input = inputs[stage];
    const blockers = [...input.blockers];
    if (stage === 'prototype' && !parent) blockers.unshift('Approve the current storyboard first.');
    // Even with identical content, a new parent signature needs a fresh child
    // decision. A change in the risks presented for sign-off also voids a card.
    const key = createHash('sha256').update(JSON.stringify([
      stage, input.key, parent?.id ?? null,
    ])).digest('hex');
    const reviews = history.filter(r => r.stage === stage);
    const version = reviews.reduce((max, r) => Math.max(max, r.version), 0);
    for (const r of reviews) {
      r.stale = r.version !== version || r.key !== key || !!r.reopened_at || blockers.length > 0;
    }
    return {
      key, blockers, warnings: input.warnings,
      approved: reviews.find(r => !r.stale && r.status === 'approved') ?? null,
      pending: reviews.find(r => !r.stale && r.status === 'pending') ?? null,
    };
  }
  const storyboard = stageState('storyboard', null);
  const prototype = stageState('prototype', storyboard.approved);
  const state: HandoverState = {
    stages: { storyboard, prototype }, history, can_edit: canEdit,
    script_status: inputs.storyboard.snapshot.script_status,
    script_version: inputs.storyboard.snapshot.version,
    current_stage: prototype.approved ? 'production' : storyboard.approved ? 'prototype' : 'storyboard',
  };
  return { inputs, state };
}

function findReview(state: HandoverState, id: string) {
  return state.history.find(r => r.id === id) ?? fail(404, 'Handover not found.');
}

handovers.get(path, async c => {
  const p = await projectAccess(c, c.req.param('id'));
  const state = await c.get('sql').begin('isolation level repeatable read, read only', async tx =>
    (await readState(tx, p.id, roleRank(p.role) >= roleRank('editor'))).state);
  return c.json(state);
});

handovers.get(`${path}/:review` as const, async c => {
  const p = await projectAccess(c, c.req.param('id'));
  const id = c.req.param('review');
  if (!UUID_RE.test(id)) return fail(404, 'Handover not found.');
  const result = await c.get('sql').begin('isolation level repeatable read, read only', async tx => {
    const { state, inputs } = await readState(tx, p.id, roleRank(p.role) >= roleRank('editor'));
    const review = findReview(state, id);
    const [frozen] = await tx<{ snapshot: StageSnapshot; warnings: string[] }[]>`
      SELECT snapshot, warnings FROM film_handovers WHERE project_id = ${p.id} AND id = ${id}`;
    const changes = review.stale ? stageChanges(frozen.snapshot, inputs[review.stage].snapshot) : [];
    if (review.parent_id && review.parent_id !== state.stages.storyboard.approved?.id)
      changes.unshift('The storyboard approval for this cut no longer applies.');
    return { review, ...frozen, changes, blockers: state.stages[review.stage].blockers } satisfies HandoverDetail;
  });
  return c.json(result);
});

async function receipt(tx: Tx, project: string, actor: CurrentUser, review: Pick<Review, 'id' | 'stage' | 'version'>,
  action: string, note = '') {
  const stage = review.stage === 'storyboard' ? 'Storyboard' : 'Prototype';
  const msg = `${actor.display_name} ${action} ${stage} v${review.version}. No credits spent.`;
  const body = note ? msg + ' ' + JSON.stringify(note.length > 240 ? note.slice(0, 240) + '…' : note) : msg;
  await tx`INSERT INTO coordinator_messages (project_id, author_kind, handover_id, body)
    VALUES (${project}, 'coordinator', ${review.id}, ${body})`;
}

async function withdrawPending(tx: Tx, project: string, actor: CurrentUser, stage: Stage, note: string) {
  const [old] = await tx<Pick<Review, 'id' | 'stage' | 'version'>[]>`
    UPDATE film_handovers SET status = 'withdrawn', answered_at = now(), answered_by = ${actor.id}, note = ${note}
    WHERE project_id = ${project} AND stage = ${stage} AND status = 'pending' RETURNING id, stage, version`;
  if (old) await receipt(tx, project, actor, old, 'withdrew', note);
}

function stale(): never {
  return fail(409, 'The film or its review changed. Refresh and review the current version.', 'stale_handover');
}

handovers.post(path, async c => {
  const p = await projectAccess(c, c.req.param('id'), 'editor');
  const { stage, key } = await json(c, request);
  const actor = c.get('user');
  const result = await c.get('sql').begin(async tx => {
    await holdScript(tx, p.id);
    const { inputs, state } = await readState(tx, p.id, true);
    const now = state.stages[stage];
    if (key !== now.key) return stale();
    if (now.blockers.length) return fail(409, now.blockers.join(' '), 'handover_blocked');
    if (now.approved) return fail(409, 'Reopen this approval before requesting a new review.');
    const missing = await checkStageMedia(tx, c.env.MEDIA, inputs[stage].snapshot);
    if (missing.length) return fail(409, missing.join(' '), 'missing_media');
    if (now.pending) return { review: now.pending, created: false };

    await withdrawPending(tx, p.id, actor, stage, 'Replaced by a newer review.');
    if (stage === 'storyboard') await withdrawPending(tx, p.id, actor, 'prototype', 'The storyboard changed.');
    const parent = stage === 'prototype' ? state.stages.storyboard.approved!.id : null;
    const [saved] = await tx<{ id: string }[]>`
      INSERT INTO film_handovers (project_id, stage, version, parent_id, input_key, snapshot, warnings, requested_by)
      SELECT ${p.id}, ${stage}, coalesce(max(version), 0) + 1, ${parent}, ${key},
        ${tx.json(inputs[stage].snapshot as never)}, ${tx.json(now.warnings)}, ${actor.id}
      FROM film_handovers WHERE project_id = ${p.id} AND stage = ${stage}
      RETURNING id`;
    const review = findReview((await readState(tx, p.id, true)).state, saved.id);
    if (review.stale) return stale();
    await receipt(tx, p.id, actor, review, 'requested review of');
    return { review, created: true };
  });
  return c.json(result.review, result.created ? 201 : 200);
});

handovers.post(`${path}/:review/decision` as const, async c => {
  const p = await projectAccess(c, c.req.param('id'), 'editor');
  const id = c.req.param('review');
  if (!UUID_RE.test(id)) return fail(404, 'Handover not found.');
  const { action, note, acknowledge_warnings } = await json(c, decision);
  if ((action === 'request_changes' || action === 'reopen') && !note)
    return fail(422, 'Describe the changes you want.');
  const actor = c.get('user');
  const review = await c.get('sql').begin(async tx => {
    await holdScript(tx, p.id);
    const { state, inputs } = await readState(tx, p.id, true);
    const target = findReview(state, id);
    const now = state.stages[target.stage];
    if (action === 'reopen') {
      if (now.approved?.id !== id) return stale();
      const [row] = await tx`
        UPDATE film_handovers SET reopened_at = now(), reopened_by = ${actor.id}, reopen_note = ${note}
        WHERE project_id = ${p.id} AND id = ${id} AND status = 'approved' AND reopened_at IS NULL RETURNING id`;
      if (!row) return stale();
      if (target.stage === 'storyboard') await withdrawPending(tx, p.id, actor, 'prototype', 'Storyboard reopened.');
    } else {
      if (target.status !== 'pending' || (action !== 'withdraw' && target.stale)) return stale();
      const status = action === 'approve' ? 'approved' : action === 'withdraw' ? 'withdrawn' : 'changes_requested';
      const hasWarnings = action === 'approve' && now.warnings.length > 0;
      if (hasWarnings && !acknowledge_warnings)
        return fail(422, 'Review and acknowledge the listed warnings before approving.', 'warnings_required');
      if (action === 'approve') {
        const missing = await checkStageMedia(tx, c.env.MEDIA, inputs[target.stage].snapshot);
        if (missing.length) return fail(409, missing.join(' '), 'missing_media');
      }
      const [row] = await tx`
        UPDATE film_handovers SET status = ${status}, answered_at = now(), answered_by = ${actor.id},
          note = ${note}, acknowledged_warnings = ${hasWarnings}
        WHERE project_id = ${p.id} AND id = ${id} AND status = 'pending' RETURNING id`;
      if (!row) return stale();
    }
    // The script lock serialises answers. Re-check other edits, including media
    // selections made outside that lock, before publishing a receipt.
    const signed = findReview((await readState(tx, p.id, true)).state, id);
    if (action === 'approve' && signed.stale) return stale();
    const verb = { approve: 'approved', withdraw: 'withdrew', request_changes: 'requested changes to', reopen: 'reopened' };
    await receipt(tx, p.id, actor, signed, verb[action], note);
    return signed;
  });
  return c.json(review);
});
