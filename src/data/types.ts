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

export interface Database {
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
  notifiedMerchants: string[];
}
