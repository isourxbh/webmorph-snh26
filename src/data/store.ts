import { useSyncExternalStore } from 'react';
import { generateDatabase } from './generate';
import type { Database, OpsEvent } from './types';

/**
 * In-browser "API": a single immutable database snapshot plus mutation functions.
 * Each mutation produces a new snapshot so React re-renders via useSyncExternalStore.
 * The shape mirrors what a REST backend would expose, so it can be swapped for fetch() calls.
 */
let db: Database = generateDatabase();
const listeners = new Set<() => void>();

function commit(next: Database) {
  db = next;
  listeners.forEach((l) => l());
}

function logAction(d: Database, title: string, detail: string, severity: OpsEvent['severity'] = 'info'): OpsEvent[] {
  return [{ id: `EV-A${Date.now()}${Math.random().toString(36).slice(2, 5)}`, ts: Date.now(), kind: 'action', source: 'You', title, detail, severity }, ...d.events];
}

export const store = {
  get: () => db,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  reset() { commit(generateDatabase()); },
};

export function useDb() {
  return useSyncExternalStore(store.subscribe, store.get);
}

// ---------------- Mutations ("API calls") ----------------

export const api = {
  /** Retries failed transactions. Recovery is much higher once traffic is off the broken path. */
  retryFailed(ids: string[]) {
    const d = db;
    const kestrel = d.gateways.find((g) => g.name === 'Kestrel')!;
    const fixed = kestrel.status === 'healthy' || kestrel.routingShare === 0;
    let recovered = 0;
    const set = new Set(ids);
    const transactions = d.transactions.map((t) => {
      if (!set.has(t.id) || t.status !== 'failed') return t;
      const transient = ['ISSUER_TIMEOUT', 'TLS_HANDSHAKE_FAILED', 'NETWORK_ERROR'].includes(t.errorCode ?? '');
      const p = transient ? (fixed ? 0.93 : 0.3) : 0.08;
      if (Math.random() < p) { recovered++; return { ...t, status: 'success' as const, retried: true, errorCode: undefined }; }
      return { ...t, retried: true };
    });
    commit({ ...d, transactions, events: logAction(d, `Retried ${ids.length} failed transactions`, `${recovered} recovered (${Math.round((recovered / Math.max(1, ids.length)) * 100)}%).${fixed ? '' : ' Root cause still active — consider rerouting first.'}`, recovered / Math.max(1, ids.length) > 0.5 ? 'info' : 'warn') });
    return recovered;
  },
  reroute(from: string, to: string) {
    const d = db;
    const share = d.gateways.find((g) => g.name === from)?.routingShare ?? 0;
    const gateways = d.gateways.map((g) =>
      g.name === from ? { ...g, routingShare: 0 } : g.name === to ? { ...g, routingShare: g.routingShare + share } : g);
    commit({ ...d, gateways, events: logAction(d, `Rerouted card traffic ${from} → ${to}`, `${Math.round(share * 100)}% of card volume moved to ${to}.`) });
  },
  rollback(gateway: string) {
    const d = db;
    const gateways = d.gateways.map((g) => (g.name === gateway ? { ...g, status: 'healthy' as const } : g));
    commit({ ...d, gateways, events: logAction(d, `Requested rollback of ${gateway} v4.12`, `${gateway} confirmed rollback to v4.11; error rate returning to baseline.`) });
  },
  restoreRouting() {
    const d = db;
    const gateways = d.gateways.map((g) => ({ ...g, routingShare: g.name === 'Kestrel' ? 0.5 : 0.25 }));
    commit({ ...d, gateways, events: logAction(d, 'Restored default routing', 'Kestrel 50% · Nimbus 25% · Aurora 25%.') });
  },
  notifyMerchants(merchants: string[]) {
    const d = db;
    commit({ ...d, notifiedMerchants: [...new Set([...d.notifiedMerchants, ...merchants])], events: logAction(d, `Notified ${merchants.length} merchants`, merchants.join(', ')) });
  },
  processRefunds(ids: string[]) {
    const d = db;
    const set = new Set(ids);
    const refunds = d.refunds.map((r) => (set.has(r.id) && r.status === 'pending' ? { ...r, status: 'processed' as const } : r));
    commit({ ...d, refunds, events: logAction(d, `Processed ${ids.length} refunds`, ids.join(', ')) });
  },
  rejectRefund(id: string) {
    const d = db;
    commit({ ...d, refunds: d.refunds.map((r) => (r.id === id ? { ...r, status: 'rejected' as const } : r)), events: logAction(d, `Rejected refund ${id}`, 'Flagged for manual review.') });
  },
  attachEvidence(id: string, doc: string) {
    const d = db;
    commit({ ...d, disputes: d.disputes.map((x) => (x.id === id ? { ...x, evidence: [...new Set([...x.evidence, doc])], status: x.status === 'open' ? 'evidence' as const : x.status } : x)) });
  },
  submitDispute(id: string) {
    const d = db;
    commit({ ...d, disputes: d.disputes.map((x) => (x.id === id ? { ...x, status: 'submitted' as const } : x)), events: logAction(d, `Submitted response for ${id}`, 'Evidence sent to card network.') });
  },
  resolveSettlement(id: string) {
    const d = db;
    commit({ ...d, settlements: d.settlements.map((s) => (s.id === id ? { ...s, settled: s.expected, status: 'matched' as const } : s)), events: logAction(d, `Reconciled settlement ${id}`, 'Missing records re-requested from gateway and matched.') });
  },
  blockCustomer(id: string) {
    const d = db;
    commit({ ...d, blockedCustomers: [...new Set([...d.blockedCustomers, id])], events: logAction(d, `Blocked customer ${id}`, 'Added to risk denylist.', 'warn') });
  },
};
