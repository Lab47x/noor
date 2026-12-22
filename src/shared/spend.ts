import { z } from 'zod';
import { UUID_RE } from './domain';

// Decimal strings at the API boundary. PostgreSQL numeric and integer ten-thousandths
// for comparisons keep both dollars and fractional credits out of floating point.
export const SpendAmount = z.string().regex(/^(0|[1-9]\d{0,13})(\.\d{1,4})?$/, { abort: true }).transform(value => {
  const [whole, fraction = ''] = value.split('.');
  return whole + '.' + fraction.padEnd(4, '0');
});
const positive = SpendAmount.refine(amount => amount !== '0.0000', 'Expected a positive amount');
const exact = (amount: string) => BigInt(amount.replace('.', ''));
const uuid = z.string().regex(UUID_RE).toLowerCase();
const key = z.string().regex(/^[A-Za-z0-9_:.@-]{1,160}$/);
const stage = z.enum(['storyboard', 'prototype', 'production', 'post_production', 'delivery']);

export const SpendAccountSchema = z.strictObject({
  provider: key, accountId: key, source: z.enum(['provider', 'simulation']), unit: z.enum(['credits', 'USD']),
});

export const SpendLimitSchema = z.strictObject({
  account: SpendAccountSchema,
  scope: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('project') }),
    z.strictObject({ kind: z.literal('stage'), key: stage }),
    z.strictObject({ kind: z.literal('thread'), key: uuid }),
    z.strictObject({ kind: z.literal('batch'), key }),
  ]),
  ceiling: SpendAmount,
  expiresAt: z.iso.datetime().nullable(),
});

// Allowlisted model inputs only. Connection credentials, upload URLs and raw
// provider payloads don't belong in the quote or the creator's review.
export const SpendRequestSchema = z.strictObject({
  account: SpendAccountSchema,
  connectionId: uuid, operationKey: key, action: z.enum(['generate', 'repair', 'upscale', 'transfer']),
  stage, cutId: key, threadId: uuid.optional(), batchId: key.optional(),
  model: key, prompt: z.string().max(32_000),
  inputs: z.array(z.strictObject({ role: key, assetId: uuid, version: key })).max(128),
  width: z.int().positive().max(32768), height: z.int().positive().max(32768),
  frames: z.int().positive().max(10_000_000), extraFrames: z.int().min(0).max(10_000_000),
  fps: z.int().positive().max(240), audio: z.enum(['silent', 'generated']),
  // A batch may name multiple outputs. It cannot authorise a retry.
  attempts: z.literal(1), outputs: z.array(key).min(1).max(128).refine(keys => new Set(keys).size === keys.length),
});

export const SpendQuoteSchema = z.strictObject({
  request: SpendRequestSchema,
  pricing: z.strictObject({
    evidenceId: key, expiresAt: z.iso.datetime(), estimate: SpendAmount.nullable(), balance: SpendAmount.nullable(),
    billableMs: z.int().positive(), roundingMs: z.int().positive(),
    mediaMaximum: SpendAmount, audioMaximum: SpendAmount, transferMaximum: SpendAmount, maximum: positive,
  }),
}).refine(({ request, pricing: p }) => {
  const total = exact(p.mediaMaximum) + exact(p.audioMaximum) + exact(p.transferMaximum);
  return total === exact(p.maximum) && (!p.estimate || exact(p.estimate) <= total)
    && p.billableMs % p.roundingMs === 0 && p.billableMs >= Math.ceil(1000 * (request.frames + request.extraFrames) / request.fps);
}, 'The maximum must cover all charges and the rounded billable duration must include every frame.');

export const SpendDecisionSchema = z.strictObject({ approve: z.literal(true), maximum: positive });
export const SpendEventSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('running'), externalId: key }),
  z.strictObject({ kind: z.literal('unknown') }),
  z.strictObject({ kind: z.literal('released'), receipt: key, proof: z.enum(['unsent', 'confirmed_unbilled']) }),
  z.strictObject({ kind: z.enum(['succeeded', 'failed']), receipt: key, amount: SpendAmount }),
  z.strictObject({ kind: z.literal('refund'), receipt: key, amount: positive }),
]);

export type SpendLimit = z.infer<typeof SpendLimitSchema>;
export type SpendQuote = z.infer<typeof SpendQuoteSchema>;
export type SpendRequest = SpendQuote['request'];
export type SpendDecision = z.infer<typeof SpendDecisionSchema>;
export type SpendEvent = z.infer<typeof SpendEventSchema>;
export type SpendState = 'quoted' | 'approved' | 'reserved' | 'claimed' | Exclude<SpendEvent['kind'], 'refund'>;
