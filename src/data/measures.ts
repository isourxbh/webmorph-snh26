import { inr, rateText, type Scope, type Summary } from './query';
import type { Question } from '../engine/entities';

/**
 * What a ranking ranks by. "Top merchant" ranks by net revenue, "best gateway" by success rate, "most failures" by
 * failed payments, "fastest" by average latency, "busiest" by payments. Every value comes from the same summary
 * (`summarize`) the rest of the console shows.
 */
export type MeasureKey = 'revenue' | 'volume' | 'payments' | 'success' | 'failures' | 'latency';

/**
 * A ranking: by what, which end first (`low`: the lowest value leads), how many were asked for, and whether both
 * ends were (`ends`: "the best and the worst merchants").
 */
export interface Rank { by: MeasureKey; low?: boolean; n?: number; ends?: boolean }

interface Measure {
  /** "net revenue", "success rate" */
  label: string;
  /** The value, or null when there is nothing to rank on (no payments, nothing settled). */
  value: (s: Summary) => number | null;
  format: (n: number) => string;
  /** Which end is the good one: high revenue, low latency. */
  good: 'high' | 'low';
  /** The first place in words, by which end leads: "the highest" / "the lowest". */
  words: [high: string, low: string];
}

export const MEASURES: Record<MeasureKey, Measure> = {
  revenue: { label: 'net revenue', value: (s) => (s.count ? s.revenue : null), format: inr, good: 'high', words: ['the highest', 'the lowest'] },
  // Payment volume: the value of every payment, whatever its outcome (the console's "Payment volume").
  volume: { label: 'payment volume', value: (s) => (s.count ? s.volume : null), format: inr, good: 'high', words: ['the highest', 'the lowest'] },
  payments: { label: 'payments', value: (s) => (s.count ? s.count : null), format: (n) => n.toLocaleString('en-IN'), good: 'high', words: ['the most', 'the fewest'] },
  success: { label: 'success rate', value: (s) => s.successRate, format: (n) => rateText(n), good: 'high', words: ['the highest', 'the lowest'] },
  failures: { label: 'failed payments', value: (s) => (s.settled ? s.failed : null), format: (n) => n.toLocaleString('en-IN'), good: 'low', words: ['the most', 'the fewest'] },
  latency: { label: 'average latency', value: (s) => (s.count ? s.avgLatency : null), format: (n) => `${Math.round(n).toLocaleString('en-IN')} ms`, good: 'low', words: ['the slowest', 'the fastest'] },
};

/** Rows in the order the ranking asks for; rows with nothing to rank on come last, unranked. */
export function rankRows<R extends { s: Summary }>(rows: R[], rank: Rank): { ranked: (R & { value: number })[]; idle: R[] } {
  const m = MEASURES[rank.by];
  const ranked = rows.flatMap((r) => { const value = m.value(r.s); return value === null ? [] : [{ ...r, value }]; })
    .sort((a, b) => (rank.low ? a.value - b.value : b.value - a.value));
  return { ranked, idle: rows.filter((r) => m.value(r.s) === null) };
}

/**
 * The figure a summary strip already shows as the answer to a "how many" question: failed payments ("Still
 * failed"), open disputes, pending refunds. That figure is marked as the answer instead of being repeated in a card.
 */
export type CountFigure = 'failed' | 'open_disputes' | 'pending_refunds';
export function countFigure(q: Question | undefined, scope: Scope): CountFigure | undefined {
  if (q?.kind !== 'count') return undefined;
  if (q.what === 'payments') return scope.statuses?.length === 1 && scope.statuses[0] === 'failed' ? 'failed' : undefined;
  if (q.what === 'disputes') return q.open ? 'open_disputes' : undefined;
  return q.open ? 'pending_refunds' : undefined;
}
/** The widgets that show each figure. */
export const FIGURE_WIDGETS: Record<CountFigure, string[]> = {
  failed: ['impact_summary', 'kpi_failed'], open_disputes: ['dispute_summary', 'kpi_disputes'], pending_refunds: ['refund_summary', 'kpi_refunds'],
};
