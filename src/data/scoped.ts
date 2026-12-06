import type { Database, Dispute, Refund, Settlement, Transaction } from './types';
import { rankRows, type Rank } from './measures';
import { applyScope, filterWords, groupBy, inAmount, maxLabel, minLabel, summarize, type Scope, type Summary } from './query';

/**
 * Shared scoped queries. Every workflow reads its records through these functions for BOTH what it
 * shows and what its buttons change or export, so a table, its count, its action and its CSV can never
 * disagree about which records are in play.
 */

const DAY = 86_400_000;

// ---------------------------------------------------------------- scope identity

const LIST_KEYS = ['merchants', 'methods', 'gateways', 'banks', 'regions'] as const;

/** Stable identity of a scope (no timestamps): receipts and derived progress are keyed by it. */
export function scopeKey(scope: Scope): string {
  return JSON.stringify([scope.timeLabel ?? '', ...LIST_KEYS.map((k) => [...(scope[k] ?? [])].sort().join('+')), scope.minAmount ?? '', scope.maxAmount ?? '',
    ...(scope.minExclusive || scope.maxExclusive ? [!!scope.minExclusive, !!scope.maxExclusive] : []), ...(scope.refundStates?.length ? [[...scope.refundStates].sort().join('+')] : [])]);
}

/** Readable scope for previews and receipts: "Saffron Kitchen · Card", or "All merchants". */
export function scopeLabel(scope: Scope, opts: { time?: boolean; empty?: string } = {}): string {
  const parts: string[] = [];
  if (opts.time && scope.timeLabel) parts.push(scope.timeLabel);
  if (scope.refundStates?.length) parts.push(scope.refundStates.map((x) => x[0].toUpperCase() + x.slice(1)).join(' / '));
  for (const k of LIST_KEYS) { const w = filterWords(scope, k); if (w) parts.push(w); }
  if (scope.minAmount !== undefined) parts.push(minLabel(scope));
  if (scope.maxAmount !== undefined) parts.push(maxLabel(scope));
  return parts.join(' · ') || (opts.empty ?? 'All records');
}

// ---------------------------------------------------------------- linked records (refunds, disputes)

const txIndex = new WeakMap<Transaction[], Map<string, Transaction>>();
export function txById(db: Database): Map<string, Transaction> {
  let m = txIndex.get(db.transactions);
  if (!m) txIndex.set(db.transactions, (m = new Map(db.transactions.map((t) => [t.id, t]))));
  return m;
}

/**
 * Refunds and disputes are backlogs: merchant and amount apply to the record itself, method / gateway / bank /
 * region through its payment. A period applies only when the request named one ("refunds requested yesterday",
 * "chargebacks opened yesterday"), to the record's own date (`at`: requested, opened); a task's default window
 * never cuts a backlog.
 */
function linkedInScope(db: Database, scope: Scope, rec: { txId: string; merchant: string; amount: number }, at?: number): boolean {
  if (scope.merchants?.length && !scope.merchants.includes(rec.merchant)) return false;
  if (!inAmount(scope, rec.amount)) return false;
  if (at !== undefined && !scope.timeDefault && ((scope.from !== undefined && at < scope.from) || (scope.to !== undefined && at > scope.to))) return false;
  if (!scope.methods?.length && !scope.gateways?.length && !scope.banks?.length && !scope.regions?.length) return true;
  const t = txById(db).get(rec.txId);
  return !!t && applyScope([t], { methods: scope.methods, gateways: scope.gateways, banks: scope.banks, regions: scope.regions }).length > 0;
}

/** The refund states a scope asks for ("pending", "processed", "rejected"); none named is every state. */
export const refundStatesOf = (scope: Scope): Refund['status'][] => [...(scope.statuses?.includes('pending') ? ['pending' as const] : []), ...(scope.refundStates ?? [])];
/**
 * Refunds in scope; a period the request named applies to when the refund was requested. "Pending", "processed"
 * and "rejected" in the request are the refund's own state, never its payment's: the queue under a Processed chip
 * lists processed refunds only.
 */
export const scopedRefunds = (db: Database, scope: Scope): Refund[] => {
  const states = refundStatesOf(scope);
  return db.refunds.filter((r) => (!states.length || states.includes(r.status)) && linkedInScope(db, scope, r, r.requestedTs));
};
/** What the refund queue covers, in words: "Yesterday · Card · Saffron Kitchen" (a period only when one was named). */
export const refundScopeLabel = (scope: Scope) => scopeLabel(scope, { time: !scope.timeDefault, empty: 'all merchants' });
/** Disputes in scope; a period the request named applies to when the dispute was opened ("open" is its state now). */
export const scopedDisputes = (db: Database, scope: Scope): Dispute[] => db.disputes.filter((d) => linkedInScope(db, scope, d, d.openedTs));
export const isOpenDispute = (d: Dispute) => d.status === 'open' || d.status === 'evidence';

/** Exactly what "Process" will act on: pending, unflagged refunds in scope; flagged ones are held for review. */
export function refundBatch(db: Database, scope: Scope) {
  const pending = scopedRefunds(db, scope).filter((r) => r.status === 'pending');
  const ready = pending.filter((r) => !r.flagged);
  return { ready, held: pending.filter((r) => r.flagged), ids: ready.map((r) => r.id), amount: ready.reduce((a, r) => a + r.amount, 0) };
}

// ---------------------------------------------------------------- settlements

/**
 * Batches for the scope: the named calendar day for "today" / "yesterday" (batches are daily, so "today" just
 * after midnight still means today's batches), otherwise every batch whose day overlaps the window.
 */
export function scopedSettlements(db: Database, scope: Scope): Settlement[] {
  return db.settlements.filter((s) =>
    (!scope.gateways?.length || scope.gateways.includes(s.gateway)) &&
    (scope.day !== undefined ? s.date === scope.day
      : (scope.from === undefined || s.date + DAY > scope.from) && (scope.to === undefined || s.date <= scope.to)));
}

/** What a batch is short by. A pending batch has settled nothing yet, which is not a shortfall. */
export const shortOf = (s: Settlement) => (s.status === 'mismatch' ? s.expected - s.settled : 0);

/** Mismatches inside the scope, plus the ones outside it (shown as a note, never acted on). */
export function settlementMismatches(db: Database, scope: Scope) {
  const inScope = scopedSettlements(db, scope);
  const mine = inScope.filter((s) => s.status === 'mismatch');
  const outside = db.settlements.filter((s) => s.status === 'mismatch' && !inScope.includes(s));
  const pending = inScope.filter((s) => s.status === 'pending');
  return { batches: inScope, settled: inScope.filter((s) => s.status !== 'pending'), pending, mismatches: mine, outside, short: mine.reduce((a, s) => a + shortOf(s), 0) };
}

// ---------------------------------------------------------------- fraud

export interface SuspiciousCustomer {
  customer: string; attempts: number; failed: number; merchants: string[]; banks: number; avg: number; span: number;
  first: number; last: number; list: Transaction[];
}

/** Customers with ≥ 3 high-risk attempts in the scoped window (card-testing pattern). */
export function suspiciousCustomers(db: Database, scope: Scope): SuspiciousCustomer[] {
  const tx = applyScope(db.transactions, scope, { ignoreStatus: true }).filter((t) => t.riskScore >= 80);
  return groupBy(tx, (t) => t.customerId).map((g) => {
    const ts = g.list.map((t) => t.ts);
    return {
      customer: g.key, attempts: g.count, failed: g.failed, merchants: [...new Set(g.list.map((t) => t.merchant))],
      banks: new Set(g.list.map((t) => t.bank)).size, avg: g.volume / g.count, span: (Math.max(...ts) - Math.min(...ts)) / 3_600_000,
      first: Math.min(...ts), last: Math.max(...ts), list: [...g.list].sort((a, b) => b.ts - a.ts),
    };
  }).filter((c) => c.attempts >= 3).sort((a, b) => b.attempts - a.attempts);
}

export const decisionOf = (db: Database, customer: string): 'blocked' | 'allowed' | undefined =>
  db.blockedCustomers.includes(customer) ? 'blocked' : db.allowedCustomers.includes(customer) ? 'allowed' : undefined;

// ---------------------------------------------------------------- comparison

export type CompareDim = 'method' | 'merchant' | 'gateway' | 'region' | 'bank';
const DIM_SCOPE: Record<CompareDim, keyof Scope> = { method: 'methods', merchant: 'merchants', gateway: 'gateways', region: 'regions', bank: 'banks' };

export interface CompareRow { v: string; s: Summary }

/**
 * Head-to-head comparison. Only the compared dimension's own filter is lifted ("UPI vs Card in South"
 * keeps South); groups with no settled payments are shown but never picked as a winner.
 */
export function compareSegments(db: Database, scope: Scope, cmp: { dim: CompareDim; values: string[] }) {
  const lifted = DIM_SCOPE[cmp.dim];
  const base = applyScope(db.transactions, { ...scope, [lifted]: undefined }, { ignoreStatus: true });
  const rows: CompareRow[] = cmp.values.map((v) => ({ v, s: summarize(base.filter((t) => String(t[cmp.dim]) === v)) }));
  const ranked = rows.filter((r) => r.s.successRate !== null).sort((a, b) => b.s.successRate! - a.s.successRate!);
  const [leader, runner] = ranked;
  let gap: { pts: number; ci: number; significant: boolean } | undefined;
  if (leader && runner) {
    const p1 = leader.s.successRate!, p2 = runner.s.successRate!, n1 = leader.s.settled, n2 = runner.s.settled;
    // 95 % interval for a difference of two proportions (normal approximation).
    const ci = 1.96 * Math.sqrt((p1 * (1 - p1)) / n1 + (p2 * (1 - p2)) / n2) * 100;
    const pts = (p1 - p2) * 100;
    gap = { pts, ci, significant: pts > ci };
  }
  const kept = scopeLabel({ ...scope, [lifted]: undefined }, { empty: '' });
  return { rows, ranked, leader, runner, gap, kept, lifted };
}

/**
 * The two values a comparison sets against each other, when it is one pair: two named values ("is Kestrel healthier
 * than Aurora?", the first named first), or both ends of a ranking ("the worst and the best merchants").
 */
export function segmentPair(db: Database, scope: Scope, cmp?: { dim: CompareDim; values: string[]; focus?: string; rank?: Rank }): [string, string] | undefined {
  if (!cmp) return undefined;
  if (cmp.rank?.ends) {
    const { ranked } = rankRows(compareSegments(db, scope, cmp).rows, cmp.rank);
    return ranked.length >= 2 ? [ranked[0].v, ranked[ranked.length - 1].v] : undefined;
  }
  return cmp.values.length === 2 && !cmp.focus ? [cmp.values[0], cmp.values[1]] : undefined;
}

/** Each value's own payments in the comparison's scope (its dimension's filter lifted, every other kept). */
export function segmentSides(db: Database, scope: Scope, dim: CompareDim, pair: [string, string]) {
  const base = applyScope(db.transactions, { ...scope, [DIM_SCOPE[dim]]: undefined }, { ignoreStatus: true });
  const [a, b] = pair.map((v) => { const tx = base.filter((t) => String(t[dim]) === v); return { label: v, tx, s: summarize(tx) }; });
  const diff = a.s.successRate === null || b.s.successRate === null ? null : (a.s.successRate - b.s.successRate) * 100;
  return { a, b, diff };
}
