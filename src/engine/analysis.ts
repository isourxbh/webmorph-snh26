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

  const baseRate = (dims: Dim[], key: string) => {
    let n = 0, f = 0;
    for (const t of baselineTx) if (keyOf(t, dims) === key) { n++; if (t.status === 'failed') f++; }
    return n >= 20 ? f / n : 0.03;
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

/** First 15-minute bucket where failure rate exceeds 3× the window's median bucket. */
export function detectOnset(tx: Transaction[], from: number, to: number): number | undefined {
  const size = 15 * 60_000;
  const buckets: { t: number; n: number; f: number }[] = [];
  for (let t = from; t < to; t += size) buckets.push({ t, n: 0, f: 0 });
  for (const t of tx) {
    const i = Math.floor((t.ts - from) / size);
    if (i >= 0 && i < buckets.length) { buckets[i].n++; if (t.status === 'failed') buckets[i].f++; }
  }
  const rates = buckets.filter((b) => b.n >= 4).map((b) => b.f / b.n).sort((a, b) => a - b);
  const median = rates[Math.floor(rates.length / 2)] ?? 0.03;
  const threshold = Math.max(0.08, median * 3);
  // Require two consecutive hot buckets to avoid flagging noise.
  for (let i = 0; i < buckets.length - 1; i++) {
    const a = buckets[i], b = buckets[i + 1];
    if (a.n >= 4 && a.f / a.n > threshold && b.n >= 4 && b.f / b.n > threshold) return a.t;
  }
  return undefined;
}

export interface CorrelatedEvent { event: OpsEvent; relevance: number; why: string }

/** Ranks ops events by closeness to the failure onset and overlap with the suspected cluster. */
export function correlateEvents(events: OpsEvent[], onset: number | undefined, cluster: Cluster | undefined, now: number): CorrelatedEvent[] {
  const ref = onset ?? now - 2 * 3_600_000;
  const terms = cluster ? Object.values(cluster.dims).map((v) => v!.toLowerCase()) : [];
  return events
    .filter((e) => e.ts >= ref - 6 * 3_600_000 && e.kind !== 'action')
    .map((e) => {
      const minutes = (e.ts - ref) / 60_000;
      // Changes shortly *before* onset are the most suspicious; alerts shortly after confirm it.
      const timeScore = minutes <= 0 ? Math.exp(minutes / 30) : Math.exp(-minutes / 60) * 0.7;
      const text = `${e.source} ${e.title} ${e.detail}`.toLowerCase();
      const hits = terms.filter((t) => text.includes(t.split(' ')[0]));
      const kindWeight = e.kind === 'deploy' || e.kind === 'config' ? 1.3 : e.kind === 'alert' ? 1 : 0.6;
      const relevance = Math.min(1, timeScore * kindWeight * (1 + 0.6 * hits.length) * 0.75);
      const rel = minutes <= 0 ? `${Math.round(-minutes)} min before onset` : `${Math.round(minutes)} min after onset`;
      const why = `${rel}${hits.length ? ` · mentions ${hits.join(', ')}` : ''}${e.kind === 'deploy' ? ' · change event' : ''}`;
      return { event: e, relevance, why };
    })
    .filter((c) => c.relevance > 0.05)
    .sort((a, b) => b.relevance - a.relevance);
}
