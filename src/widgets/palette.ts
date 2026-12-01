/**
 * One accent, many tones. Charts use tonal shades of the active accent (Amber by default,
 * switchable to Emerald or Indigo in Context), defined per theme in global.css as --t1…--t6.
 * Adjacent shades alternate light/deep so neighbouring slices and columns stay distinct,
 * and every chart also carries a legend or direct labels, so identity is never colour alone.
 * Emerald (--good) and rose (--bad) are reserved for status: healthy vs failing.
 */
const TONES = ['var(--t1)', 'var(--t2)', 'var(--t3)', 'var(--t4)', 'var(--t5)', 'var(--t6)'];
export const tone = (i: number) => TONES[((i % TONES.length) + TONES.length) % TONES.length];

/** Fixed entity → tone, so "Card" or "South" keep their shade in every chart. */
const ORDER: Record<string, number> = {
  UPI: 0, Card: 1, NetBanking: 2, Wallet: 3,
  North: 0, South: 1, West: 2, East: 3,
  Kestrel: 0, Nimbus: 1, Aurora: 2,
};

export const OTHER = 'var(--c-slate)';

/** Tone for a segment: fixed for methods / regions / gateways, by rank otherwise (merchants). */
export const seriesColor = (key: string, rank = 0) => tone(ORDER[key] ?? rank);

/** Health colour for a success rate: emerald ≥ 95 %, amber 85–94.9 %, rose below. */
export const healthColor = (rate: number) => (rate >= 0.95 ? 'var(--good)' : rate >= 0.85 ? 'var(--warn)' : 'var(--bad)');

/** Error codes are failures, so they stay in rose: strongest for the most frequent, fading down the ranking. */
export const severityColor = (rank: number, count: number) => {
  const t = count <= 1 ? 0 : rank / (count - 1);
  return `color-mix(in oklch, var(--c-rose) ${Math.round(100 - t * 52)}%, var(--surface))`;
};
