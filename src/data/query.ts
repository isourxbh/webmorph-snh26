import type { Attempt, PaymentMethod, Refund, Region, Transaction, TxStatus } from './types';
/** A refund's own decided state, kept apart from its payment's status ("processed refunds", "rejected refunds"). */
export type RefundState = Exclude<Refund['status'], 'pending'>;
import { BANKS, GATEWAYS, MERCHANTS, METHODS, REGIONS, startOfDay } from './generate';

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
  /** Refunds in these decided states only. "Pending" stays in `statuses`, which refund views read as the refund's state. */
  refundStates?: RefundState[];
  methods?: PaymentMethod[];
  gateways?: string[];
  banks?: string[];
  merchants?: string[];
  regions?: Region[];
  minAmount?: number;
  maxAmount?: number;
  /** "Above ₹5,000" leaves ₹5,000 itself out; "at least ₹5,000" keeps it. Likewise "below" vs "at most". */
  minExclusive?: boolean;
  maxExclusive?: boolean;
  /**
   * Values the request excluded ("except Kestrel"). The list itself then holds every other value, so each reader of
   * the scope filters correctly; this only says how to name it ("Not Kestrel gateway").
   */
  exclude?: Partial<Record<FilterKey, string[]>>;
  /** The task's own default window, not one the request named: backlogs (refund requests) are not cut by it. */
  timeDefault?: boolean;
}

/** The filters with a fixed set of values. */
export type FilterKey = 'methods' | 'regions' | 'gateways' | 'banks' | 'merchants';
export const ALL_VALUES: Record<FilterKey, readonly string[]> = { methods: METHODS, regions: REGIONS, gateways: GATEWAYS, banks: BANKS, merchants: MERCHANTS };
const SUFFIX: Partial<Record<FilterKey, string>> = { gateways: ' gateway', regions: ' region' };
/** One value as its chip reads: "Kestrel gateway", "South region", "Card". */
export const valueLabel = (k: FilterKey, v: string) => `${v}${SUFFIX[k] ?? ''}`;
/** Every value except these: the list an exclusion stands for. */
export const allBut = (k: FilterKey, out: readonly string[]) => ALL_VALUES[k].filter((v) => !out.includes(v));
/** A filter in words: "Card / UPI", "Kestrel gateway", or "not Kestrel gateway" for an exclusion. */
export function filterWords(s: Scope, k: FilterKey, sep = ' / '): string | undefined {
  const ex = s.exclude?.[k];
  if (ex?.length) return `not ${ex.join(' or ')}${SUFFIX[k] ?? ''}`;
  const vs = s[k] as string[] | undefined;
  return vs?.length ? `${vs.join(sep)}${SUFFIX[k] ?? ''}` : undefined;
}
const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;
/** "> ₹5,000" (above) or "≥ ₹5,000" (at least); "< ₹500" (below) or "≤ ₹500" (at most). */
export const minLabel = (s: Scope) => `${s.minExclusive ? '>' : '≥'} ${rupees(s.minAmount!)}`;
export const maxLabel = (s: Scope) => `${s.maxExclusive ? '<' : '≤'} ${rupees(s.maxAmount!)}`;
/** Whether an amount is inside the scope's bounds, strict or inclusive as asked. */
export const inAmount = (s: Scope, amount: number) =>
  (s.minAmount === undefined || (s.minExclusive ? amount > s.minAmount : amount >= s.minAmount)) &&
  (s.maxAmount === undefined || (s.maxExclusive ? amount < s.maxAmount : amount <= s.maxAmount));
/** A bound in words: "above ₹5,000", "₹5,000 or more", "below ₹500", "₹500 or less". */
export const amountWords = (s: Scope, k: 'minAmount' | 'maxAmount') => k === 'minAmount'
  ? (s.minExclusive ? `above ${rupees(s.minAmount!)}` : `${rupees(s.minAmount!)} or more`)
  : (s.maxExclusive ? `below ${rupees(s.maxAmount!)}` : `${rupees(s.maxAmount!)} or less`);
/** The scope without a filter: its list, the exclusion that named it, and (for amounts) whether the bound is strict. */
export function dropFilter(s: Scope, k: keyof Scope): Scope {
  const out = { ...s };
  delete out[k];
  if (k === 'minAmount') delete out.minExclusive;
  if (k === 'maxAmount') delete out.maxExclusive;
  if (out.exclude && k in out.exclude) {
    const ex = { ...out.exclude };
    delete ex[k as FilterKey];
    if (Object.keys(ex).length) out.exclude = ex; else delete out.exclude;
  }
  return out;
}
/** Only the values a request named: an exclusion ("except Kestrel") names no gateway to look at. */
export function positiveScope(s: Scope): Scope {
  let out = s;
  for (const k of Object.keys(s.exclude ?? {}) as FilterKey[]) out = dropFilter(out, k);
  return out;
}
/** Bounds no amount can meet ("above ₹5,000 and below ₹500"). */
export const impossibleAmounts = (s: Scope) => s.minAmount !== undefined && s.maxAmount !== undefined
  && (s.minAmount > s.maxAmount || (s.minAmount === s.maxAmount && (!!s.minExclusive || !!s.maxExclusive)));
/** Why nothing can match, and the range the operator may have meant. */
export const impossibleNote = (s: Scope) => impossibleAmounts(s)
  ? `No payment can be ${amountWords(s, 'minAmount')} and ${amountWords(s, 'maxAmount')} at once, so nothing matches. For a range, try “between ${rupees(Math.min(s.minAmount!, s.maxAmount!))} and ${rupees(Math.max(s.minAmount!, s.maxAmount!))}”.`
  : undefined;

/**
 * "Today" typed just after midnight is the few minutes since midnight, as asked. Said once, with the wider window
 * to ask for, so a near-empty page is never mistaken for a quiet night.
 */
export function earlyDayNote(s: Scope, now: number): string | undefined {
  if (s.timeLabel !== 'Today' || s.timeDefault || s.from === undefined) return undefined;
  const mins = Math.floor((now - s.from) / 60_000);
  if (mins < 0 || mins >= 6 * 60) return undefined;
  const ran = mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)}h ${mins % 60} min`;
  return `Today began ${ran} ago — showing since midnight only. Ask for “last 24 hours” to include last night`;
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
    inAmount(s, t.amount));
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
/**
 * A clock time, dated when it is not today ("22:21", "22:21 yesterday", "22:21, 4 Dec"): just after midnight an
 * incident that began last night is never read as today's.
 */
export function whenOf(ts: number, now: number): string {
  const sod = startOfDay(now);
  return ts >= sod ? timeOf(ts) : ts >= sod - 86_400_000 ? `${timeOf(ts)} yesterday` : `${timeOf(ts)}, ${dateOf(ts)}`;
}
export function ago(ts: number, now: number) {
  const m = Math.round((now - ts) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
}
