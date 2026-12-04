import { useSyncExternalStore } from 'react';
import { generateDatabase, pendingTotals, type Scenario } from './generate';
import { attemptsOf, vsNormal } from './query';
import { incidentStatus } from './incident';
import type {
  Attempt, Database, Dispute, Incident, IncidentAction, OpsEvent, PaymentMethod, Receipt, Refund, Region, Settlement, Transaction,
} from './types';

/**
 * In-browser "API": a single immutable database snapshot plus mutation functions.
 * Each mutation produces a new snapshot so React re-renders via useSyncExternalStore.
 * The shape mirrors what a REST backend would expose, so it can be swapped for fetch() calls.
 *
 * The simulation persists with the workflow: the seeded base data is rebuilt from (genNow, seed)
 * and everything that changed since — actions, receipts, decisions, the incident, live payments —
 * is saved alongside, so a reload never keeps a checkmark while losing the work behind it.
 */
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SIM_KEY = 'webmorph.sim.v1';
/** A saved simulation older than this starts fresh, so a returning visitor gets the live incident again. */
const MAX_AGE = 6 * HOUR;
/** Retention: payments older than this window (or beyond the cap) are dropped as the live feed grows. */
const RETAIN = 15 * DAY;
const MAX_TX = 60_000;
/** Live payments kept in a saved snapshot (newest first). */
const SNAP_LIVE = 4000;

const hasStorage = () => typeof localStorage !== 'undefined';

/** Sequence for live payment ids (TXL…); restored snapshots continue after their highest id. */
let liveSeq = 0;
/** The running simulation. Initialised at the end of this module, once every helper below exists. */
let db: Database;
const listeners = new Set<() => void>();

function initial(): Database {
  if (hasStorage()) {
    try {
      const snap = JSON.parse(localStorage.getItem(SIM_KEY) ?? 'null') as SimSnapshot | null;
      if (snap?.v === 1 && Date.now() - snap.savedAt < MAX_AGE) return fromSnapshot(snap);
    } catch { /* corrupt or old: start fresh */ }
  }
  return generateDatabase();
}

// ---------------------------------------------------------------- persistence

let saveTimer: ReturnType<typeof setTimeout> | undefined;
let lastSave = 0;
function scheduleSave(soon: boolean) {
  if (!hasStorage()) return;
  if (saveTimer) { if (!soon) return; clearTimeout(saveTimer); }
  const wait = soon ? 250 : Math.max(250, 15_000 - (Date.now() - lastSave));
  saveTimer = setTimeout(saveNow, wait);
}
function saveNow() {
  saveTimer = undefined;
  lastSave = Date.now();
  try { localStorage.setItem(SIM_KEY, JSON.stringify(toSnapshot(db))); } catch { /* quota: keep running in memory */ }
}
if (typeof window !== 'undefined') window.addEventListener('pagehide', () => { if (saveTimer) { clearTimeout(saveTimer); saveNow(); } });

function commit(next: Database, opts: { save?: 'soon' | 'later' } = { save: 'soon' }) {
  db = settleIncident(pendingTotals(next));
  listeners.forEach((l) => l());
  if (opts.save) scheduleSave(opts.save === 'soon');
}

/** Stamps the moment recovery is verified (every step recorded + healthy payments observed after the fix). */
function settleIncident(d: Database): Database {
  if (!d.incident || d.incident.resolvedAt) return d;
  const st = incidentStatus(d);
  if (!st?.resolved) return d;
  const ev = st.evidence;
  const incident = { ...d.incident, resolvedAt: Math.max(Date.now(), d.now), verified: { n: ev.n, failed: ev.failed, rate: ev.rate ?? 0, before: ev.before, remaining: st.remaining } };
  return {
    ...d, incident,
    events: logAction(d, `Recovery verified · ${incident.id}`, `${ev.n} payments on the affected path since the fix, ${ev.failed} failed (${Math.round((ev.rate ?? 0) * 1000) / 10}%). Incident resolved.`),
  };
}

/** A live payment, packed; the tries are a later addition, so snapshots saved before them still load. */
type TxTuple = [string, number, number, PaymentMethod, Transaction['status'], string, string, string, Region, string | null, number, number, string, number, Attempt[]?];
function packTx(t: Transaction): TxTuple {
  const a: TxTuple = [t.id, t.ts, t.amount, t.method, t.status, t.merchant, t.gateway, t.bank, t.region, t.errorCode ?? null, t.latencyMs, t.riskScore, t.customerId, t.retried ? t.retriedAt ?? 1 : 0];
  if (t.attempts) a.push(t.attempts);
  return a;
}
function unpackTx(a: TxTuple): Transaction {
  return {
    id: a[0], ts: a[1], amount: a[2], method: a[3], status: a[4], merchant: a[5], gateway: a[6], bank: a[7], region: a[8],
    errorCode: a[9] ?? undefined, latencyMs: a[10], riskScore: a[11], customerId: a[12], ...(a[13] ? { retried: true, retriedAt: a[13] } : {}),
    ...(a[14] ? { attempts: a[14] } : {}),
  };
}

/** Everything needed to rebuild a simulation exactly: seed + generation time, and what changed since. */
export interface SimSnapshot {
  v: 1;
  savedAt: number;
  simId: string;
  genNow: number;
  seed: number;
  scenario?: Scenario;
  gateways: Database['gateways'];
  settlements: Settlement[];
  disputes: Dispute[];
  refunds: Refund[];
  blockedCustomers: string[];
  allowedCustomers: string[];
  notifiedMerchants: string[];
  incident?: Incident;
  receipts: Receipt[];
  actions: OpsEvent[];
  /** Base payments changed by retries: id, status, error code, retried at, every try (missing in older snapshots). */
  patches: [string, Transaction['status'], string | null, number?, Attempt[]?][];
  live: TxTuple[];
}

export function toSnapshot(d: Database): SimSnapshot {
  return {
    v: 1, savedAt: Date.now(), simId: d.simId, genNow: d.genNow, seed: d.seed, scenario: d.scenario,
    gateways: d.gateways, settlements: d.settlements, disputes: d.disputes, refunds: d.refunds,
    blockedCustomers: d.blockedCustomers, allowedCustomers: d.allowedCustomers, notifiedMerchants: d.notifiedMerchants,
    incident: d.incident, receipts: d.receipts, actions: d.events.filter((e) => e.kind === 'action'),
    patches: d.transactions.filter((t) => t.retried && !t.id.startsWith('TXL')).map((t) => (t.attempts ? [t.id, t.status, t.errorCode ?? null, t.retriedAt, t.attempts] : [t.id, t.status, t.errorCode ?? null, t.retriedAt])),
    live: d.transactions.filter((t) => t.id.startsWith('TXL')).slice(0, SNAP_LIVE).map(packTx),
  };
}

export function fromSnapshot(s: SimSnapshot): Database {
  const base = generateDatabase(s.genNow, s.seed, s.scenario ?? 'linked');
  const patch = new Map(s.patches.map(([id, status, code, at, attempts]) => [id, { status, code, at, attempts }]));
  const patched = base.transactions.map((t) => {
    const p = patch.get(t.id);
    if (!p) return t;
    // Saved before tries were kept: the seed still has the first try (time, gateway, error); the retry's gateway is unknown.
    const attempts = p.attempts ?? (t.status === 'failed' ? [attemptsOf(t)[0], { ts: Math.max(p.at ?? t.ts, t.ts), ...(p.status === 'failed' ? { status: 'failed' as const, errorCode: p.code ?? undefined } : { status: 'success' as const }) }] : undefined);
    return { ...t, status: p.status, errorCode: p.code ?? undefined, retried: true, retriedAt: p.at, ...(attempts ? { attempts } : {}) };
  });
  const live = s.live.map(unpackTx);
  liveSeq = Math.max(liveSeq, ...live.map((t) => parseInt(t.id.slice(3), 36) || 0));
  const transactions = [...live, ...patched].sort((a, b) => b.ts - a.ts);
  return retain({
    ...base, simId: s.simId, now: Date.now(), transactions,
    events: [...s.actions, ...base.events].sort((a, b) => b.ts - a.ts),
    gateways: s.gateways, settlements: s.settlements, disputes: s.disputes, refunds: s.refunds,
    blockedCustomers: s.blockedCustomers, allowedCustomers: s.allowedCustomers ?? [], notifiedMerchants: s.notifiedMerchants,
    incident: s.incident, receipts: s.receipts ?? [],
  });
}

/** Drop payments older than the retention window, and cap the array so a long live session stays fast. */
function retain(d: Database): Database {
  const cutoff = d.now - RETAIN;
  let end = d.transactions.length;
  while (end > 0 && d.transactions[end - 1].ts < cutoff) end--;
  end = Math.min(end, MAX_TX);
  return end === d.transactions.length ? d : { ...d, transactions: d.transactions.slice(0, end) };
}

// ---------------------------------------------------------------- live stream

function logAction(d: Database, title: string, detail: string, severity: OpsEvent['severity'] = 'info'): OpsEvent[] {
  return [{ id: `EV-A${Date.now()}${Math.random().toString(36).slice(2, 5)}`, ts: Date.now(), kind: 'action', source: 'You', title, detail, severity }, ...d.events];
}

const pick = <T,>(xs: readonly T[]) => xs[Math.floor(Math.random() * xs.length)];
const weighted = <T,>(items: [T, number][]) => {
  let r = Math.random() * items.reduce((s, [, w]) => s + w, 0);
  for (const [v, w] of items) if ((r -= w) <= 0) return v;
  return items[0][0];
};

/**
 * One live payment. Its outcome depends on the CURRENT gateway state, so operator actions
 * (reroute, rollback) visibly change the failure rate as new traffic arrives.
 */
function livePayment(d: Database, ts: number): Transaction {
  const method = weighted<PaymentMethod>([['UPI', 48], ['Card', 30], ['NetBanking', 12], ['Wallet', 10]]);
  const gateway = method === 'Card'
    ? weighted(d.gateways.map((g) => [g.name, Math.max(0.0001, g.routingShare)] as [string, number]))
    : pick(method === 'UPI' ? ['Nimbus', 'Aurora'] : ['Kestrel', 'Nimbus', 'Aurora']);
  const bank = weighted([['Meridian Bank', 32], ['Harbor Bank', 22], ['Summit Bank', 20], ['Lotus Co-op Bank', 12], ['Crescent Bank', 14]]);
  const broken = gateway === 'Kestrel' && method === 'Card' && d.gateways.find((g) => g.name === 'Kestrel')?.status !== 'healthy';
  const fails = broken ? Math.random() < (bank === 'Meridian Bank' ? 0.8 : 0.35) : Math.random() < 0.03;
  const errorCode = fails ? (broken ? pick(['ISSUER_TIMEOUT', 'ISSUER_TIMEOUT', 'TLS_HANDSHAKE_FAILED']) : pick(['INSUFFICIENT_FUNDS', 'BANK_DECLINED', 'NETWORK_ERROR'])) : undefined;
  return {
    id: `TXL${(++liveSeq).toString(36).toUpperCase().padStart(4, '0')}`, ts,
    amount: Math.round(Math.exp(5 + Math.random() * 3.6) / 10) * 10, method, gateway, bank,
    status: fails ? 'failed' : 'success', errorCode,
    latencyMs: broken ? Math.round(2500 + Math.random() * 5000) : Math.round(250 + Math.random() * 650),
    merchant: pick(d.merchants), region: pick<Region>(['North', 'South', 'East', 'West']),
    riskScore: Math.round(Math.random() * Math.random() * 60), customerId: `CUS-${1000 + Math.floor(Math.random() * 9000)}`,
  };
}

export const store = {
  get: () => db,
  /** Append 1–3 live payments and advance the clock (called on an interval by the UI). */
  tick(now = Date.now()) {
    const fresh = Array.from({ length: 1 + Math.floor(Math.random() * 3) }, (_, i) => livePayment(db, now - i * 400));
    commit(retain({ ...db, now, transactions: [...fresh, ...db.transactions] }), { save: 'later' });
  },
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  /** A fresh run of the Kestrel incident (new simulation id, so old progress no longer applies). */
  reset(scenario: Scenario = 'linked') { commit(generateDatabase(Date.now(), 2026, scenario)); },
  snapshot: () => toSnapshot(db),
  /** Replace the running simulation with a saved one (opening a saved workspace). */
  restore(s: SimSnapshot) { commit(fromSnapshot(s)); },
};

export function useDb() {
  return useSyncExternalStore(store.subscribe, store.get);
}

// ---------------------------------------------------------------- Mutations ("API calls")

/** Where an action ran: receipts and derived workflow progress are keyed by this. */
export interface ActionScope { scopeKey: string; scope: string }

function receipt(d: Database, r: Omit<Receipt, 'id' | 'ts'>): Receipt[] {
  return [{ id: `RC-${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 4).toUpperCase()}`, ts: Date.now(), ...r }, ...d.receipts].slice(0, 200);
}

/** Records a playbook step on the confirmed incident — only when it targets the confirmed gateway. */
function onIncident(d: Database, a: IncidentAction, gateway?: string): Incident | undefined {
  const inc = d.incident;
  if (!inc || inc.resolvedAt || (gateway !== undefined && gateway !== inc.gateway)) return inc;
  const fixes = a.kind === 'reroute' || a.kind === 'rollback' || a.kind === 'escalate';
  return { ...inc, actions: [...inc.actions, a], fixedAt: inc.fixedAt ?? (fixes ? a.ts : undefined) };
}

/** The gateway a retry goes through: card traffic moved off a gateway goes where it was moved. */
function retryVia(d: Database, t: Transaction): string {
  if (t.method !== 'Card' || (d.gateways.find((g) => g.name === t.gateway)?.routingShare ?? 1) > 0) return t.gateway;
  if (d.incident?.gateway === t.gateway) return d.incident.failover;
  return [...d.gateways].filter((g) => g.routingShare > 0).sort((a, b) => b.routingShare - a.routingShare)[0]?.name ?? t.gateway;
}

export const api = {
  /**
   * Locks the incident target. Later retries change which segment ranks first; the incident keeps the
   * target, failover gateway and "normal" routing captured here.
   */
  confirmIncident(c: { dims: Incident['dims']; label: string; gateway: string; failRate: number; baselineRate: number | null; sample?: Incident['sample']; onset?: number; suspect?: { title: string; ts: number } }): Incident {
    const d = db;
    if (d.incident && !d.incident.resolvedAt) return d.incident;
    const failover = d.gateways.filter((g) => g.name !== c.gateway && g.status === 'healthy').sort((a, b) => a.routingShare - b.routingShare)[0]?.name ?? 'Aurora';
    const incident: Incident = {
      id: `INC-${(Date.now() % 100_000).toString().padStart(5, '0')}`, dims: c.dims, label: c.label, gateway: c.gateway, failover,
      onset: c.onset, confirmedAt: Date.now(), failRate: c.failRate, baselineRate: c.baselineRate, sample: c.sample,
      routeBefore: Object.fromEntries(d.gateways.map((g) => [g.name, g.routingShare])), suspect: c.suspect,
      actions: [], retried: 0, recovered: 0,
    };
    commit({ ...d, incident, events: logAction(d, `Confirmed incident ${incident.id}`, `${c.label}: ${c.sample ? `${c.sample.failed} of ${c.sample.settled} settled payments failed, ` : ''}${vsNormal(c.failRate, c.baselineRate)}.`, 'warn') });
    return incident;
  },
  /** Retries failed transactions. Recovery is much higher once traffic is off the broken path. */
  retryFailed(ids: string[], opts: { incident?: boolean } = {}) {
    const d = db;
    const kestrel = d.gateways.find((g) => g.name === (d.incident?.gateway ?? 'Kestrel'));
    const fixed = !kestrel || kestrel.status === 'healthy' || kestrel.routingShare === 0;
    let recovered = 0;
    const set = new Set(ids);
    // A retry after the fix is stamped strictly after it (even within the same millisecond), so it never counts as "before the fix".
    const at = Math.max(Date.now(), (d.incident?.fixedAt ?? -1) + 1);
    const transactions = d.transactions.map((t) => {
      if (!set.has(t.id) || t.status !== 'failed') return t;
      const transient = ['ISSUER_TIMEOUT', 'TLS_HANDSHAKE_FAILED', 'NETWORK_ERROR'].includes(t.errorCode ?? '');
      const p = transient ? (fixed ? 0.93 : 0.3) : 0.08;
      const ok = Math.random() < p;
      // The try itself is recorded: when, through which gateway, and how it ended. The payment keeps its first time
      // and gateway, so it still counts once, where it began.
      const slow = transient && !fixed;
      const when = Math.max(at, t.ts);  // never before the payment itself
      const tried: Attempt = { ts: when, gateway: retryVia(d, t), latencyMs: Math.round(slow ? 2500 + Math.random() * 5000 : 250 + Math.random() * 650),
        ...(ok ? { status: 'success' as const } : { status: 'failed' as const, errorCode: t.errorCode }) };
      const attempts = [...attemptsOf(t), tried];
      if (ok) { recovered++; return { ...t, status: 'success' as const, retried: true, retriedAt: when, errorCode: undefined, attempts }; }
      return { ...t, retried: true, retriedAt: when, attempts };
    });
    let incident = d.incident;
    if (opts.incident && incident && !incident.resolvedAt) {
      incident = onIncident(d, { kind: 'retry', ts: Date.now(), detail: `${recovered} of ${ids.length} recovered` });
      if (incident) incident = { ...incident, retried: incident.retried + ids.length, recovered: incident.recovered + recovered };
    }
    commit({ ...d, transactions, incident, events: logAction(d, `Retried ${ids.length} failed transactions`, `${recovered} recovered (${Math.round((recovered / Math.max(1, ids.length)) * 100)}%).${fixed ? '' : ' Root cause still active — consider rerouting first.'}`, recovered / Math.max(1, ids.length) > 0.5 ? 'info' : 'warn') });
    return recovered;
  },
  reroute(from: string, to: string) {
    const d = db;
    const share = d.gateways.find((g) => g.name === from)?.routingShare ?? 0;
    const gateways = d.gateways.map((g) =>
      g.name === from ? { ...g, routingShare: 0 } : g.name === to ? { ...g, routingShare: g.routingShare + share } : g);
    const detail = `${Math.round(share * 100)}% of card volume moved to ${to}.`;
    commit({
      ...d, gateways, incident: onIncident(d, { kind: 'reroute', ts: Date.now(), detail: `${from} → ${to}` }, from),
      receipts: receipt(d, { kind: 'routing', scopeKey: 'routing', scope: `${from} → ${to}`, ids: [from], detail }),
      events: logAction(d, `Rerouted card traffic ${from} → ${to}`, detail),
    });
  },
  /** Rolls back the change linked to the incident (the playbook offers this only when there is one). */
  rollback(gateway: string) {
    const d = db;
    const change = d.incident?.suspect?.title ?? `${gateway}'s last change`;
    const gateways = d.gateways.map((g) => (g.name === gateway ? { ...g, status: 'healthy' as const } : g));
    commit({ ...d, gateways, incident: onIncident(d, { kind: 'rollback', ts: Date.now(), detail: `Rolled back: ${change}` }, gateway),
      events: logAction(d, `Requested rollback: ${change}`, `${gateway} confirmed the rollback; error rate returning to baseline.`) });
  },
  /** No change of ours to roll back: hand the gateway the evidence. (Simulated: the gateway fixes its side.) */
  escalate(gateway: string, evidence: string) {
    const d = db;
    const gateways = d.gateways.map((g) => (g.name === gateway ? { ...g, status: 'healthy' as const } : g));
    commit({ ...d, gateways, incident: onIncident(d, { kind: 'escalate', ts: Date.now(), detail: `Escalated to ${gateway}` }, gateway),
      events: logAction(d, `Escalated to ${gateway}`, `Sent: ${evidence} ${gateway} restarted its issuer connections; error rate returning to baseline.`) });
  },
  /** Restores the routing captured when the incident was confirmed (or the defaults without one). */
  restoreRouting() {
    const d = db;
    const before = d.incident && !d.incident.resolvedAt ? d.incident.routeBefore : undefined;
    const gateways = d.gateways.map((g) => ({ ...g, routingShare: before?.[g.name] ?? (g.name === 'Kestrel' ? 0.5 : 0.25) }));
    const text = gateways.map((g) => `${g.name} ${Math.round(g.routingShare * 100)}%`).join(' · ');
    commit({ ...d, gateways, incident: onIncident(d, { kind: 'restore', ts: Date.now(), detail: text }),
      events: logAction(d, before ? 'Restored routing from before the incident' : 'Restored default routing', `${text}.`) });
  },
  notifyMerchants(merchants: string[], opts: { incident?: boolean } = {}) {
    const d = db;
    const incident = opts.incident ? onIncident(d, { kind: 'notify', ts: Date.now(), detail: `${merchants.length} merchants` }) : d.incident;
    commit({ ...d, incident, notifiedMerchants: [...new Set([...d.notifiedMerchants, ...merchants])], events: logAction(d, `Notified ${merchants.length} merchants`, merchants.join(', ')) });
  },
  /** Processes exactly these refunds (only those still pending) and returns what changed. */
  processRefunds(ids: string[], at?: ActionScope) {
    const d = db;
    const set = new Set(ids);
    const done = d.refunds.filter((r) => set.has(r.id) && r.status === 'pending');
    const doneIds = new Set(done.map((r) => r.id));
    const refunds = d.refunds.map((r) => (doneIds.has(r.id) ? { ...r, status: 'processed' as const } : r));
    const amount = done.reduce((a, r) => a + r.amount, 0);
    commit({
      ...d, refunds, events: logAction(d, `Processed ${done.length} refund${done.length === 1 ? '' : 's'}${at ? ` · ${at.scope}` : ''}`, done.map((r) => r.id).join(', ')),
      receipts: at ? receipt(d, { kind: 'refunds', ...at, ids: [...doneIds], amount, detail: `Processed ${done.length} refund${done.length === 1 ? '' : 's'}` }) : d.receipts,
    });
    return { ids: [...doneIds], amount };
  },
  rejectRefund(id: string) {
    const d = db;
    commit({ ...d, refunds: d.refunds.map((r) => (r.id === id ? { ...r, status: 'rejected' as const } : r)), events: logAction(d, `Rejected refund ${id}`, 'Flagged for manual review.') });
  },
  attachEvidence(id: string, doc: string) {
    const d = db;
    commit({ ...d, disputes: d.disputes.map((x) => (x.id === id ? { ...x, evidence: [...new Set([...x.evidence, doc])], status: x.status === 'open' ? 'evidence' as const : x.status } : x)) });
  },
  submitDispute(id: string, at?: ActionScope) {
    const d = db;
    const x = d.disputes.find((y) => y.id === id);
    commit({
      ...d, disputes: d.disputes.map((y) => (y.id === id ? { ...y, status: 'submitted' as const } : y)), events: logAction(d, `Submitted response for ${id}`, 'Evidence sent to card network.'),
      receipts: at ? receipt(d, { kind: 'dispute', ...at, ids: [id], amount: x?.amount, detail: `Submitted ${id} with ${x?.evidence.length ?? 0} documents` }) : d.receipts,
    });
  },
  /** Reconciles exactly these batches (only those still mismatched). */
  reconcileSettlements(ids: string[], at?: ActionScope) {
    const d = db;
    const set = new Set(ids);
    const fixed = d.settlements.filter((s) => set.has(s.id) && s.status === 'mismatch');
    const fixedIds = new Set(fixed.map((s) => s.id));
    const amount = fixed.reduce((a, s) => a + s.expected - s.settled, 0);
    commit({
      ...d, settlements: d.settlements.map((s) => (fixedIds.has(s.id) ? { ...s, settled: s.expected, status: 'matched' as const, recovered: s.expected - s.settled } : s)),
      events: logAction(d, `Reconciled ${fixed.map((s) => s.id).join(', ') || 'no batches'}`, 'Missing records re-requested from the gateway and matched.'),
      receipts: at ? receipt(d, { kind: 'reconcile', ...at, ids: [...fixedIds], amount, detail: `Reconciled ${fixed.length} batch${fixed.length === 1 ? '' : 'es'}` }) : d.receipts,
    });
    return { ids: [...fixedIds], amount };
  },
  /** Records the close-out export of exactly these batches (the CSV itself is downloaded by the caller). */
  closeOut(ids: string[], amount: number, at: ActionScope) {
    const d = db;
    commit({
      ...d, events: logAction(d, `Signed off settlements · ${at.scope}`, `Exported ${ids.length} batches (${ids.join(', ')}).`),
      receipts: receipt(d, { kind: 'closeout', ...at, ids, amount, detail: `Exported and signed off ${ids.length} batches` }),
    });
  },
  recordReport(at: ActionScope, detail: string) {
    const d = db;
    commit({ ...d, receipts: receipt(d, { kind: 'report', ...at, ids: [], detail }) });
  },
  blockCustomer(id: string, at?: ActionScope) {
    const d = db;
    commit({
      ...d, blockedCustomers: [...new Set([...d.blockedCustomers, id])], allowedCustomers: d.allowedCustomers.filter((c) => c !== id),
      events: logAction(d, `Blocked customer ${id}`, 'Added to risk denylist.', 'warn'),
      receipts: at ? receipt(d, { kind: 'block', ...at, ids: [id], detail: `Blocked ${id}` }) : d.receipts,
    });
  },
  allowCustomer(id: string, at?: ActionScope) {
    const d = db;
    commit({
      ...d, allowedCustomers: [...new Set([...d.allowedCustomers, id])], events: logAction(d, `Allowed customer ${id}`, 'Reviewed and marked as legitimate.'),
      receipts: at ? receipt(d, { kind: 'allow', ...at, ids: [id], detail: `Allowed ${id}` }) : d.receipts,
    });
  },
};

db = pendingTotals(initial());
