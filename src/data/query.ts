import type { Attempt, PaymentMethod, Region, Transaction, TxStatus } from './types';

/** A data scope derived from the user's intent (time range, filters…). Widgets render inside it. */
export interface Scope {
  from?: number;
  to?: number;
  timeLabel?: string;
  /** Window ends "now": the planner slides `to` forward as live data arrives. */
  live?: boolean;
  /** A "last N" window: `from` slides too, so the window keeps its length. */
  rolling?: boolean;
  /** "today" / "yesterday": the calendar day (start of day), for data that comes in daily batches. */
  day?: number;
  statuses?: TxStatus[];
  methods?: PaymentMethod[];
  gateways?: string[];
  banks?: string[];
  merchants?: string[];
  regions?: Region[];
  minAmount?: number;
  maxAmount?: number;
}

export function applyScope(txs: Transaction[], s: Scope, opts: { ignoreStatus?: boolean } = {}): Transaction[] {
  return txs.filter((t) =>
    (s.from === undefined || t.ts >= s.from) &&
    (s.to === undefined || t.ts <= s.to) &&
    (opts.ignoreStatus || !s.statuses?.length || s.statuses.includes(t.status)) &&
    (!s.methods?.length || s.methods.includes(t.method)) &&
    (!s.gateways?.length || s.gateways.includes(t.gateway)) &&
    (!s.banks?.length || s.banks.includes(t.bank)) &&
    (!s.merchants?.length || s.merchants.includes(t.merchant)) &&
    (!s.regions?.length || s.regions.includes(t.region)) &&
    (s.minAmount === undefined || t.amount >= s.minAmount) &&
    (s.maxAmount === undefined || t.amount <= s.maxAmount));
}

/**
 * One definition for every rate in the console. A payment has an outcome once it went through or failed; a
 * pending payment has none yet and is left out of every rate. A payment refunded later did go through (the path
 * worked), so it counts as a success — but not as revenue, which counts only the money kept.
 */
export const hasOutcome = (t: Pick<Transaction, 'status'>) => t.status !== 'pending';
export const wentThrough = (t: Pick<Transaction, 'status'>) => t.status === 'success' || t.status === 'refunded';

/**
 * A payment's tries, first to last: the recorded ones, or, for a payment retried before tries were kept, what its
 * fields still tell. Only failed payments are retried, so a retried payment's first try failed; its error is known
 * only while it is still failing.
 */
export function attemptsOf(t: Transaction): Attempt[] {
  if (t.attempts?.length) return t.attempts;
  const outcome = (): Pick<Attempt, 'status' | 'errorCode'> => (t.status === 'failed' ? { status: 'failed', errorCode: t.errorCode } : { status: 'success' });
  const first: Attempt = { ts: t.ts, gateway: t.gateway, latencyMs: t.latencyMs, ...(t.retried ? { status: 'failed', ...(t.status === 'failed' ? { errorCode: t.errorCode } : {}) } : outcome()) };
  return t.retried ? [first, { ts: Math.max(t.retriedAt ?? t.ts, t.ts), ...outcome() }] : [first];
}

export interface Summary {
  count: number;
  volume: number;
  failed: number;
  /** Went through, refunded later or not. */
  succeeded: number;
  /** Payments with an outcome (went through or failed): every rate's denominator. */
  settled: number;
  /** Went through and kept (not refunded): what revenue and the average ticket count. */
  paid: number;
  /** null when nothing has settled: there is no rate to report, never a made-up 100 %. */
  successRate: number | null;
  avgLatency: number;
  revenue: number;
}

export function summarize(txs: Transaction[]): Summary {
  let volume = 0, failed = 0, succeeded = 0, paid = 0, lat = 0, revenue = 0;
  for (const t of txs) {
    volume += t.amount;
    lat += t.latencyMs;
    if (t.status === 'failed') failed++;
    else if (wentThrough(t)) succeeded++;
    if (t.status === 'success') { paid++; revenue += t.amount; }
  }
  const settled = succeeded + failed;
  return {
    count: txs.length, volume, failed, succeeded, paid, revenue, settled,
    successRate: settled ? succeeded / settled : null,
    avgLatency: txs.length ? lat / txs.length : 0,
  };
}

export function groupBy<K extends string>(txs: Transaction[], key: (t: Transaction) => K) {
  const map = new Map<K, Transaction[]>();
  for (const t of txs) {
    const k = key(t);
    const arr = map.get(k);
    if (arr) arr.push(t); else map.set(k, [t]);
  }
  return [...map.entries()].map(([k, list]) => ({ key: k, list, ...summarize(list) }));
}

/** Buckets transactions into equal time slices between from..to. */
export function series(txs: Transaction[], from: number, to: number, buckets: number) {
  const size = (to - from) / buckets;
  const out = Array.from({ length: buckets }, (_, i) => ({ t: from + i * size, count: 0, settled: 0, failed: 0, volume: 0, revenue: 0, latency: 0 }));
  for (const t of txs) {
    const i = Math.floor((t.ts - from) / size);
    if (i < 0 || i >= buckets) continue;
    out[i].count++;
    if (hasOutcome(t)) out[i].settled++;
    out[i].volume += t.amount;
    out[i].latency += t.latencyMs;
    if (t.status === 'failed') out[i].failed++;
    if (t.status === 'success') out[i].revenue += t.amount;
  }
  // Failure rate over payments with an outcome, as everywhere else (a bucket of only pending payments has none).
  return out.map((b) => ({ ...b, failRate: b.settled ? b.failed / b.settled : 0, avgLatency: b.count ? b.latency / b.count : 0 }));
}

export const inr = (n: number) =>
  '₹' + (n >= 1e7 ? (n / 1e7).toFixed(2) + ' Cr' : n >= 1e5 ? (n / 1e5).toFixed(2) + ' L' : Math.round(n).toLocaleString('en-IN'));
/** Exact rupees for tooltips, e.g. ₹1,24,530. */
export const inrExact = (n: number) => '₹' + Math.round(n).toLocaleString('en-IN');
export const pct = (n: number, d = 1) => (n * 100).toFixed(d) + '%';
/** "1 customer", "2 customers", "1,234 payments". */
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-IN')} ${n === 1 ? one : many}`;
/** A rate that may not exist (no settled payments): "—" instead of a confident number. */
export const rateText = (n: number | null, d = 1) => (n === null ? '—' : pct(n, d));
/** "49% failing vs 3.3% normally", or "49% failing (no history to compare with)". */
export const vsNormal = (failRate: number, baselineRate: number | null) =>
  `${(failRate * 100).toFixed(0)}% failing ${baselineRate === null ? '(no history to compare with)' : `vs ${(baselineRate * 100).toFixed(1)}% normally`}`;
/** One locale for every date and amount, whatever the browser's: the console is Indian (₹, "4 Dec"). */
export const LOCALE = 'en-IN';
/**
 * Clock times are 24-hour ("15:30", "00:05"), as an ops console reads them. `hourCycle: 'h23'` rather than
 * `hour12: false`, which some engines print as "24:05" just after midnight.
 */
export const CLOCK = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } as const;
export const timeOf = (ts: number) => new Date(ts).toLocaleTimeString(LOCALE, CLOCK);
export const dateOf = (ts: number) => new Date(ts).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' });
export function ago(ts: number, now: number) {
  const m = Math.round((now - ts) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
}
