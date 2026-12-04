import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { extractEntities, parseTime } from './engine/entities';
import { generateDatabase, pendingTotals, startOfDay } from './data/generate';
import { settlementMismatches, shortOf } from './data/scoped';
import { planLayout } from './engine/planner';
import { DEFAULT_CONTEXT } from './engine/context';
import { emptyLearned } from './engine/adaptation';
import { renderRecord } from './components/RecordPanel';
import { ContextBar } from './components/Panels';
import { WIDGETS, type WidgetProps } from './widgets/registry';
import type { Database } from './data/types';

/**
 * Findings from a recording of the refund workflow: a refund older than the payment it returns, a pending batch
 * that claims no payments while listing them, "last 3days" read as no time at all, and a merchant page opened from
 * a record drawer with no way back.
 */
const NOW = new Date('2026-12-04T15:30:00').getTime();
const db = generateDatabase(NOW);
const noop = () => undefined;
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const record = (d: Database, kind: 'refund' | 'settlement' | 'tx', id: string) => text(renderToStaticMarkup(<>{renderRecord(d, { kind, id }, noop, noop)?.content}</>));

describe('records follow the payment they are about', () => {
  it.each(Array.from({ length: 24 }, (_, i) => NOW + i * 37 * 60_000 * 11))('refunds and disputes come after their payment (now = %i)', (now) => {
    const d = generateDatabase(now);
    const tx = new Map(d.transactions.map((t) => [t.id, t]));
    for (const r of d.refunds) {
      const t = tx.get(r.txId)!;
      expect(r.requestedTs, `${r.id} requested before ${t.id} was captured`).toBeGreaterThan(t.ts);
      expect(r.requestedTs).toBeLessThanOrEqual(d.now);
      expect([r.merchant, r.amount]).toEqual([t.merchant, t.amount]);
    }
    for (const x of d.disputes) expect(x.openedTs, `${x.id} opened before ${x.txId}`).toBeGreaterThan(tx.get(x.txId)!.ts);
  });

  it('a payment’s timeline reads in order: captured, then refund requested', () => {
    const r = db.refunds[0];
    const html = record(db, 'tx', r.txId);
    expect(html.indexOf('Payment authorised')).toBeLessThan(html.indexOf(`Refund ${r.id} requested`));
  });
});

describe('a pending settlement batch carries the payments it lists', () => {
  const sod = startOfDay(NOW);
  const pending = db.settlements.filter((s) => s.status === 'pending');

  it('expected and payment count are today’s successful payments so far, per gateway', () => {
    expect(pending).toHaveLength(3);
    for (const s of pending) {
      const day = db.transactions.filter((t) => t.gateway === s.gateway && t.status === 'success' && t.ts >= sod && t.ts < sod + 86_400_000);
      expect(day.length).toBeGreaterThan(0);
      expect(s.txCount).toBe(day.length);
      expect(s.expected).toBe(day.reduce((a, t) => a + t.amount, 0));
      expect(s.settled).toBe(0);
      expect(shortOf(s)).toBe(0);
    }
  });

  it('stays current as live payments arrive', () => {
    const live = { ...db.transactions[0], id: 'TXL0001', ts: NOW + 1000, gateway: 'Aurora', status: 'success' as const, amount: 1234 };
    const before = db.settlements.find((s) => s.id === 'ST-AUR-T')!;
    const after = pendingTotals({ ...db, transactions: [live, ...db.transactions] }).settlements.find((s) => s.id === 'ST-AUR-T')!;
    expect([after.expected - before.expected, after.txCount - before.txCount]).toEqual([1234, 1]);
    expect(pendingTotals(db)).toBe(db); // nothing changed: the same object, so the store does not re-render
  });

  it('the batch drawer says what is expected so far and never calls a pending batch short', () => {
    const s = db.settlements.find((x) => x.id === 'ST-AUR-T')!;
    const html = record(db, 'settlement', s.id);
    expect(html).toContain(`Payments so far ${s.txCount}`);
    expect(html).toContain('Expected so far');
    expect(html).toContain('Settled not yet');
    expect(html.match(/settles tomorrow/gi)).toHaveLength(1); // the timeline says when; the fact does not repeat it
    expect(html).not.toMatch(/short|Difference/);
    expect(html).toContain('Largest payments in this batch');
  });

  it('tables and the close-out recap show no shortfall for today’s batches', () => {
    const today = { from: sod, to: NOW, timeLabel: 'Today' };
    const props: WidgetProps = ({ db, scope: today, variant: 'full', intent: 'reconcile_settlements', entities: extractEntities('settlements today', NOW), refine: noop, completeStage: noop, goIntent: noop, widen: noop, openRecord: noop });
    const Table = WIDGETS.settlements_table, Recap = WIDGETS.settlement_recap;
    const table = renderToStaticMarkup(<Table {...props} />);
    expect(table).not.toContain('tone-bad');
    expect(text(table)).toContain('not yet');
    expect(settlementMismatches(db, today).short).toBe(0);
    const recap = text(renderToStaticMarkup(<Recap {...props} />));
    expect(recap).not.toMatch(/short ₹/);
  });
});

describe('a number typed against its unit', () => {
  it.each([
    ['Process pending refunds since last 3days', 'Last 3 days'],
    ['refunds last 3days', 'Last 3 days'],
    ['refunds for the past 2weeks', 'Last 2 weeks'],
    ['failures last 12hrs', 'Last 12h'],
    ['refunds since 3 days', 'Last 3 days'],
    ['refunds since 3days', 'Last 3 days'],
  ])('“%s” → %s', (q, label) => {
    expect(parseTime(q, NOW)?.label).toBe(label);
    expect(extractEntities(q, NOW).mentions.map((m) => m.label)).toContain(label);
  });

  it('“since 3days ago” starts that day, never 03:00', () => {
    expect(parseTime('refunds since 3days ago', NOW)?.label).toBe(parseTime('refunds since 3 days ago', NOW)?.label);
    expect(parseTime('refunds since 3days ago', NOW)?.label).not.toMatch(/03:00/);
  });

  it('the refund command from the recording keeps both filters', () => {
    const e = extractEntities('Process pending refunds since last 3days', NOW);
    expect(e.mentions.map((m) => m.label)).toEqual(['Last 3 days', 'Pending']);
    expect(e.scope.from).toBe(NOW - 3 * 86_400_000);
  });
});

describe('a task opened from a record drawer has a way back', () => {
  const v = { intent: 'merchant_health' as const, entities: extractEntities('How is Verde Grocers doing?', NOW) };
  const plan = planLayout({ ...v, ctx: DEFAULT_CONTEXT, learned: emptyLearned(), now: NOW });
  const bar = (back?: { label: string; record?: string; onBack: () => void }) =>
    renderToStaticMarkup(<ContextBar plan={plan} entities={v.entities} confidence={0.9} onRemoveMention={noop} onExplain={noop} onHome={noop} back={back} onRate={noop} rated={0} />);

  it('the arrow returns to the task and record it came from, in place of Overview', () => {
    const html = bar({ label: 'Process refunds', record: 'RF-889', onBack: noop });
    expect(html).toContain('aria-label="Back to Process refunds and RF-889"');
    expect(html).not.toContain('aria-label="Overview"');
  });

  it('without one, the arrow goes to the overview as before', () => {
    expect(bar()).toContain('aria-label="Overview"');
  });
});
