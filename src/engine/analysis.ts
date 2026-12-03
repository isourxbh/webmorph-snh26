import type { OpsEvent, Transaction } from '../data/types';
import { ERROR_CODES } from '../data/generate';

type Dim = 'gateway' | 'bank' | 'method' | 'errorCode' | 'region' | 'merchant';
const DIMS: Dim[] = ['gateway', 'bank', 'method', 'region', 'merchant'];

export interface Cluster {
  dims: Partial<Record<Dim, string>>;
  label: string;
  failed: number;
  total: number;
  failRate: number;
  baselineRate: number;
  lift: number; // how many times worse than baseline
  shareOfFailures: number;
  topError?: string;
  score: number;
}

/**
 * Root-cause candidate search: scan single dimensions and pairs of dimensions in the
 * scoped window, compare each segment's failure rate to its own historical baseline,
 * and rank segments that explain many failures with a large lift.
 */
export function findRootCauses(windowTx: Transaction[], baselineTx: Transaction[], limit = 4): Cluster[] {
  const failedTotal = windowTx.filter((t) => t.status === 'failed').length || 1;
  const keyOf = (t: Transaction, dims: Dim[]) => dims.map((d) => t[d] ?? '').join('|');
  const combos: Dim[][] = [];
  DIMS.forEach((a, i) => { combos.push([a]); DIMS.slice(i + 1).forEach((b) => combos.push([a, b])); });
  combos.push(['gateway', 'bank', 'method']);

  // Baseline indexed by segment once per dimension combo (one pass), instead of rescanning it per segment.
  const baseIndex = new Map<Dim[], Map<string, { n: number; f: number }>>();
  const baseRate = (dims: Dim[], key: string) => {
    let idx = baseIndex.get(dims);
    if (!idx) {
      idx = new Map();
      for (const t of baselineTx) {
        const k = keyOf(t, dims);
        const c = idx.get(k) ?? idx.set(k, { n: 0, f: 0 }).get(k)!;
        c.n++;
        if (t.status === 'failed') c.f++;
      }
      baseIndex.set(dims, idx);
    }
    const c = idx.get(key);
    return c && c.n >= 20 ? c.f / c.n : 0.03;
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
      const baselineRate = Math.max(0.005, baseRate(dims, key));
      const lift = failRate / baselineRate;
      const share = failed.length / failedTotal;
      const errCounts = new Map<string, number>();
      failed.forEach((t) => t.errorCode && errCounts.set(t.errorCode, (errCounts.get(t.errorCode) ?? 0) + 1));
      const topError = [...errCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
      const values = key.split('|');
      const dimMap = Object.fromEntries(dims.map((d, i) => [d, values[i]])) as Cluster['dims'];
      // Reward explaining many failures (share) and being anomalous (lift); mildly prefer specificity.
      const score = share * Math.log2(1 + lift) * (1 + 0.15 * (dims.length - 1));
      clusters.push({
        dims: dimMap, label: values.join(' · '), failed: failed.length, total: list.length,
        failRate, baselineRate, lift, shareOfFailures: share, topError, score,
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

export function describeCluster(c: Cluster) {
  const err = c.topError ? ` — mostly ${c.topError} (${ERROR_CODES[c.topError] ?? 'unknown'})` : '';
  return `${Math.round(c.shareOfFailures * 100)}% of failures come from ${c.label}, failing at ${(c.failRate * 100).toFixed(0)}% vs a ${(c.baselineRate * 100).toFixed(1)}% baseline (${c.lift.toFixed(1)}×)${err}.`;
}

/**
 * Failure onset via binomial change-point detection: try every 5-minute boundary and pick the
 * split that maximises the log-likelihood gain of "two failure rates" over "one rate".
 * Robust to low-traffic noise (e.g. a couple of failures at 3 AM), unlike threshold rules.
 */
export function detectOnset(tx: Transaction[], from: number, to: number, prior: Transaction[] = []): number | undefined {
  const sorted = tx.filter((t) => t.ts >= from && t.ts <= to).sort((a, b) => a.ts - b.ts);
  const Fw = sorted.filter((t) => t.status === 'failed').length;
  if (sorted.length < 30 || Fw < 5) return undefined;
  // The same segment's earlier days (if given) always sit on the "before" side: a quiet night leaves only a
  // handful of payments ahead of the spike, and the usual rate still has to come from somewhere.
  const P = prior.length, PF = prior.filter((t) => t.status === 'failed').length;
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

/** Ranks ops events by closeness to the failure onset and overlap with the suspected cluster. */
export function correlateEvents(events: OpsEvent[], onset: number | undefined, cluster: Cluster | undefined, now: number, also: string[] = []): CorrelatedEvent[] {
  const ref = onset ?? now - 2 * 3_600_000;
  // `also`: names the failures point to without being part of the segment (the gateway carrying most of them).
  const terms = [...(cluster ? Object.values(cluster.dims).map((v) => v!.toLowerCase()) : []), ...also.map((v) => v.toLowerCase())];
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
      // so a change up to 15 minutes after it still counts as a likely cause.
      const role: CorrelatedEvent['role'] = (e.kind === 'deploy' || e.kind === 'config') && minutes <= 15 && minutes > -120 ? 'likely cause'
        : (e.kind === 'alert' || e.kind === 'incident' || e.kind === 'traffic') && minutes >= 0 ? 'symptom' : 'context';
      const rel = Math.abs(minutes) < 1 ? 'at the onset' : minutes <= 0 ? `${Math.round(-minutes)} min before onset` : `${Math.round(minutes)} min after onset`;
      const why = `${rel}${hits.length ? ` · mentions ${hits.join(', ')}` : ''}${e.kind === 'deploy' ? ' · change event' : ''}`;
      return { event: e, relevance, raw, why, role };
    })
    .filter((c) => c.relevance > 0.05)
    .sort((a, b) => b.raw - a.raw);
}
