import type { Database, Incident, Transaction } from './types';

const MIN = 60_000;
/** Errors worth retrying: the path failed, not the customer. Declines are never retried. */
export const TRANSIENT = ['ISSUER_TIMEOUT', 'TLS_HANDSHAKE_FAILED', 'NETWORK_ERROR'];
/** New payments on the affected path needed after the fix before recovery counts as verified. */
export const OBSERVE_MIN = 8;

export type StepKey = 'reroute' | 'rollback' | 'retry' | 'notify' | 'restore';

/** Payments inside the incident's confirmed segment (e.g. Kestrel · Meridian Bank · Card). */
export const inSegment = (inc: Pick<Incident, 'dims'>) => (t: Transaction) =>
  Object.entries(inc.dims).every(([k, v]) => String(t[k as keyof Transaction]) === v);

/** Payments that would have taken the failing path: the incident's method, or its gateway when no method is part of it. */
export const onPath = (inc: Pick<Incident, 'dims' | 'gateway'>) => (t: Transaction) =>
  inc.dims.method ? t.method === inc.dims.method : t.gateway === inc.gateway;

/** Newest-first payments at or after `from`. The array is sorted newest first, so this stops early. */
export function since(db: Pick<Database, 'transactions'>, from: number): Transaction[] {
  const out: Transaction[] = [];
  for (const t of db.transactions) {
    if (t.ts < from) break;
    out.push(t);
  }
  return out;
}

export interface IncidentStatus {
  inc: Incident;
  /** Each playbook step is done only when its action is recorded against the confirmed target. */
  steps: Record<StepKey, boolean>;
  /** Failed, transient, not yet retried: exactly what Retry will act on. */
  recoverable: Transaction[];
  /** Payments in the segment that are still failed. */
  remaining: number;
  /** Merchants with failed (or retried) payments in the segment. */
  merchants: string[];
  /** Before / after on the affected path, measured on payments that arrived after the first fix (frozen once resolved). */
  evidence: { n: number; failed: number; rate: number | null; before: number; target: number; pass: boolean };
  resolved: boolean;
  /** After resolution: new failures in the segment, reported separately — they never reopen the closed record. */
  since?: { failed: Transaction[]; recoverable: Transaction[] };
}

/**
 * Where an incident stands, derived only from recorded actions and from payments observed after the
 * fix. "Resolved" needs every step recorded against the original target plus recovery evidence.
 */
export function incidentStatus(db: Database): IncidentStatus | undefined {
  const inc = db.incident;
  if (!inc) return undefined;
  const seg = inSegment(inc);
  if (inc.resolvedAt && inc.verified) {
    // A resolved incident is a historical record: all five steps were recorded and recovery was verified.
    const after = since(db, inc.resolvedAt + 1).filter((t) => seg(t) && t.status === 'failed');
    const v = inc.verified;
    return {
      inc, steps: { reroute: true, rollback: true, retry: true, notify: true, restore: true }, recoverable: [], remaining: v.remaining,
      merchants: [...db.notifiedMerchants].sort(),
      evidence: { n: v.n, failed: v.failed, rate: v.rate, before: v.before, target: Math.max(0.08, 2.5 * inc.baselineRate), pass: true },
      resolved: true,
      since: { failed: after, recoverable: after.filter((t) => !t.retried && TRANSIENT.includes(t.errorCode ?? '')) },
    };
  }
  const start = (inc.onset ?? inc.confirmedAt - 180 * MIN) - 15 * MIN;
  // The incident's own payments run from the onset until the first fix; later failures are background noise
  // that the recovery check measures — they never reopen Retry or Notify.
  const until = inc.fixedAt ?? Infinity;
  const segTx = since(db, start).filter((t) => seg(t) && t.ts < until);
  const failed = segTx.filter((t) => t.status === 'failed');
  // Retryable: transient failures not yet retried — or retried while the path was still broken (they get
  // one more attempt once it is fixed).
  const recoverable = failed.filter((t) => TRANSIENT.includes(t.errorCode ?? '') && (!t.retried || (!!inc.fixedAt && (t.retriedAt ?? 0) <= inc.fixedAt)));
  const merchants = [...new Set(segTx.filter((t) => t.status === 'failed' || t.retried).map((t) => t.merchant))].sort();
  const has = (k: StepKey) => inc.actions.some((a) => a.kind === k);
  const steps: Record<StepKey, boolean> = {
    reroute: has('reroute'),
    rollback: has('rollback'),
    retry: has('retry') && recoverable.length === 0,
    notify: has('notify') && merchants.every((m) => db.notifiedMerchants.includes(m)),
    restore: has('restore'),
  };

  const path = onPath(inc);
  const during = since(db, inc.onset ?? start).filter((t) => path(t) && t.ts < (inc.fixedAt ?? db.now));
  const before = during.length ? during.filter((t) => t.status === 'failed').length / during.length : inc.failRate;
  const observed = inc.fixedAt ? since(db, inc.fixedAt + 1).filter(path) : [];
  const obsFailed = observed.filter((t) => t.status === 'failed').length;
  const rate = observed.length ? obsFailed / observed.length : null;
  const target = Math.max(0.08, 2.5 * inc.baselineRate);
  const pass = observed.length >= OBSERVE_MIN && rate !== null && rate <= target;

  return {
    inc, steps, recoverable, remaining: failed.length, merchants,
    evidence: { n: observed.length, failed: obsFailed, rate, before, target, pass },
    resolved: Object.values(steps).every(Boolean) && pass,
  };
}

/** "3m 12s", "1h 4m": elapsed time for outcomes. */
export function duration(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}
