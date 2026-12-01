import { brandColor } from '../components/Icons';

/**
 * Categorical colours follow the entity, never its rank, so "Card" is the same indigo
 * in every chart. The CSS variables are tuned per theme in global.css (amber and cyan
 * step down slightly on dark surfaces) and were run through a CVD/contrast validator.
 */
export const SERIES: Record<string, string> = {
  UPI: 'var(--c-emerald)', Card: 'var(--c-indigo)', NetBanking: 'var(--c-amber)', Wallet: 'var(--c-violet)',
  North: 'var(--c-indigo)', South: 'var(--c-emerald)', West: 'var(--c-amber)', East: 'var(--c-cyan)',
};

export const OTHER = 'var(--c-slate)';

/** Series colour for any segment: method/region palette first, then brand colours (merchants, gateways). */
export const seriesColor = (key: string) => SERIES[key] ?? brandColor(key) ?? OTHER;

/** Health colour for a success rate: emerald ≥ 95 %, amber 85–94.9 %, rose below. */
export const healthColor = (rate: number) => (rate >= 0.95 ? 'var(--c-emerald)' : rate >= 0.85 ? 'var(--c-amber)' : 'var(--c-rose)');

/** Warm severity ramp for ranked error codes: rose → coral → amber (mixed in OKLCH so mid-steps stay vivid). */
export const severityColor = (rank: number, count: number) => {
  const t = count <= 1 ? 0 : rank / (count - 1);
  return t <= 0.5
    ? `color-mix(in oklch, var(--c-rose) ${Math.round((1 - t * 2) * 100)}%, var(--c-coral))`
    : `color-mix(in oklch, var(--c-coral) ${Math.round((2 - t * 2) * 100)}%, var(--c-amber))`;
};
