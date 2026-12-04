// Domain model for the demo payments-operations platform.
// Every name (merchants, gateways, banks) is fictional.

export type PaymentMethod = 'UPI' | 'Card' | 'NetBanking' | 'Wallet';
export type TxStatus = 'success' | 'failed' | 'pending' | 'refunded';
export type Region = 'North' | 'South' | 'East' | 'West';

export interface Transaction {
  id: string;
  ts: number; // epoch ms
  amount: number; // INR
  method: PaymentMethod;
  status: TxStatus;
  merchant: string;
  gateway: string;
  bank: string;
  region: Region;
  errorCode?: string;
  latencyMs: number;
  riskScore: number; // 0..100
  customerId: string;
  retried?: boolean;
  /** When it was last retried (so a retry made before a fix can be repeated once the path works). */
  retriedAt?: number;
  /**
   * Every try, first to last, once the payment has been retried. The fields above hold the latest outcome
   * (status, error); time, gateway and latency stay the first try's, so the payment counts once, where it began.
   */
  attempts?: Attempt[];
}

/** One try at a payment: the first, then each retry. */
export interface Attempt {
  ts: number;
  status: 'success' | 'failed';
  /** Missing on a failure recorded before tries were kept. */
  errorCode?: string;
  /** The gateway it went through: a card retry after a reroute goes through the new gateway. Missing when not recorded. */
  gateway?: string;
  latencyMs?: number;
}

export type EventKind = 'deploy' | 'config' | 'alert' | 'incident' | 'bank_notice' | 'traffic' | 'action';
export type Severity = 'info' | 'warn' | 'critical';

export interface OpsEvent {
  id: string;
  ts: number;
  kind: EventKind;
  source: string;
  title: string;
  detail: string;
  severity: Severity;
}

export interface Settlement {
  id: string;
  date: number; // start of day, epoch ms
  gateway: string;
  expected: number;
  settled: number;
  txCount: number;
  status: 'matched' | 'mismatch' | 'pending';
  /** The shortfall a reconciliation recovered (the batch is matched afterwards, but its history keeps the gap). */
  recovered?: number;
}

export interface Dispute {
  id: string;
  txId: string;
  merchant: string;
  amount: number;
  reason: string;
  openedTs: number;
  dueTs: number;
  status: 'open' | 'evidence' | 'submitted' | 'won' | 'lost';
  evidence: string[];
}

export interface Refund {
  id: string;
  txId: string;
  merchant: string;
  amount: number;
  requestedTs: number;
  reason: string;
  status: 'pending' | 'processed' | 'rejected';
  flagged: boolean;
}

export interface GatewayState {
  name: string;
  routingShare: number; // 0..1 share of card traffic
  status: 'healthy' | 'degraded' | 'down';
}

/** One step an operator took against a confirmed incident (recorded, never inferred from the data). */
export interface IncidentAction {
  kind: 'reroute' | 'rollback' | 'escalate' | 'retry' | 'notify' | 'restore';
  ts: number;
  detail: string;
}

export type SegmentDim = 'gateway' | 'bank' | 'method' | 'region' | 'merchant';

/**
 * The incident as confirmed by the operator. Its target is captured once at confirmation and never
 * re-derived from later data, so retrying payments (which changes the failure ranking) cannot rename it.
 */
export interface Incident {
  id: string;
  dims: Partial<Record<SegmentDim, string>>;
  label: string;
  /** Gateway the playbook acts on, and the healthy gateway chosen for failover — both fixed at confirmation. */
  gateway: string;
  failover: string;
  onset?: number;
  confirmedAt: number;
  /** Segment failure rate when confirmed, and its normal baseline (null: too little history to have one). */
  failRate: number;
  baselineRate: number | null;
  /** What those rates were measured on: failed of settled, now and over the previous 7 days. */
  sample?: { failed: number; settled: number; history: { failed: number; settled: number } };
  /** Card routing shares at confirmation ("normal routing" to restore). */
  routeBefore: Record<string, number>;
  suspect?: { title: string; ts: number };
  actions: IncidentAction[];
  /** First reroute, rollback or escalation: recovery is observed from here on. */
  fixedAt?: number;
  /** Set once every step is recorded and new payments on the affected path are back to normal. */
  resolvedAt?: number;
  /** The recovery evidence at the moment it was verified — the historical record never changes afterwards. */
  verified?: { n: number; failed: number; rate: number; before: number; remaining: number };
  retried: number;
  recovered: number;
}

export type ReceiptKind = 'refunds' | 'reconcile' | 'closeout' | 'report' | 'dispute' | 'routing' | 'block' | 'allow';

/** What an action actually did, for exactly which records, under which scope. */
export interface Receipt {
  id: string;
  kind: ReceiptKind;
  ts: number;
  /** Stable key of the scope the action ran under (see data/scoped.ts scopeKey). */
  scopeKey: string;
  /** Readable scope, e.g. "Saffron Kitchen" or "Yesterday · Nimbus". */
  scope: string;
  ids: string[];
  amount?: number;
  detail: string;
}

export interface Database {
  /** Identifies one simulation run; workflow progress is only valid for the run it was made in. */
  simId: string;
  /** Generation time and seed: the seeded base data can be rebuilt exactly from these two. */
  genNow: number;
  seed: number;
  /** What changed before the incident (see generateDatabase). */
  scenario: 'linked' | 'unrelated' | 'none';
  now: number;
  transactions: Transaction[];
  events: OpsEvent[];
  settlements: Settlement[];
  disputes: Dispute[];
  refunds: Refund[];
  gateways: GatewayState[];
  merchants: string[];
  banks: string[];
  blockedCustomers: string[];
  allowedCustomers: string[];
  notifiedMerchants: string[];
  incident?: Incident;
  receipts: Receipt[];
}
