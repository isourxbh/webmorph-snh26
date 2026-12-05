/**
 * Widget id → component. Querying lives in data/scoped.ts (shared by display, actions and exports),
 * presentation in the modules below, mutations in data/store.ts.
 */
import type { W } from './shared';
import {
  alertsFeed, disputesTable, errorCodes, failureTrend, gatewayStatus, kpiDisputes, kpiFailed, kpiLatency, kpiRefunds, kpiRevenue, kpiRisk,
  kpiSuccess, kpiVolume, methodMix, recentTx, refundsQueue, regionBreakdown, settlementsTable, topMerchants, volumeTrend,
} from './dashboard';
import { periodCompare, periodDriversW, segmentDriversW, periodTrend } from './periods';
import { failedTx, impactSummary, incidentTimeline, relatedEvents, resolution, rootCause } from './incident';
import { compareTrend, disputeCalendar, disputeReasons, latencyTrend, merchantTrend, mismatchTrend, recoveryTrend, refundTrend, riskSpread, riskTrend, settlementTrend } from './trends';
import {
  cardSuccessTrend, closeout, customerPayments, disputeDeadlines, disputeQueue, disputeWorkbench, fraudActions, refundBulk, refundReview, riskClusters,
  routingControl, settlementMismatchesW, settlementRecap,
} from './operations';
import {
  answer, comparison, disputeSummary, merchantActivity, merchantProfile, refundSummary, reportExport, revenueBreakdown, revenueSummary, riskSummary,
} from './analytics';

export type { WidgetProps, RecordRef, RecordKind } from './shared';
export { dataStart, rootCauseOf } from './shared';

export const WIDGETS: Record<string, W> = {
  kpi_volume: kpiVolume, kpi_success: kpiSuccess, kpi_failed: kpiFailed, kpi_revenue: kpiRevenue, kpi_latency: kpiLatency,
  kpi_refunds: kpiRefunds, kpi_disputes: kpiDisputes, kpi_risk: kpiRisk,
  volume_trend: volumeTrend, failure_trend: failureTrend, method_mix: methodMix, region_breakdown: regionBreakdown,
  gateway_status: gatewayStatus, top_merchants: topMerchants, error_codes: errorCodes, recent_tx: recentTx, alerts_feed: alertsFeed,
  settlements_table: settlementsTable, refunds_queue: refundsQueue, disputes_table: disputesTable,
  period_compare: periodCompare, period_trend: periodTrend, period_drivers: periodDriversW, segment_drivers: segmentDriversW,
  impact_summary: impactSummary, failed_tx: failedTx, root_cause: rootCause, related_events: relatedEvents, resolution, incident_timeline: incidentTimeline,
  settlement_mismatches: settlementMismatchesW, closeout, revenue_breakdown: revenueBreakdown, report_export: reportExport,
  dispute_deadlines: disputeDeadlines, dispute_workbench: disputeWorkbench, refund_review: refundReview, refund_bulk: refundBulk,
  risk_clusters: riskClusters, fraud_actions: fraudActions, merchant_profile: merchantProfile, routing_control: routingControl, comparison,
  dispute_summary: disputeSummary, refund_summary: refundSummary, risk_summary: riskSummary, revenue_summary: revenueSummary,
  merchant_activity: merchantActivity, answer,
  dispute_queue: disputeQueue, card_success_trend: cardSuccessTrend, customer_payments: customerPayments, settlement_recap: settlementRecap,
  compare_trend: compareTrend, latency_trend: latencyTrend, recovery_trend: recoveryTrend, settlement_trend: settlementTrend, merchant_trend: merchantTrend,
  refund_trend: refundTrend, dispute_calendar: disputeCalendar, risk_spread: riskSpread, risk_trend: riskTrend, mismatch_trend: mismatchTrend, dispute_reasons: disputeReasons,
};
