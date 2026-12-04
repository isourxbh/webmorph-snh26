import type {
  Database, Dispute, OpsEvent, PaymentMethod, Refund, Region, Settlement, Transaction,
} from './types';

/** Small, fast, seedable PRNG (mulberry32) so every demo run tells the same story. */
export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min: number, max: number) => Math.floor(next() * (max - min + 1)) + min,
    pick: <T,>(arr: readonly T[]): T => arr[Math.floor(next() * arr.length)],
    weighted: <T,>(items: readonly (readonly [T, number])[]): T => {
      const total = items.reduce((s, [, w]) => s + w, 0);
      let r = next() * total;
      for (const [v, w] of items) { if ((r -= w) <= 0) return v; }
      return items[items.length - 1][0];
    },
  };
}

export const MERCHANTS = [
  'Saffron Kitchen', 'Lumen Books', 'Orbit Electronics', 'Peak Fitness', 'Monsoon Travels',
  'Quill Stationery', 'Verde Grocers', 'Nova Pharmacy', 'Cobalt Gaming', 'Tara Fashion',
] as const;
export const GATEWAYS = ['Kestrel', 'Nimbus', 'Aurora'] as const;
export const BANKS = ['Meridian Bank', 'Harbor Bank', 'Summit Bank', 'Lotus Co-op Bank', 'Crescent Bank'] as const;
export const METHODS: PaymentMethod[] = ['UPI', 'Card', 'NetBanking', 'Wallet'];
export const REGIONS: Region[] = ['North', 'South', 'East', 'West'];

export const ERROR_CODES: Record<string, string> = {
  ISSUER_TIMEOUT: 'Issuing bank did not respond in time',
  INSUFFICIENT_FUNDS: 'Customer balance too low',
  INVALID_CVV: 'Card security code mismatch',
  BANK_DECLINED: 'Declined by issuing bank',
  UPI_PIN_INCORRECT: 'Wrong UPI PIN entered',
  NETWORK_ERROR: 'Network error between gateway and bank',
  RISK_BLOCKED: 'Blocked by risk engine',
  TLS_HANDSHAKE_FAILED: 'Secure connection to issuer failed',
};

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export function startOfDay(ts: number) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * "Today" as an operator means it: before 6 AM the calendar day is nearly empty, so the
 * working window becomes the last 24 hours (labelled honestly in the UI).
 */
export function todayWindow(now: number): { from: number; to: number; label: string } {
  const sod = startOfDay(now);
  return now - sod < 6 * HOUR ? { from: now - DAY, to: now, label: 'Last 24h' } : { from: sod, to: now, label: 'Today' };
}

/** Diurnal traffic curve: quiet at night, peaks around lunch and evening. */
function trafficWeight(hour: number) {
  return 0.25 + Math.exp(-((hour - 13) ** 2) / 10) + 0.9 * Math.exp(-((hour - 20) ** 2) / 6);
}

/**
 * Builds the demo database. The story baked into the data:
 *  - ~14 days of normal traffic with a ~3% background failure rate.
 *  - TODAY, starting ~3h ago, Kestrel gateway card payments fail (Meridian Bank worst)
 *    with ISSUER_TIMEOUT / TLS_HANDSHAKE_FAILED — right after a Kestrel deploy that
 *    changed TLS ciphers. That is the root cause the Investigate workflow should find.
 *  - Yesterday's Nimbus settlement has a mismatch; a risky customer is card-testing.
 */
/**
 * What changed before the Kestrel card failures began, so the demo can show the workflow following the evidence:
 *  - linked: Kestrel's own deploy 9 minutes before (a rollback is the fix);
 *  - unrelated: a storefront deploy 5 minutes before that touches no payment service (no rollback: escalate);
 *  - none: no change at all (escalate to the gateway).
 * The payments are the same in all three; only the change log differs.
 */
export type Scenario = 'linked' | 'unrelated' | 'none';

let simCount = 0;

/** Days of history before today in the demo data: payments are on record from local midnight that many days ago. */
export const HISTORY_DAYS = 13;
export const historyStart = (now: number) => startOfDay(now) - HISTORY_DAYS * DAY;

/** `volume` multiplies the hourly traffic (1 ≈ 20k payments over 14 days): the benchmark's 10k / 30k / 60k datasets. */
export function generateDatabase(now = Date.now(), seed = 2026, scenario: Scenario = 'linked', volume = 1): Database {
  const r = rng(seed);
  const today = startOfDay(now);
  const incidentStart = now - 3 * HOUR;
  const tx: Transaction[] = [];
  let n = 0;

  const merchantWeights = MERCHANTS.map((m, i) => [m, 10 - i * 0.7] as const);
  const fraudCustomer = 'CUS-7741';

  for (let day = HISTORY_DAYS; day >= 0; day--) {
    const dayStart = today - day * DAY;
    for (let h = 0; h < 24; h++) {
      const hourStart = dayStart + h * HOUR;
      if (hourStart > now) break;
      const count = Math.round(80 * volume * trafficWeight(h) * (0.85 + r.next() * 0.3) * (day === 0 ? 1.08 : 1));
      for (let i = 0; i < count; i++) {
        const ts = hourStart + Math.floor(r.next() * HOUR);
        if (ts > now) continue;
        const method = r.weighted([['UPI', 48], ['Card', 30], ['NetBanking', 12], ['Wallet', 10]] as const);
        const gateway = method === 'UPI' ? r.pick(['Nimbus', 'Aurora'] as const) : r.weighted([['Kestrel', 50], ['Nimbus', 25], ['Aurora', 25]] as const);
        const bank = r.weighted([['Meridian Bank', 32], ['Harbor Bank', 22], ['Summit Bank', 20], ['Lotus Co-op Bank', 12], ['Crescent Bank', 14]] as const);
        const amount = Math.round(Math.exp(5 + r.next() * 3.6) / 10) * 10;
        let status: Transaction['status'] = 'success';
        let errorCode: string | undefined;
        let latencyMs = Math.round(250 + r.next() * 650);

        // Kestrel card traffic breaks after the deploy; Meridian Bank (strictest TLS policy) is hit hardest.
        const inIncident = ts >= incidentStart && gateway === 'Kestrel' && method === 'Card';
        if (inIncident && r.next() < (bank === 'Meridian Bank' ? 0.8 : 0.3)) {
          status = 'failed';
          errorCode = r.next() < 0.8 ? 'ISSUER_TIMEOUT' : 'TLS_HANDSHAKE_FAILED';
          latencyMs = Math.round(3000 + r.next() * 5000);
        } else if (r.next() < 0.03) {
          status = 'failed';
          errorCode = method === 'UPI'
            ? r.pick(['UPI_PIN_INCORRECT', 'INSUFFICIENT_FUNDS', 'NETWORK_ERROR', 'BANK_DECLINED'] as const)
            : r.pick(['INSUFFICIENT_FUNDS', 'INVALID_CVV', 'BANK_DECLINED', 'NETWORK_ERROR', 'RISK_BLOCKED'] as const);
        } else if (day === 0 && now - ts < 20 * 60_000 && r.next() < 0.2) {
          status = 'pending';
        } else if (r.next() < 0.012) {
          status = 'refunded';
        }
        if (inIncident && status === 'success') latencyMs = Math.round(1800 + r.next() * 1500);

        tx.push({
          id: `TX${(100000 + n++).toString(36).toUpperCase()}`,
          ts, amount, method, status, errorCode, latencyMs,
          merchant: r.weighted(merchantWeights),
          gateway, bank,
          region: r.weighted([['North', 30], ['South', 28], ['West', 26], ['East', 16]] as const),
          riskScore: Math.round(Math.min(100, Math.abs(r.next() * r.next() * 70))),
          customerId: `CUS-${r.int(1000, 9999)}`,
        });
      }
    }
  }

  // Incident traffic at a steady rate (customers retrying failed card payments), so the signal
  // is clear whatever hour the demo is opened — even overnight when organic traffic is thin.
  for (let i = 0; i < 70; i++) {
    const ts = incidentStart + Math.floor(r.next() * (now - incidentStart));
    const bank = r.next() < 0.6 ? 'Meridian Bank' : r.pick(BANKS);
    const failed = r.next() < (bank === 'Meridian Bank' ? 0.8 : 0.35);
    tx.push({
      id: `TX${(100000 + n++).toString(36).toUpperCase()}`,
      ts, amount: Math.round(Math.exp(5.5 + r.next() * 3) / 10) * 10, method: 'Card', gateway: 'Kestrel', bank,
      status: failed ? 'failed' : 'success', errorCode: failed ? (r.next() < 0.8 ? 'ISSUER_TIMEOUT' : 'TLS_HANDSHAKE_FAILED') : undefined,
      latencyMs: failed ? r.int(3000, 8000) : r.int(1800, 3300),
      merchant: r.weighted(merchantWeights), region: r.weighted([['North', 30], ['South', 28], ['West', 26], ['East', 16]] as const),
      riskScore: r.int(0, 40), customerId: `CUS-${r.int(1000, 9999)}`,
    });
  }

  // Card-testing pattern: many small card attempts from one customer over the last few hours.
  for (let i = 0; i < 10; i++) {
    const ts = now - r.int(5, 240) * 60_000;
    tx.push({
      id: `TX${(100000 + n++).toString(36).toUpperCase()}`,
      ts, amount: r.int(1, 9) * 10, method: 'Card', gateway: 'Aurora', bank: r.pick(BANKS),
      status: r.next() < 0.6 ? 'failed' : 'success', errorCode: undefined, latencyMs: r.int(300, 700),
      merchant: 'Cobalt Gaming', region: 'West', riskScore: r.int(82, 99), customerId: fraudCustomer,
    });
    const t = tx[tx.length - 1];
    if (t.status === 'failed') t.errorCode = r.pick(['INVALID_CVV', 'RISK_BLOCKED'] as const);
  }
  tx.sort((a, b) => b.ts - a.ts);

  // ---------- Ops event log ----------
  const events: OpsEvent[] = [];
  let e = 0;
  const ev = (ts: number, kind: OpsEvent['kind'], source: string, title: string, detail: string, severity: OpsEvent['severity']) =>
    events.push({ id: `EV${++e}`, ts, kind, source, title, detail, severity });

  if (scenario === 'linked') ev(incidentStart - 9 * 60_000, 'deploy', 'Kestrel', 'Kestrel gateway v4.12 rolled out', 'Release notes: updated TLS cipher suite for issuer connections; connection-pool tuning.', 'info');
  if (scenario === 'unrelated') ev(incidentStart - 5 * 60_000, 'deploy', 'Storefront', 'Catalogue search v2.3 deployed', 'Search ranking and autocomplete for the storefront.', 'info');
  ev(incidentStart + 6 * 60_000, 'alert', 'Monitoring', 'Card auth p95 latency > 3s on Kestrel', 'Latency SLO breached for card authorisations routed via Kestrel.', 'warn');
  ev(incidentStart + 14 * 60_000, 'alert', 'Monitoring', 'Failure rate 9× baseline: Kestrel · Card', 'ISSUER_TIMEOUT / TLS handshake errors, concentrated on Meridian Bank BINs.', 'critical');
  ev(incidentStart + 40 * 60_000, 'traffic', 'Checkout', 'Retry storm detected on checkout', 'Customers are re-attempting failed card payments; duplicate-charge risk rising.', 'warn');
  ev(today - DAY + 2 * HOUR, 'bank_notice', 'Meridian Bank', 'Meridian Bank planned maintenance (completed)', 'Maintenance window 02:00–03:00 yesterday. No issues reported.', 'info');
  ev(now - 5 * HOUR, 'config', 'Nimbus', 'Nimbus UPI collect timeout raised to 45s', 'Change ticket CHG-2231.', 'info');
  ev(now - 3.5 * HOUR, 'alert', 'Risk engine', 'Velocity rule triggered: CUS-7741', 'Multiple low-value card attempts at Cobalt Gaming.', 'warn');
  ev(today - DAY + 21 * HOUR, 'incident', 'Settlements', 'Nimbus settlement file short by 3 records', 'Bank-side file truncated; reconciliation required.', 'warn');
  ev(today - 2 * DAY + 11 * HOUR, 'deploy', 'Checkout', 'Checkout web v8.3 released', 'New saved-cards UI.', 'info');
  ev(today - 3 * DAY + 15 * HOUR, 'traffic', 'Marketing', 'Festive campaign started', 'Expect +20% traffic for Tara Fashion & Orbit Electronics.', 'info');
  ev(today - 5 * DAY + 9 * HOUR, 'config', 'Aurora', 'Aurora 3DS2 frictionless threshold changed', 'Change ticket CHG-2190.', 'info');
  for (let i = 0; i < 10; i++) {
    const ts = now - r.int(1, 13 * 24) * HOUR;
    ev(ts, 'alert', 'Monitoring', r.pick(['Disk usage 81% on ledger-db-2', 'Webhook retries above normal for Lumen Books', 'Slow query on settlements report', 'Certificate renewal due in 14 days']), 'Auto-resolved.', 'info');
  }
  events.sort((a, b) => b.ts - a.ts);

  // ---------- Settlements (every completed day in the data, per gateway; today's are pending) ----------
  const settlements: Settlement[] = [];
  for (let day = 13; day >= 1; day--) {
    const date = today - day * DAY;
    for (const g of GATEWAYS) {
      const dayTx = tx.filter((t) => t.gateway === g && t.status === 'success' && t.ts >= date && t.ts < date + DAY);
      const expected = dayTx.reduce((s, t) => s + t.amount, 0);
      const mismatch = (day === 1 && g === 'Nimbus') || (day === 4 && g === 'Aurora') || (day === 9 && g === 'Kestrel');
      const settled = mismatch ? expected - (g === 'Nimbus' ? 3 : 1) * Math.round(800 + r.next() * 2400) : expected;
      settlements.push({
        id: `ST-${g.slice(0, 3).toUpperCase()}-${new Date(date).getDate()}`,
        date, gateway: g, expected, settled, txCount: dayTx.length,
        status: mismatch ? 'mismatch' : 'matched',
      });
    }
  }
  // Today's batches are still open: what they will be expected to settle is what has been paid so far (kept current by pendingTotals).
  for (const g of GATEWAYS) settlements.push({ id: `ST-${g.slice(0, 3).toUpperCase()}-T`, date: today, gateway: g, expected: 0, settled: 0, txCount: 0, status: 'pending' });

  // ---------- Disputes ----------
  const reasons = ['Item not received', 'Duplicate charge', 'Unrecognised transaction', 'Product not as described', 'Cancelled subscription'];
  const successTx = tx.filter((t) => t.status === 'success' && t.amount > 500);
  // A dispute or refund always follows the payment it is about: the k-th payment (newest first) captured before `ts`.
  const paidBefore = (ts: number, k: number) => {
    const first = successTx.findIndex((t) => t.ts < ts);
    const pool = first < 0 ? successTx : successTx.slice(first);
    return pool[k % pool.length];
  };
  const disputes: Dispute[] = Array.from({ length: 16 }, (_, i) => {
    const k = r.int(40, successTx.length - 1);
    const opened = now - r.int(1, 12) * DAY + r.int(0, 20) * HOUR;
    const t = paidBefore(opened - DAY, k);
    const status = r.weighted([['open', 6], ['evidence', 4], ['submitted', 2], ['won', 2], ['lost', 1]] as const);
    const due = opened + r.int(7, 14) * DAY;
    // A case still waiting for a response is never past its deadline: the network would already have closed it
    // as lost. Those land 2–7 days out instead (same draws, so the rest of the data is unchanged).
    const awaiting = status === 'open' || status === 'evidence';
    return {
      id: `DSP-${310 + i}`, txId: t.id, merchant: t.merchant, amount: t.amount, reason: r.pick(reasons),
      openedTs: opened, dueTs: awaiting && due <= now ? due + 7 * DAY : due, status,
      evidence: status === 'open' ? [] : ['Invoice', ...(r.next() < 0.5 ? ['Delivery proof'] : [])],
    };
  });

  // ---------- Refunds ----------
  // Requests arrive throughout the history. Settled ones span the last 12 days; the pending queue is mostly recent
  // with an ageing tail up to 9 days, so "last 3 days", "last 5 days" and "last 2 weeks" are different queues.
  const PENDING_REFUNDS = 16;
  const refunds: Refund[] = Array.from({ length: 38 }, (_, i) => {
    const k = r.int(0, 400);
    const pending = i < PENDING_REFUNDS;
    // One pending request per slice of the queue's age range (newest slices are narrower): the same shape every run.
    const hours = pending ? 1 + Math.floor(215 * ((i + r.next()) / PENDING_REFUNDS) ** 1.7) : r.int(6, 12 * 24);
    const requestedTs = now - hours * HOUR;
    const t = paidBefore(requestedTs - HOUR, k);
    const flagged = t.amount > 6000 || r.next() < 0.1;
    return {
      id: `RF-${880 + i}`, txId: t.id, merchant: t.merchant, amount: t.amount, requestedTs,
      reason: r.pick(['Customer cancelled', 'Out of stock', 'Duplicate payment', 'Late delivery']),
      status: pending ? 'pending' : r.next() < 0.8 ? 'processed' : 'rejected', flagged,
    };
  });

  return pendingTotals({
    // A counter as well as the clock: two resets in the same millisecond are still two simulations.
    simId: `SIM-${seed}-${now.toString(36)}${(++simCount).toString(36)}`, genNow: now, seed, scenario,
    now, transactions: tx, events, settlements, disputes, refunds,
    gateways: [
      { name: 'Kestrel', routingShare: 0.5, status: 'degraded' },
      { name: 'Nimbus', routingShare: 0.25, status: 'healthy' },
      { name: 'Aurora', routingShare: 0.25, status: 'healthy' },
    ],
    merchants: [...MERCHANTS], banks: [...BANKS], blockedCustomers: [], allowedCustomers: [], notifiedMerchants: [], receipts: [],
  });
}

/**
 * A pending batch has settled nothing yet, but it is expected to carry every successful payment of its day so far.
 * Recomputed whenever the data changes (live payments, retries), so the batch and the payments listed under it agree.
 */
export function pendingTotals(d: Database): Database {
  let changed = false;
  const settlements = d.settlements.map((s) => {
    if (s.status !== 'pending') return s;
    let expected = 0, txCount = 0;
    for (const t of d.transactions) {
      if (t.gateway === s.gateway && t.status === 'success' && t.ts >= s.date && t.ts < s.date + DAY) { expected += t.amount; txCount++; }
    }
    if (expected === s.expected && txCount === s.txCount) return s;
    changed = true;
    return { ...s, expected, txCount };
  });
  return changed ? { ...d, settlements } : d;
}
