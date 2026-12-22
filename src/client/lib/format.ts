export function rel(ts: string | number | Date | null | undefined): string {
  if (!ts) return '';
  const m = (Date.now() - new Date(ts).getTime()) / 60000;
  if (m < 1) return 'now';
  if (m < 60) return Math.floor(m) + 'm';
  if (m < 1440) return Math.floor(m / 60) + 'h';
  if (m < 2880) return 'Yesterday';
  return Math.floor(m / 1440) + 'd';
}
/** $25 and $4.30: cents only when there are any. */
export const usd = (n: number | null | undefined) => '$' + (Math.round((n ?? 0) * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/\.00$/, '');
/** Seconds as m:ss (59.6 seconds is 1:00, not 0:60). */
export const duration = (s: number | null | undefined) => {
  if (!s) return '—';
  const t = Math.round(s);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
};
export const ms = (v: number | null | undefined) => (v ? `${(v / 1000).toFixed(1)}s` : '');
export const dateShort = (d: string | null | undefined) => (d ? new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '—');
export const LANG: Record<string, string> = {
  ar: 'Arabic', en: 'English', ur: 'Urdu', id: 'Indonesian', tr: 'Turkish', bn: 'Bengali', ms: 'Malay', fr: 'French', es: 'Spanish',
  ha: 'Hausa', de: 'German', it: 'Italian', ru: 'Russian', fa: 'Persian', sw: 'Swahili', so: 'Somali', ps: 'Pashto', zh: 'Chinese',
};
export const lang = (c: string) => LANG[c] || c;
