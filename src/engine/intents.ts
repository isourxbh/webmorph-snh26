export type IntentId =
  | 'overview'
  | 'investigate_failures'
  | 'reconcile_settlements'
  | 'analyze_revenue'
  | 'manage_disputes'
  | 'process_refunds'
  | 'review_fraud'
  | 'merchant_health'
  | 'gateway_health'
  | 'compare'
  | 'custom_view';

export interface Stage {
  id: string;
  label: string;
  hint: string;
  widgets: string[];
  /** Stages that let the user act; promoted when the request is urgent. */
  actionable?: boolean;
}

export interface IntentDef {
  id: IntentId;
  label: string;
  verb: string; // "You're investigating failed transactions"
  /** Name of an icon in components/Icons.tsx (kept as data so the engine stays UI-free). */
  icon: string;
  /** Root keywords (prefix-matched, typo tolerant) and their weights. */
  keywords: Record<string, number>;
  /** Multi-word phrases matched against normalised text. */
  phrases?: Record<string, number>;
  /** Topic tags used to rank supporting widgets. */
  tags: string[];
  stages: Stage[];
  /** Default time window if the user did not say one (hours back from now, or 'today'). */
  defaultWindow?: 'today' | number;
  density: 'compact' | 'comfortable';
  examples: string[];
}

export const INTENTS: Record<IntentId, IntentDef> = {
  overview: {
    id: 'overview', label: 'Overview', verb: 'Monitoring everything', icon: 'grid',
    keywords: { overview: 4, dashboard: 3, everything: 3, summary: 3, home: 3, reset: 3, default: 2, all: 1 },
    phrases: { 'big picture': 3, 'show all': 2, 'start over': 3 },
    tags: [], stages: [], defaultWindow: 'today', density: 'compact',
    examples: ['Show me the overview'],
  },
  investigate_failures: {
    id: 'investigate_failures', label: 'Investigate failures', verb: 'Investigating failed transactions', icon: 'alert',
    keywords: { fail: 3, unsuccess: 3, declin: 2.5, error: 2, investigat: 3, debug: 3, why: 1.5, root: 1, cause: 1.5, broken: 2, issue: 1.5, problem: 1.5, timeout: 2, drop: 1, bounce: 1.5, spik: 2, rollback: 3, incident: 2.5, outage: 1.5 },
    phrases: { 'root cause': 3, 'not going through': 3, 'success rate': 1.5, 'what went wrong': 3, 'not working': 3, 'what happened': 2.5, 'any issues': 1.5, 'any problems': 1.5, 'roll back': 3 },
    tags: ['failures', 'events', 'gateway', 'errors'],
    stages: [
      { id: 'failed', label: 'Failed Transactions', hint: 'What failed, and how much it costs', widgets: ['impact_summary', 'failed_tx', 'error_codes'] },
      { id: 'root', label: 'Root Cause', hint: 'Which segment is abnormal, and since when', widgets: ['root_cause', 'failure_trend'] },
      { id: 'events', label: 'Related Events', hint: 'Changes and alerts around the onset', widgets: ['related_events', 'gateway_status'] },
      { id: 'resolve', label: 'Resolution', hint: 'Fix, recover, and verify the recovery', widgets: ['resolution', 'incident_timeline', 'recovery_trend'], actionable: true },
    ],
    defaultWindow: 'today', density: 'comfortable',
    examples: ["Investigate today's failed transactions", 'Why are card payments failing?'],
  },
  reconcile_settlements: {
    id: 'reconcile_settlements', label: 'Reconcile settlements', verb: 'Reconciling settlements', icon: 'swap',
    keywords: { settl: 4, reconcil: 4, payout: 3, ledger: 3, mismatch: 3, batch: 1.5, short: 1, missing: 1, books: 2 },
    phrases: { 'close out': 2, 'match payments': 3 },
    tags: ['settlements', 'events'],
    stages: [
      { id: 'batches', label: 'Settlement Batches', hint: 'Expected vs settled per gateway and day', widgets: ['settlements_table', 'settlement_trend'] },
      { id: 'mismatch', label: 'Mismatches', hint: 'Batches that do not add up', widgets: ['settlement_mismatches', 'alerts_feed', 'mismatch_trend'] },
      { id: 'close', label: 'Close Out', hint: 'Resolve and sign off', widgets: ['closeout', 'settlement_recap'], actionable: true },
    ],
    defaultWindow: 24 * 7, density: 'compact',
    examples: ["Reconcile yesterday's settlements"],
  },
  analyze_revenue: {
    id: 'analyze_revenue', label: 'Analyse revenue', verb: 'Analysing revenue', icon: 'trend',
    keywords: { revenue: 4, sales: 3, gmv: 3, trend: 2.5, growth: 3, earn: 2, income: 2, volume: 1.5, report: 2, analy: 1.5, forecast: 2, performance: 1, money: 1 },
    phrases: { 'how much': 1.5, 'how are we doing': 2 },
    tags: ['revenue', 'volume', 'trend', 'merchants', 'methods', 'regions'],
    stages: [
      { id: 'trend', label: 'Trend', hint: 'Where revenue is heading', widgets: ['revenue_summary', 'volume_trend'] },
      { id: 'breakdown', label: 'Breakdown', hint: 'What it is made of', widgets: ['revenue_breakdown', 'region_breakdown'] },
      { id: 'merchants', label: 'Top Merchants', hint: 'Who drives it', widgets: ['top_merchants', 'merchant_trend'] },
      { id: 'report', label: 'Report', hint: 'Package and share', widgets: ['report_export'], actionable: true },
    ],
    defaultWindow: 24 * 7, density: 'compact',
    examples: ['Show revenue trends for last week'],
  },
  manage_disputes: {
    id: 'manage_disputes', label: 'Handle disputes', verb: 'Handling disputes', icon: 'scale',
    keywords: { disput: 4, chargeback: 4, evidence: 3, claim: 1.5, contest: 2, representment: 3, deadline: 1.5 },
    tags: ['disputes'],
    stages: [
      { id: 'open', label: 'Open Disputes', hint: 'Everything awaiting a response', widgets: ['dispute_summary', 'disputes_table'] },
      { id: 'deadlines', label: 'Deadlines', hint: 'What expires first', widgets: ['dispute_deadlines', 'dispute_calendar'] },
      { id: 'respond', label: 'Evidence & Respond', hint: 'Attach proof and submit', widgets: ['dispute_workbench', 'dispute_reasons'], actionable: true },
    ],
    density: 'comfortable',
    examples: ['Review open chargebacks'],
  },
  process_refunds: {
    id: 'process_refunds', label: 'Process refunds', verb: 'Processing refunds', icon: 'undo',
    keywords: { refund: 4, reimburs: 3, return: 1.5, cancel: 1, approv: 1 },
    phrases: { 'money we owe customers': 5, 'money back': 3, 'pay back': 2, 'pending refund': 2, 'process refund': 2 },
    tags: ['refunds'],
    stages: [
      { id: 'queue', label: 'Refund Queue', hint: 'Pending requests', widgets: ['refund_summary', 'refunds_queue'] },
      { id: 'verify', label: 'Verify', hint: 'Check flagged, high-value requests', widgets: ['refund_review', 'refund_trend'] },
      { id: 'process', label: 'Process', hint: 'Approve the rest in bulk', widgets: ['refund_bulk'], actionable: true },
    ],
    density: 'comfortable',
    examples: ['Process pending refunds'],
  },
  review_fraud: {
    id: 'review_fraud', label: 'Review fraud', verb: 'Reviewing suspicious activity', icon: 'shield',
    keywords: { fraud: 4, suspicious: 3.5, risk: 3, scam: 3, fake: 2, velocity: 2, block: 2, stolen: 3, anomal: 2, abuse: 2, attack: 2 },
    phrases: { 'card testing': 4 },
    tags: ['fraud', 'risk', 'alerts'],
    stages: [
      { id: 'signals', label: 'Risk Signals', hint: 'Unusual patterns right now', widgets: ['risk_summary', 'risk_clusters', 'risk_trend'] },
      { id: 'context', label: 'Context', hint: 'Alerts raised by the risk engine', widgets: ['alerts_feed', 'risk_spread'] },
      { id: 'decide', label: 'Decide', hint: 'Block or allow', widgets: ['fraud_actions', 'customer_payments'], actionable: true },
    ],
    defaultWindow: 'today', density: 'comfortable',
    examples: ['Check suspicious transactions'],
  },
  merchant_health: {
    id: 'merchant_health', label: 'Merchant health', verb: 'Reviewing a merchant', icon: 'store',
    keywords: { merchant: 3, seller: 2, store: 1, partner: 1.5, client: 1, doing: 1, perform: 1.5, stats: 1, statistic: 1 },
    phrases: { 'how is': 1.5, 'how are': 1, 'going on': 1.5, 'tell me about': 2, 'what about': 1, 'update on': 1.5, 'check on': 1.5, 'status of': 1.5, 'overview of': 1.5, 'merchant health': 2, 'merchant performance': 1.5, 'which merchant': -2.5, 'top merchant': -2.5, 'merchants ranked': -2.5, 'merchants by': -2 },
    tags: ['merchants', 'failures', 'disputes', 'refunds'],
    stages: [
      { id: 'profile', label: 'Profile', hint: 'At-a-glance health and what just happened', widgets: ['merchant_profile', 'merchant_activity'] },
      { id: 'performance', label: 'Performance', hint: 'Volume and failures over time', widgets: ['volume_trend', 'failure_trend'] },
      { id: 'issues', label: 'Issues', hint: 'Failures, disputes and refunds', widgets: ['failed_tx', 'disputes_table', 'refunds_queue'] },
    ],
    defaultWindow: 24 * 7, density: 'comfortable',
    examples: ['How is Saffron Kitchen doing?'],
  },
  gateway_health: {
    id: 'gateway_health', label: 'Gateway health', verb: 'Checking gateway health', icon: 'server',
    keywords: { gateway: 3, routing: 3, rout: 2.5, reroute: 3, latency: 3, uptime: 3, slow: 2, provider: 1.5, failover: 3, outage: 2, down: 1.5, health: 1, status: 1.5 },
    tags: ['gateway', 'health', 'latency', 'failures'],
    stages: [
      { id: 'status', label: 'Status', hint: 'Live health per gateway', widgets: ['gateway_status', 'latency_trend'] },
      { id: 'errors', label: 'Errors', hint: 'Failure rate and error mix', widgets: ['failure_trend', 'error_codes'] },
      { id: 'routing', label: 'Routing', hint: 'Shift traffic', widgets: ['routing_control', 'card_success_trend'], actionable: true },
    ],
    defaultWindow: 'today', density: 'comfortable',
    examples: ['Is the Kestrel gateway healthy?'],
  },
  compare: {
    id: 'compare', label: 'Compare', verb: 'Comparing segments', icon: 'columns',
    keywords: { compar: 4, vs: 4, versus: 4, against: 2, differen: 2, better: 1.5, worse: 1.5, between: 1, rank: 3 },
    phrases: { 'side by side': 3, 'ranked by': 2, 'rank by': 2, 'league table': 3 },
    tags: ['compare', 'methods', 'regions', 'gateway'],
    stages: [
      { id: 'compare', label: 'Comparison', hint: 'Head-to-head metrics', widgets: ['comparison', 'compare_trend'] },
      { id: 'drivers', label: 'Drivers', hint: 'What explains the gap', widgets: ['method_mix', 'region_breakdown', 'error_codes'] },
    ],
    defaultWindow: 24 * 7, density: 'compact',
    examples: ['Compare UPI vs Card success rate', 'Card success rate today vs yesterday'],
  },
  // Not keyword-detected: the detector builds it when a request names topics from several areas.
  custom_view: {
    id: 'custom_view', label: 'Custom workspace', verb: 'Your custom workspace', icon: 'sparkle',
    keywords: {}, tags: [], stages: [], defaultWindow: 'today', density: 'compact',
    examples: ['Show latency, error codes and refunds for Meridian Bank'],
  },
};

/** Compare, when the request puts two periods side by side ("today vs yesterday") instead of two segments. */
export const PERIOD_STAGES: IntentDef['stages'] = [
  { id: 'compare', label: 'Comparison', hint: 'Both periods, like for like', widgets: ['period_compare', 'period_trend'] },
  { id: 'drivers', label: 'What changed', hint: 'Where the difference comes from', widgets: ['period_drivers'] },
];

/** Compare, when it sets one pair against each other (two named values, or the best and the worst): what explains their gap. */
export const PAIR_STAGES: IntentDef['stages'] = [
  { id: 'compare', label: 'Comparison', hint: 'Head-to-head metrics', widgets: ['comparison', 'compare_trend'] },
  { id: 'drivers', label: 'Drivers', hint: 'What explains the gap', widgets: ['segment_drivers'] },
];

/** The ten predefined tasks (the custom workspace is assembled on demand, never offered as a choice). */
export const INTENT_LIST = Object.values(INTENTS).filter((d) => d.id !== 'custom_view');
