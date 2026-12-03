import type { Database, Incident, Transaction } from './types';
import { hasOutcome } from './query';

const MIN = 60_000;
/** Errors worth retrying: the path failed, not the customer. Declines are never retried. */
export const TRANSIENT = ['ISSUER_TIMEOUT', 'TLS_HANDSHAKE_FAILED', 'NETWORK_ERROR'];
/** New payments on the affected path needed after the fix before recovery counts as verified. */
export const OBSERVE_MIN = 8;

export type StepKey = 'reroute' | 'rollback' | 'escalate' | 'retry' | 'notify' | 'restore';
/**
 * The steps an incident needs. Step two follows the evidence: roll back the change linked to the failing segment
 * when there is one; otherwise there is nothing of ours to roll back, and the gateway is given the evidence.
 */
export const stepsFor = (inc: Pick<Incident, 'suspect'>): StepKey[] => ['reroute', inc.suspect ? 'rollback' : 'escalate', 'retry', 'notify', 'restore'];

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

/** A segment from the onset on (until `until`): failed of settled — "how bad is it since it began". */
export function sinceOnset(db: Pick<Database, 'transactions'>, dims: Incident['dims'], onset: number, until = Infinity) {
  const seg = inSegment({ dims });
  const xs = since(db, onset).filter((t) => seg(t) && hasOutcome(t) && t.ts < until);
  return { failed: xs.filter((t) => t.status === 'failed').length, settled: xs.length };
}

export interface IncidentStatus {
  inc: Incident;
  /** The steps this incident needs (stepsFor), in order. */
  required: StepKey[];
  /** Each playbook step is done only when its action is recorded against the confirmed target. */
  steps: Record<StepKey, boolean>;
  /** Failed, transient, not yet retried: exactly what Retry will act on. */
  recoverable: Transaction[];
  /** Payments in the segment that are still failed. */
  remaining: number;
  /** Merchants with failed (or retried) payments in the segment. */
  merchants: string[];
  /** Before / after on the affected path, measured on payments that arrived after the first fix (frozen once resolved). */
  evidence: { n: number; failed: number; rate: number | null; before: number; beforeOf?: { failed: number; settled: number }; target: number; pass: boolean };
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
  const required = stepsFor(inc);
  if (inc.resolvedAt && inc.verified) {
    // A resolved incident is a historical record: every step it needed was recorded and recovery was verified.
    const after = since(db, inc.resolvedAt + 1).filter((t) => seg(t) && t.status === 'failed');
    const v = inc.verified;
    const all: StepKey[] = ['reroute', 'rollback', 'escalate', 'retry', 'notify', 'restore'];
    return {
      inc, required, steps: Object.fromEntries(all.map((k) => [k, required.includes(k)])) as Record<StepKey, boolean>, recoverable: [], remaining: v.remaining,
      merchants: [...db.notifiedMerchants].sort(),
      evidence: { n: v.n, failed: v.failed, rate: v.rate, before: v.before, target: recoveryTarget(inc), pass: true },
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
    escalate: has('escalate'),
    retry: has('retry') && recoverable.length === 0,
    notify: has('notify') && merchants.every((m) => db.notifiedMerchants.includes(m)),
    restore: has('restore'),
  };

  const path = onPath(inc);
  // Rates over payments with an outcome, like every other rate (a payment still pending proves nothing yet).
  const during = since(db, inc.onset ?? start).filter((t) => path(t) && hasOutcome(t) && t.ts < (inc.fixedAt ?? db.now));
  const duringFailed = during.filter((t) => t.status === 'failed').length;
  const before = during.length ? duringFailed / during.length : inc.failRate;
  const observed = inc.fixedAt ? since(db, inc.fixedAt + 1).filter((t) => path(t) && hasOutcome(t)) : [];
  const obsFailed = observed.filter((t) => t.status === 'failed').length;
  const rate = observed.length ? obsFailed / observed.length : null;
  const target = recoveryTarget(inc);
  const pass = observed.length >= OBSERVE_MIN && rate !== null && rate <= target;

  return {
    inc, required, steps, recoverable, remaining: failed.length, merchants,
    evidence: { n: observed.length, failed: obsFailed, rate, before, beforeOf: during.length ? { failed: duringFailed, settled: during.length } : undefined, target, pass },
    resolved: required.every((k) => steps[k]) && pass,
  };
}

/** Back to normal: at most 2.5× the segment's usual failure rate, and never stricter than 8 % (a few payments are
 *  a small sample). Without a usual rate to compare with, the 8 % floor is the target. */
export const recoveryTarget = (inc: Pick<Incident, 'baselineRate'>) => Math.max(0.08, 2.5 * (inc.baselineRate ?? 0));

/** "3m 12s", "1h 4m": elapsed time for outcomes. */
export function duration(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}
