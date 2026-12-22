// What language models cost per million tokens, for budgets: read from the companies' price pages in December 2026.
//   Anthropic: platform.claude.com/docs/en/about-claude/pricing
//   OpenAI:    developers.openai.com/api/docs/pricing
// A model that is not listed is priced like the dearest current one, so an unknown price never counts as free.
import type { LlmRequest } from '../../api/providers/types';

interface Price { input: number; output: number; /** Above this many input tokens the whole request costs more. */ long?: { over: number; input: number; output: number } }

const ANTHROPIC: Record<string, Price> = {
  'claude-fable-5-2': { input: 8, output: 40 },
  'claude-fable-5': { input: 10, output: 50 },
  'claude-mythos-5-2': { input: 8, output: 40 },
  'claude-mythos-5': { input: 10, output: 50 },
  'claude-opus-5-6': { input: 4, output: 20 },
  'claude-opus-5-5': { input: 4, output: 20 },
  'claude-opus-5': { input: 5, output: 25 },
  'claude-opus-4-8': { input: 5, output: 25 },
  'claude-opus-4-7': { input: 5, output: 25 },
  'claude-opus-4-6': { input: 5, output: 25 },
  'claude-opus-4-5': { input: 5, output: 25 },
  'claude-opus-4': { input: 15, output: 75 },
  'claude-sonnet-5': { input: 2, output: 10 },
  'claude-sonnet-4': { input: 3, output: 15 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, long: { over: 100_000, input: 0.5, output: 2.5 } },
  'claude-haiku-4-5': { input: 1, output: 5 },
};
const OPENAI: Record<string, Price> = {
  'gpt-6.3-astra': { input: 8, output: 40, long: { over: 272_000, input: 16, output: 60 } },
  'gpt-6.2-sol': { input: 2, output: 10, long: { over: 272_000, input: 4, output: 15 } },
  'gpt-6.1-terra': { input: 1, output: 5, long: { over: 272_000, input: 2, output: 7.5 } },
  'gpt-6-luna': { input: 0.1, output: 0.5, long: { over: 272_000, input: 0.2, output: 0.75 } },
};
const TABLES = {
  anthropic: { models: ANTHROPIC, unknown: { input: 10, output: 50 } as Price },
  openai: { models: OPENAI, unknown: { input: 16, output: 60 } as Price },
};
export type PriceTable = keyof typeof TABLES;

/** Claude Code's short names for the current models. */
const ALIAS: Record<string, string> = { opus: 'claude-opus-5-6', sonnet: 'claude-sonnet-5-6', haiku: 'claude-haiku-5-5' };

/** The price of a model id, with or without a date or version after it ("claude-opus-5-5-20261101"). */
export function priceOf(table: PriceTable, model: string): Price {
  const { models, unknown } = TABLES[table];
  const id = ALIAS[model] ?? model;
  const name = Object.keys(models).filter(k => id === k || (id.startsWith(k) && /^[-@:[]/.test(id.slice(k.length)))).sort((a, b) => b.length - a.length)[0];
  return name ? models[name] : unknown;
}

/** What a finished request cost, from the tokens the company counted. */
export function costOf(table: PriceTable, model: string, tokens: { input: number; output: number }): number {
  const p = priceOf(table, model);
  const at = p.long && tokens.input > p.long.over ? p.long : p;
  return Math.round(tokens.input * at.input + tokens.output * at.output) / 1e6;
}

/**
 * The most a request can cost: its text counted on the high side (three bytes a token, whatever the language), and
 * every token the answer may use. Budgets hold this much while the model writes; the real cost is usually far lower.
 */
export function mostItCosts(table: PriceTable, model: string, req: LlmRequest, maxOutput: number): number {
  const bytes = Buffer.byteLength(req.system ?? '') + Buffer.byteLength(req.prompt);
  return costOf(table, model, { input: Math.ceil(bytes / 3) + 500, output: maxOutput });
}
