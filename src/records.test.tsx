import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { extractEntities, parseTime } from './engine/entities';
import { converse, type View } from './engine/converse';
import { scopedRefunds } from './data/scoped';
import { generateDatabase, pendingTotals, startOfDay } from './data/generate';
import { settlementMismatches, shortOf } from './data/scoped';
import { planLayout } from './engine/planner';
import { DEFAULT_CONTEXT } from './engine/context';
import { emptyLearned } from './engine/adaptation';
import { renderRecord } from './components/RecordPanel';
import { ContextBar } from './components/Panels';
import { WIDGETS, type WidgetProps } from './widgets/registry';
import { pushStop, stopLabel, trailAt, type Page, type Stop } from './components/trail';
import type { IntentId } from './engine/intents';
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

describe('the way back holds for every hop', () => {
  // Refunds → RF-889's payment → Verde Grocers health → a payment there → Orbit Electronics health, as recorded.
  const page = (intent: IntentId, query: string) => ({ intent, query, entities: extractEntities(query, NOW) });
  const refunds = page('process_refunds', 'Process pending refunds since last 3days');
  const verde = page('merchant_health', 'How is Verde Grocers doing?');
  const orbit = page('merchant_health', 'How is Orbit Electronics doing?');
  type S = typeof refunds;
  const at = (p: S, records: string[]) => ({ intent: p.intent, query: p.query, session: p, records: records.map((id) => ({ kind: 'tx' as const, id })) });
  const back = (t: Stop<S>[], here: Page) => { const w = trailAt(t, here); return { stop: w[w.length - 1], rest: w.slice(0, -1) }; };

  let trail: Stop<S>[] = [];
  trail = pushStop(trail, at(refunds, ['RF-889', 'TX2HOJ']), verde);
  trail = pushStop(trail, at(verde, ['ST-KES-T', 'TXL06JZ']), orbit);

  it('two hops deep, Back goes to Verde Grocers and its drawer, then to the refunds and theirs', () => {
    const one = back(trail, orbit);
    expect([stopLabel(one.stop.session), one.stop.records.map((r) => r.id)]).toEqual(['Verde Grocers', ['ST-KES-T', 'TXL06JZ']]);
    const two = back(one.rest, verde); // the restored page is Verde Grocers: the rest of the trail still applies
    expect([stopLabel(two.stop.session), two.stop.records.map((r) => r.id)]).toEqual(['Process refunds', ['RF-889', 'TX2HOJ']]);
    expect(trailAt(two.rest, refunds)).toEqual([]); // back where it started: the arrow is Overview again
  });

  it('a merchant review is named by its merchant, so two on the trail can be told apart', () => {
    expect([stopLabel(verde), stopLabel(orbit), stopLabel(refunds)]).toEqual(['Verde Grocers', 'Orbit Electronics', 'Process refunds']);
  });

  it('leaving the trail by another route ends it; opening the page already on screen adds no stop', () => {
    expect(trailAt(trail, page('overview', ''))).toEqual([]);
    expect(trailAt(trail, page('merchant_health', 'How is Orbit Electronics doing this week?'))).toEqual([]);
    expect(pushStop(trail, at(orbit, ['TXL06JZ']), orbit)).toBe(trail);
    // A new hop after leaving starts a fresh trail instead of resuming the old one.
    expect(pushStop(trail, at(refunds, []), verde)).toHaveLength(1);
  });
});

describe('a refund window says how far back, and the queue follows it', () => {
  // Every request used to fall within 72 hours, so 3 days, 5 days and 5 weeks showed the same queue.
  const HOUR = 3_600_000;
  const pendingIn = (d: Database, q: string) => {
    const turn = converse(q, null, undefined, d.now);
    if (turn.kind !== 'apply') throw new Error(`${q}: ${turn.kind}`);
    expect(turn.result.intent).toBe('process_refunds');
    return { chips: turn.result.entities.mentions.map((m) => m.label), rows: scopedRefunds(d, turn.result.entities.scope).filter((r) => r.status === 'pending') };
  };

  it.each(Array.from({ length: 12 }, (_, i) => NOW + i * 53 * 60_000 * 7))('requests span the history; 3 days, 5 days and 2 weeks are different queues (now = %i)', (now) => {
    const d = generateDatabase(now);
    const pending = d.refunds.filter((r) => r.status === 'pending');
    const ages = pending.map((r) => (d.now - r.requestedTs) / HOUR);
    expect(Math.max(...ages)).toBeGreaterThan(6 * 24); // an ageing tail, not just the last 72 hours
    expect(Math.max(...d.refunds.map((r) => d.now - r.requestedTs)) / HOUR).toBeGreaterThan(7 * 24);
    const three = pendingIn(d, 'Process pending refunds since last 3days').rows.length;
    const five = pendingIn(d, 'Process pending refunds since last 5 days').rows.length;
    const weeks = pendingIn(d, 'Process pending refunds since last 5 weeks').rows.length;
    expect(three).toBeGreaterThan(0);
    expect(three).toBeLessThan(five);
    expect(five).toBeLessThan(weeks);
    expect(weeks).toBe(pending.length);
  });

  it.each([
    ['Process pending refunds for 5 days', 'Last 5 days'],
    ['Process pending refunds over 2 weeks', 'Last 2 weeks'],
    ['Process pending refunds within 12 hours', 'Last 12h'],
    ['pending refunds 5 days', 'Last 5 days'],
  ])('“%s” → %s, Pending', (q, label) => {
    const { chips, rows } = pendingIn(db, q);
    expect(chips).toEqual([label, 'Pending']);
    expect(rows.every((r) => r.requestedTs >= parseTime(q, NOW)!.from)).toBe(true);
  });

  it('under a Pending chip the queue and its trend list pending refunds only', () => {
    const e = extractEntities('pending refunds older than 3 days', NOW);
    const props: WidgetProps = { db, scope: e.scope, variant: 'full', intent: 'process_refunds', entities: e, refine: noop, completeStage: noop, goIntent: noop, widen: noop, openRecord: noop };
    const Queue = WIDGETS.refunds_queue;
    const html = text(renderToStaticMarkup(<Queue {...props} />));
    expect(html).not.toMatch(/Processed|Rejected/);
    expect(scopedRefunds(db, e.scope).every((r) => r.status === 'pending')).toBe(true);
    // Without "pending" the queue is the whole history, pending first.
    const all = scopedRefunds(db, extractEntities('refunds older than 3 days', NOW).scope);
    expect(all.some((r) => r.status !== 'pending')).toBe(true);
  });

  it.each([
    ['pending refunds older than 3 days', 'Older than 3 days', 3],
    ['refunds pending for over 5 days', 'Older than 5 days', 5],
    ['pending refunds more than 2 days old', 'Older than 2 days', 2],
  ])('“%s” is an age: requested before then', (q, label, days) => {
    const { chips, rows } = pendingIn(db, q);
    expect(chips).toEqual([label, 'Pending']);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.requestedTs <= NOW - days * 86_400_000)).toBe(true);
    // The other side of the line: together they are the whole queue.
    expect(rows.length + pendingIn(db, `pending refunds in the last ${days} days`).rows.length).toBe(db.refunds.filter((r) => r.status === 'pending').length);
  });

  it('typing an age never shows its opposite on the way', () => {
    for (const full of ['pending refunds older than 3 days', 'refunds pending for over 3 days', 'refunds more than 2 days old']) {
      for (let i = 1; i <= full.length; i++) expect(parseTime(full.slice(0, i), NOW)?.label ?? '', full.slice(0, i)).not.toMatch(/^Last/);
    }
  });

  it('“older” is a word, not a typo of “order”; counts without a unit stay what they were', () => {
    expect(extractEntities('refunds older than 2 weeks', NOW).mentions.map((m) => m.label)).toEqual(['Older than 2 weeks']);
    for (const q of ['refunds 3 days ago', 'next 5 days', 'top 5 merchants', 'refunds every 2 days', 'refunds for 5000']) expect(parseTime(q, NOW)?.label ?? '-', q).not.toMatch(/^(Last|Older)/);
  });

  it('a follow-up on the queue moves the window', () => {
    const first = converse('Process pending refunds for 5 days', null, undefined, NOW);
    if (first.kind !== 'apply') throw new Error(first.kind);
    const view: View = { intent: first.result.intent, entities: first.result.entities, query: 'Process pending refunds for 5 days' };
    const next = converse('older than 5 days', view, undefined, NOW);
    if (next.kind !== 'apply') throw new Error(next.kind);
    expect([next.result.intent, next.result.entities.mentions.map((m) => m.label)]).toEqual(['process_refunds', ['Older than 5 days', 'Pending']]);
  });
});

describe('a failed payment’s error reads on one line', () => {
  it('the error code and its description take the whole row of the facts', () => {
    const t = db.transactions.find((x) => x.status === 'failed' && x.errorCode === 'INVALID_CVV')!;
    const html = renderToStaticMarkup(<>{renderRecord(db, { kind: 'tx', id: t.id }, noop, noop)?.content}</>);
    expect(html).toMatch(/<div class="wide"><dt>Error<\/dt><dd><code>INVALID_CVV<\/code> <span class="muted small">Card security code mismatch<\/span><\/dd><\/div>/);
    // The other facts keep two to a row.
    expect(html).toMatch(/<div><dt>Time<\/dt>/);
  });
});
