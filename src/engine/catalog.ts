import type { IntentId } from './intents';

export type WidgetKind = 'kpi' | 'chart' | 'table' | 'timeline' | 'analysis' | 'action' | 'status';

export interface WidgetMeta {
  id: string;
  title: string;
  kind: WidgetKind;
  /** Topic tags used to judge relevance to an intent / entities. */
  tags: string[];
  /** Baseline importance 0..1 when nothing else is known (default dashboard ordering). */
  base: number;
  /** Shown in the default 20-widget dashboard. */
  dashboard?: boolean;
  /** Interacting with this widget is evidence the user is pursuing these intents. */
  signals?: Partial<Record<IntentId, number>>;
  /** One-line subtitle under the title (charts and status cards). */
  sub?: string;
  /** The widget follows the scope's time window, so the subtitle names it. */
  timed?: boolean;
}

const W = (id: string, title: string, kind: WidgetKind, tags: string[], base: number, extra: Partial<WidgetMeta> = {}): WidgetMeta =>
  ({ id, title, kind, tags, base, ...extra });

export const CATALOG: WidgetMeta[] = [
  // ---- the default 20-widget dashboard ----
  W('kpi_volume', 'Payment volume', 'kpi', ['volume', 'revenue'], 0.9, { dashboard: true, signals: { analyze_revenue: 1 } }),
  W('kpi_success', 'Success rate', 'kpi', ['failures', 'health'], 0.95, { dashboard: true, signals: { investigate_failures: 1, gateway_health: 0.5 } }),
  W('kpi_failed', 'Failed payments', 'kpi', ['failures'], 0.92, { dashboard: true, signals: { investigate_failures: 1.5 } }),
  W('kpi_revenue', 'Net revenue', 'kpi', ['revenue'], 0.88, { dashboard: true, signals: { analyze_revenue: 1.5 } }),
  W('kpi_latency', 'Avg auth latency', 'kpi', ['health', 'gateway', 'latency'], 0.7, { dashboard: true, signals: { gateway_health: 1.5 } }),
  W('kpi_refunds', 'Pending refunds', 'kpi', ['refunds'], 0.6, { dashboard: true, signals: { process_refunds: 1.5 } }),
  W('kpi_disputes', 'Open disputes', 'kpi', ['disputes'], 0.6, { dashboard: true, signals: { manage_disputes: 1.5 } }),
  W('kpi_risk', 'High-risk payments', 'kpi', ['fraud', 'risk'], 0.62, { dashboard: true, signals: { review_fraud: 1.5 } }),
  W('volume_trend', 'Volume trend', 'chart', ['volume', 'revenue', 'trend', 'merchants'], 0.75, { dashboard: true, signals: { analyze_revenue: 1 }, sub: 'Payment volume over time', timed: true }),
  W('failure_trend', 'Failure rate over time', 'chart', ['failures', 'trend', 'health', 'gateway'], 0.78, { dashboard: true, signals: { investigate_failures: 1.2, gateway_health: 0.6 }, sub: 'Share of payments that failed', timed: true }),
  W('method_mix', 'Payment method mix', 'chart', ['methods', 'compare', 'revenue'], 0.55, { dashboard: true, signals: { compare: 1, analyze_revenue: 0.5 }, sub: 'Payments by method · hover a slice', timed: true }),
  W('region_breakdown', 'Volume by region', 'chart', ['regions', 'revenue', 'compare'], 0.5, { dashboard: true, signals: { analyze_revenue: 0.8, compare: 0.6 }, sub: 'Payment volume per region', timed: true }),
  W('gateway_status', 'Gateway health', 'status', ['gateway', 'health', 'failures', 'latency'], 0.8, { dashboard: true, signals: { gateway_health: 1.5, investigate_failures: 0.5 }, sub: 'Success rate, latency and card routing', timed: true }),
  W('top_merchants', 'Top merchants', 'chart', ['merchants', 'revenue'], 0.58, { dashboard: true, signals: { merchant_health: 1, analyze_revenue: 0.7 }, sub: 'Ranked by net revenue', timed: true }),
  W('error_codes', 'Error codes', 'chart', ['failures', 'errors'], 0.65, { dashboard: true, signals: { investigate_failures: 1.5 }, sub: 'Failed payments by reason', timed: true }),
  W('recent_tx', 'Recent transactions', 'table', ['transactions'], 0.6, { dashboard: true }),
  W('alerts_feed', 'Ops event log', 'timeline', ['events', 'health', 'alerts'], 0.68, { dashboard: true, signals: { investigate_failures: 0.5, gateway_health: 0.5 } }),
  W('settlements_table', 'Settlements', 'table', ['settlements'], 0.5, { dashboard: true, signals: { reconcile_settlements: 1.5 } }),
  W('refunds_queue', 'Refund queue', 'table', ['refunds'], 0.45, { dashboard: true, signals: { process_refunds: 1.5 } }),
  W('disputes_table', 'Disputes', 'table', ['disputes'], 0.45, { dashboard: true, signals: { manage_disputes: 1.5 } }),

  // ---- task-specific widgets the planner generates for workflows ----
  W('impact_summary', 'Customer & revenue impact', 'kpi', ['failures', 'impact'], 0.4),
  W('failed_tx', 'Failed transactions', 'table', ['failures', 'transactions'], 0.4),
  W('root_cause', 'Root cause analysis', 'analysis', ['failures', 'analysis'], 0.4),
  W('related_events', 'Related events', 'timeline', ['events', 'failures'], 0.4),
  W('resolution', 'Resolution playbook', 'action', ['failures', 'action'], 0.4, { sub: 'Every step acts on the confirmed incident' }),
  W('incident_timeline', 'Incident timeline', 'timeline', ['failures', 'events', 'action'], 0.4, { sub: 'Onset, suspected cause, your actions and the recovery check' }),
  W('settlement_mismatches', 'Mismatched batches', 'analysis', ['settlements'], 0.4),
  W('closeout', 'Close-out checklist', 'action', ['settlements', 'action'], 0.4),
  W('revenue_breakdown', 'Revenue breakdown', 'chart', ['revenue', 'analysis'], 0.4, { sub: 'Net revenue split · pick a dimension', timed: true }),
  W('report_export', 'Report builder', 'action', ['revenue', 'action', 'report'], 0.4),
  W('dispute_deadlines', 'Deadline radar', 'timeline', ['disputes'], 0.4),
  W('dispute_workbench', 'Evidence workbench', 'action', ['disputes', 'action'], 0.4),
  W('refund_review', 'Flagged refunds to verify', 'analysis', ['refunds', 'risk'], 0.4),
  W('refund_bulk', 'Bulk refund processing', 'action', ['refunds', 'action'], 0.4),
  W('risk_clusters', 'Suspicious patterns', 'analysis', ['fraud', 'risk'], 0.4),
  W('fraud_actions', 'Risk decisions', 'action', ['fraud', 'action'], 0.4),
  W('merchant_profile', 'Merchant profile', 'kpi', ['merchants'], 0.4),
  W('routing_control', 'Traffic routing', 'action', ['gateway', 'action', 'routing'], 0.4),
  W('comparison', 'Side-by-side comparison', 'chart', ['compare', 'analysis'], 0.4, { sub: 'Success rate, volume and latency head to head', timed: true }),
  // ---- step summaries: four metrics in one strip instead of a lone, stretched number ----
  W('dispute_summary', 'Dispute summary', 'kpi', ['disputes'], 0.4),
  W('refund_summary', 'Refund summary', 'kpi', ['refunds'], 0.4),
  W('risk_summary', 'Risk summary', 'kpi', ['fraud', 'risk'], 0.4),
  W('revenue_summary', 'Revenue summary', 'kpi', ['revenue', 'volume'], 0.4),
  W('merchant_activity', 'Latest activity', 'table', ['merchants', 'transactions'], 0.4, { sub: 'Most recent payments for this merchant' }),
];

export const META: Record<string, WidgetMeta> = Object.fromEntries(CATALOG.map((w) => [w.id, w]));
export const DASHBOARD_WIDGETS = CATALOG.filter((w) => w.dashboard).map((w) => w.id);

/** Step summaries render as a full-width strip of four metrics. */
export const SUMMARY_WIDGETS = new Set(['dispute_summary', 'refund_summary', 'risk_summary', 'revenue_summary']);
/** Single KPIs a summary strip already shows, so they are never repeated beside it. */
export const SUBSUMES: Record<string, string[]> = {
  dispute_summary: ['kpi_disputes'], refund_summary: ['kpi_refunds'], risk_summary: ['kpi_risk'],
  revenue_summary: ['kpi_revenue', 'kpi_volume'], impact_summary: ['kpi_failed'],
};

/**
 * Topic lexicon for free-form requests. Each area names the widgets that answer it directly;
 * its `family` matches intent tags so the detector can tell whether one workflow already covers a request.
 * Areas with `counts: false` add widgets but never on their own make a request "multi-topic".
 */
export interface Area { id: string; label: string; family: string; roots: string[]; widgets: string[]; counts?: false }

export const AREAS: Area[] = [
  { id: 'latency', label: 'Latency', family: 'gateway', roots: ['latenc', 'slow'], widgets: ['kpi_latency', 'gateway_status'] },
  { id: 'gateways', label: 'Gateway health', family: 'gateway', roots: ['gateway', 'uptime', 'routing'], widgets: ['gateway_status', 'kpi_latency'] },
  { id: 'errors', label: 'Error codes', family: 'failures', roots: ['error', 'declin'], widgets: ['error_codes', 'kpi_failed'] },
  { id: 'failures', label: 'Failures', family: 'failures', roots: ['fail', 'unsuccess'], widgets: ['kpi_failed', 'failure_trend'] },
  { id: 'success', label: 'Success rate', family: 'failures', roots: ['success'], widgets: ['kpi_success', 'failure_trend'] },
  { id: 'refunds', label: 'Refunds', family: 'refunds', roots: ['refund'], widgets: ['refunds_queue', 'kpi_refunds'] },
  { id: 'disputes', label: 'Disputes', family: 'disputes', roots: ['disput', 'chargeback'], widgets: ['disputes_table', 'kpi_disputes'] },
  { id: 'revenue', label: 'Revenue', family: 'revenue', roots: ['revenue', 'sales', 'gmv', 'earn', 'volume'], widgets: ['kpi_revenue', 'volume_trend', 'kpi_volume'] },
  { id: 'merchants', label: 'Top merchants', family: 'merchants', roots: ['merchant', 'seller'], widgets: ['top_merchants'] },
  { id: 'regions', label: 'Regions', family: 'regions', roots: ['region'], widgets: ['region_breakdown'] },
  { id: 'methods', label: 'Payment methods', family: 'methods', roots: ['method'], widgets: ['method_mix'] },
  { id: 'settlements', label: 'Settlements', family: 'settlements', roots: ['settl', 'payout', 'reconcil'], widgets: ['settlements_table'] },
  { id: 'risk', label: 'Risk', family: 'risk', roots: ['fraud', 'risk', 'suspicious'], widgets: ['kpi_risk'] },
  { id: 'events', label: 'Ops events', family: 'events', roots: ['event', 'alert', 'incident'], widgets: ['alerts_feed'] },
  { id: 'transactions', label: 'Recent transactions', family: 'transactions', roots: ['transaction', 'recent'], widgets: ['recent_tx'], counts: false },
];
export const AREA_BY_ID: Record<string, Area> = Object.fromEntries(AREAS.map((a) => [a.id, a]));
