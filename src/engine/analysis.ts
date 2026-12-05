import type { OpsEvent, Transaction } from '../data/types';
import { ERROR_CODES } from '../data/generate';
import { hasOutcome } from '../data/query';
export { vsNormal } from '../data/query';

type Dim = 'gateway' | 'bank' | 'method' | 'errorCode' | 'region' | 'merchant';
const DIMS: Dim[] = ['gateway', 'bank', 'method', 'region', 'merchant'];

export interface Cluster {
  dims: Partial<Record<Dim, string>>;
  label: string;
  failed: number;
  /** Payments in the segment with an outcome: the failure rate's denominator (pending payments have none yet). */
  total: number;
  failRate: number;
  /** The segment's own failure rate over the history given (the previous 7 days); null when it has fewer than
   *  MIN_HISTORY settled payments there — then there is no "normal" to compare with, and no lift is claimed. */
  baselineRate: number | null;
  /** What the baseline was measured on. */
  history: { failed: number; settled: number };
  /** How many times worse than its baseline; null without one. */
  lift: number | null;
  shareOfFailures: number;
  topError?: string;
  score: number;
}

/** Settled payments a segment needs in its history before its failure rate there counts as "normal". */
export const MIN_HISTORY = 20;

/**
 * Root-cause candidate search: scan single dimensions and pairs of dimensions in the
 * scoped window, compare each segment's failure rate to its own historical baseline,
 * and rank segments that explain many failures with a large lift.
 * Rates count only payments with an outcome, the same definition as every other rate in the console.
 */
/**
 * History indexed by segment, kept across live ticks: new payments land in the window, never in the history, so the
 * same history (same key) is not re-indexed every couple of seconds. The caller's key names the history exactly.
 */
const historyIndexes = new Map<string, Map<string, Map<string, { n: number; f: number }>>>();

export function findRootCauses(allWindowTx: Transaction[], allBaselineTx: Transaction[], limit = 4, historyKey?: string): Cluster[] {
  const windowTx = allWindowTx.filter(hasOutcome), baselineTx = allBaselineTx.filter(hasOutcome);
  const failedTotal = windowTx.filter((t) => t.status === 'failed').length || 1;
  // Ranking still needs a reference for a segment without history: the whole history's rate (or 3 % without
  // any). It only orders candidates; it is never shown as the segment's baseline.
  const allFailed = baselineTx.filter((t) => t.status === 'failed').length;
  const reference = baselineTx.length >= MIN_HISTORY ? allFailed / baselineTx.length : 0.03;
  const keyOf = (t: Transaction, dims: Dim[]) => dims.map((d) => t[d] ?? '').join('|');
  const combos: Dim[][] = [];
  DIMS.forEach((a, i) => { combos.push([a]); DIMS.slice(i + 1).forEach((b) => combos.push([a, b])); });
  combos.push(['gateway', 'bank', 'method']);

  // Baseline indexed by segment once per dimension combo (one pass), instead of rescanning it per segment.
  let baseIndex = historyKey ? historyIndexes.get(historyKey) : undefined;
  if (!baseIndex) {
    baseIndex = new Map();
    if (historyKey) {
      historyIndexes.set(historyKey, baseIndex);
      if (historyIndexes.size > 8) historyIndexes.delete(historyIndexes.keys().next().value!);
    }
  }
  const index = baseIndex;
  const baseRate = (dims: Dim[], key: string) => {
    const id = dims.join(',');
    let idx = index.get(id);
    if (!idx) {
      idx = new Map();
      for (const t of baselineTx) {
        const k = keyOf(t, dims);
        const c = idx.get(k) ?? idx.set(k, { n: 0, f: 0 }).get(k)!;
        c.n++;
        if (t.status === 'failed') c.f++;
      }
      index.set(id, idx);
    }
    const c = idx.get(key);
    return { failed: c?.f ?? 0, settled: c?.n ?? 0 };
  };

  const clusters: Cluster[] = [];
  for (const dims of combos) {
    const groups = new Map<string, Transaction[]>();
    for (const t of windowTx) {
      const k = keyOf(t, dims);
      (groups.get(k) ?? groups.set(k, []).get(k)!).push(t);
    }
    for (const [key, list] of groups) {
      const failed = list.filter((t) => t.status === 'failed');
      if (failed.length < 3) continue;
      const failRate = failed.length / list.length;
      const history = baseRate(dims, key);
      const baselineRate = history.settled >= MIN_HISTORY ? history.failed / history.settled : null;
      // (A floor keeps a spotless history from turning one failure into an infinite lift.)
      const lift = baselineRate === null ? null : failRate / Math.max(0.005, baselineRate);
      const ranked = lift ?? failRate / Math.max(0.005, reference);
      const share = failed.length / failedTotal;
      const errCounts = new Map<string, number>();
      failed.forEach((t) => t.errorCode && errCounts.set(t.errorCode, (errCounts.get(t.errorCode) ?? 0) + 1));
      const topError = [...errCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
      const values = key.split('|');
      const dimMap = Object.fromEntries(dims.map((d, i) => [d, values[i]])) as Cluster['dims'];
      // Reward explaining many failures (share) and being anomalous (lift); mildly prefer specificity.
      const score = share * Math.log2(1 + ranked) * (1 + 0.15 * (dims.length - 1));
      clusters.push({
        dims: dimMap, label: values.join(' · '), failed: failed.length, total: list.length,
        failRate, baselineRate, history, lift, shareOfFailures: share, topError, score,
      });
    }
  }
  clusters.sort((a, b) => b.score - a.score);
  // Drop clusters that are strict generalisations of a better-ranked one with similar share.
  const out: Cluster[] = [];
  for (const c of clusters) {
    if (out.some((o) => isSubsetOf(c, o) || isSubsetOf(o, c))) continue;
    out.push(c);
    if (out.length >= limit) break;
  }
  return out;
}

function isSubsetOf(a: Cluster, b: Cluster) {
  return Object.entries(a.dims).every(([k, v]) => b.dims[k as Dim] === v);
}

const n = (x: number) => x.toLocaleString('en-IN');
/** "61 of 124 settled payments failed (49%)": the rate with what it was measured on. */
export const rateCounts = (failed: number, settled: number) => `${n(failed)} of ${n(settled)} settled payment${settled === 1 ? '' : 's'} failed (${settled ? ((failed / settled) * 100).toFixed(0) : 0}%)`;
/** "3.3% over the previous 7 days (14 of 420)", or why there is nothing to compare with. */
export const baselineText = (c: Pick<Cluster, 'baselineRate' | 'history'>) => c.baselineRate === null
  ? `no history to compare with (${n(c.history.settled)} settled payment${c.history.settled === 1 ? '' : 's'} in the previous 7 days, ${MIN_HISTORY} needed)`
  : `${(c.baselineRate * 100).toFixed(1)}% over the previous 7 days (${n(c.history.failed)} of ${n(c.history.settled)})`;

/** The diagnosis with what every figure was measured on; `window` names the period the counts cover ("Last 24h"). */
export function describeCluster(c: Cluster, window?: string) {
  const err = c.topError ? ` Mostly ${c.topError} (${ERROR_CODES[c.topError] ?? 'unknown'}).` : '';
  const vs = c.lift === null ? `; ${baselineText(c)}` : ` vs ${baselineText(c)}, ${c.lift.toFixed(1)}× its usual rate`;
  return `${Math.round(c.shareOfFailures * 100)}% of failures come from ${c.label}. ${window ? `${window}: ` : ''}${rateCounts(c.failed, c.total)}${vs}.${err}`;
}

/**
 * Failure onset via binomial change-point detection: try every 5-minute boundary and pick the
 * split that maximises the log-likelihood gain of "two failure rates" over "one rate".
 * Robust to low-traffic noise (e.g. a couple of failures at 3 AM), unlike threshold rules.
 */
export function detectOnset(tx: Transaction[], from: number, to: number, prior: Transaction[] = []): number | undefined {
  const sorted = tx.filter((t) => t.ts >= from && t.ts <= to && hasOutcome(t)).sort((a, b) => a.ts - b.ts);
  const Fw = sorted.filter((t) => t.status === 'failed').length;
  if (sorted.length < 30 || Fw < 5) return undefined;
  // The same segment's earlier days (if given) always sit on the "before" side: a quiet night leaves only a
  // handful of payments ahead of the spike, and the usual rate still has to come from somewhere.
  const settledPrior = prior.filter(hasOutcome);
  const P = settledPrior.length, PF = settledPrior.filter((t) => t.status === 'failed').length;
  const N = sorted.length + P, F = Fw + PF;
  const ll = (f: number, n: number) => {
    if (!n) return 0;
    const p = Math.min(Math.max(f / n, 1e-6), 1 - 1e-6);
    return f * Math.log(p) + (n - f) * Math.log(1 - p);
  };
  const base = ll(F, N);
  const cands: { t: number; gain: number }[] = [];
  let i = 0, fBefore = PF;
  for (let t = from + 30 * 60_000; t < to - 15 * 60_000; t += 5 * 60_000) {
    while (i < sorted.length && sorted[i].ts < t) { if (sorted[i].status === 'failed') fBefore++; i++; }
    const n1 = P + i, n2 = N - n1, f2 = F - fBefore;
    // A quiet night can leave only a handful of payments before the spike; that is still a clean "before".
    if (n1 < 5 || n2 < 15) continue;
    if (f2 / n2 < 2 * Math.max(fBefore / n1, 0.005)) continue; // only rate *increases* count as onset
    const gain = ll(fBefore, n1) + ll(f2, n2) - base;
    cands.push({ t, gain });
  }
  const best = Math.max(-Infinity, ...cands.map((c) => c.gain));
  if (best <= 6) return undefined;
  // Sparse traffic makes several boundaries near-equally likely; take the latest one within a
  // 2-nat likelihood interval of the best, which lands on the first failures instead of the quiet gap.
  return cands.filter((c) => c.gain >= best - 2).reduce((a, b) => (b.t > a.t ? b : a)).t;
}

export interface CorrelatedEvent { event: OpsEvent; relevance: number; raw: number; why: string; role: 'likely cause' | 'symptom' | 'context' }

/**
 * Ranks ops events by closeness to the failure onset and overlap with the suspected cluster.
 * Being close in time is not enough to be a "likely cause": a change has to be linked to the failing segment — it
 * comes from, or mentions, its gateway, bank, method, region or merchant (or the gateway carrying its failures).
 * An unlinked change near the onset stays on the timeline as context, saying it has no link, so the playbook never
 * offers to roll back something that has nothing to do with the failures.
 */
export function correlateEvents(events: OpsEvent[], onset: number | undefined, cluster: Cluster | undefined, now: number, also: string[] = []): CorrelatedEvent[] {
  const ref = onset ?? now - 2 * 3_600_000;
  // `also`: names the failures point to without being part of the segment (the gateway carrying most of them).
  const terms = [...new Set([...(cluster ? Object.values(cluster.dims).map((v) => v!.toLowerCase()) : []), ...also.map((v) => v.toLowerCase())])];
  return events
    .filter((e) => e.ts >= ref - 6 * 3_600_000 && e.kind !== 'action')
    .map((e) => {
      const minutes = (e.ts - ref) / 60_000;
      // Changes shortly *before* onset are the most suspicious; alerts shortly after confirm it.
      const timeScore = minutes <= 0 ? Math.exp(minutes / 30) : Math.exp(-minutes / 60) * 0.7;
      const text = `${e.source} ${e.title} ${e.detail}`.toLowerCase();
      const hits = terms.filter((t) => text.includes(t.split(' ')[0]));
      const kindWeight = e.kind === 'deploy' || e.kind === 'config' ? 1.3 : e.kind === 'alert' ? 1 : 0.6;
      const raw = timeScore * kindWeight * (1 + 0.6 * hits.length) * 0.75;
      const relevance = Math.min(1, raw);
      // The onset is an estimate (5-minute grid, and a stray failure just before the spike pulls it earlier),
      // so a change up to 15 minutes after it still counts.
      const change = e.kind === 'deploy' || e.kind === 'config';
      const near = minutes <= 15 && minutes > -120;
      const role: CorrelatedEvent['role'] = change && near && hits.length > 0 ? 'likely cause'
        : (e.kind === 'alert' || e.kind === 'incident' || e.kind === 'traffic') && minutes >= 0 ? 'symptom' : 'context';
      const rel = Math.abs(minutes) < 1 ? 'at the onset' : minutes <= 0 ? `${Math.round(-minutes)} min before onset` : `${Math.round(minutes)} min after onset`;
      const why = `${rel}${hits.length ? ` · mentions ${hits.join(', ')}` : ''}${change ? (near && !hits.length ? ' · change event, no link to the failing segment' : ' · change event') : ''}`;
      return { event: e, relevance, raw, why, role };
    })
    .filter((c) => c.relevance > 0.05)
    .sort((a, b) => b.raw - a.raw);
}
