import type { Database, ReceiptKind } from './types';
import type { Scope } from './query';
import type { IntentId } from '../engine/intents';
import { decisionOf, isOpenDispute, refundBatch, scopeKey, scopedDisputes, suspiciousCustomers } from './scoped';

/**
 * Workflow steps whose completion is a fact about the simulation, not a click: they are derived from
 * recorded actions and receipts for the current scope. A reset (or any change to the underlying data)
 * therefore removes the checkmark together with the work, and a reload keeps both.
 */
export function derivedCompletion(intent: IntentId, db: Database, scope: Scope): string[] {
  const key = scopeKey(scope);
  const has = (kind: ReceiptKind) => db.receipts.some((r) => r.kind === kind && r.scopeKey === key);
  const done: string[] = [];
  switch (intent) {
    case 'investigate_failures':
      if (db.incident) done.push('root');
      if (db.incident?.resolvedAt) done.push('resolve');
      break;
    case 'reconcile_settlements':
      if (has('closeout')) done.push('close');
      break;
    case 'process_refunds':
      if (has('refunds') && refundBatch(db, scope).ids.length === 0) done.push('process');
      break;
    case 'review_fraud': {
      const list = suspiciousCustomers(db, scope);
      if (list.length && list.every((c) => decisionOf(db, c.customer))) done.push('decide');
      break;
    }
    case 'manage_disputes':
      if (has('dispute') && !scopedDisputes(db, scope).some(isOpenDispute)) done.push('respond');
      break;
    case 'analyze_revenue':
      if (has('report')) done.push('report');
      break;
    case 'gateway_health':
      if (db.receipts.some((r) => r.kind === 'routing')) done.push('routing');
      break;
  }
  return done;
}
