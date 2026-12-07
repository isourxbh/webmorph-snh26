import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { answerOf, converse, type Turn, type View } from './engine/converse';
import { extractEntities } from './engine/entities';
import { planLayout } from './engine/planner';
import { DEFAULT_CONTEXT } from './engine/context';
import { emptyLearned } from './engine/adaptation';
import { generateDatabase, startOfDay } from './data/generate';
import { applyScope, impossibleNote, type Scope } from './data/query';
import { compareSegments, isOpenDispute, refundBatch, scopedDisputes, scopedRefunds, txById } from './data/scoped';
import type { Database, Dispute, Refund, Transaction } from './data/types';
import { WIDGETS, type WidgetProps } from './widgets/registry';
import { isCommandShortcut } from './components/CommandBar';
import { ContextBar } from './components/Panels';
import type { IntentId } from './engine/intents';

/**
 * The command-bar audit's failures, kept fixed: exclusions (S06), amounts (S19, S20), refunds after an
 * investigation (C04), a gateway against a bank (S12) and a typed answer to a question (C02). Each request goes
 * through the real conversation, planner and widgets, and the records behind the page are checked, not only its
 * heading.
 */
const NOW = new Date('2026-12-04T15:30:00').getTime();
const DAY = 86_400_000;
const SOD = startOfDay(NOW);
const base = generateDatabase(NOW);
const noop = () => undefined;
const HOME: View = { intent: 'overview', entities: extractEntities('', NOW), query: '' };

function talk(lines: string[]) {
  let view = HOME;
  let asked: Extract<Turn, { kind: 'ask' }> | undefined;
  return lines.map((q) => {
    const turn = converse(q, view, undefined, NOW, asked);
    asked = turn.kind === 'ask' ? turn : undefined;
    if (turn.kind === 'apply') view = { intent: turn.result.intent, entities: turn.result.entities, query: turn.answer?.query ?? q };
    return { q, turn, view };
  });
}
const last = (lines: string[]) => talk(lines).at(-1)!;
const chips = (v: View) => v.entities.mentions.map((m) => m.label);
const plan = (v: View) => planLayout({ intent: v.intent, entities: v.entities, ctx: DEFAULT_CONTEXT, learned: emptyLearned(), now: NOW });
const header = (v: View) => renderToStaticMarkup(<ContextBar plan={plan(v)} entities={v.entities} confidence={0.9} onRemoveMention={noop} onExplain={noop} onHome={noop} onRate={noop} rated={0} onSave={noop} />);
const render = (id: string, db: Database, scope: Scope, intent: IntentId) => {
  const props: WidgetProps = { db, scope, variant: 'full', intent, entities: HOME.entities, refine: noop, completeStage: noop, goIntent: noop, widen: noop, openRecord: noop };
  const W = WIDGETS[id];
  return renderToStaticMarkup(<W {...props} />);
};
/** The failed payments a view's failure list holds (what its CSV exports). */
const failedIds = (v: View, db = base) => applyScope(db.transactions, plan(v).scope).filter((t) => t.status === 'failed').map((t) => t.id);

describe('S06 · exclusions leave the named values out', () => {
  const only = last(['Show failed payments today only on Kestrel']).view;
  const except = last(['Show failed payments today except on Kestrel']).view;
  const all = last(['Show failed payments today']).view;

  it('explains an exclusion covering every method without opening an unrestricted overview', () => {
    const [before, after] = talk(['Show failed payments today', 'everything except UPI and Card and NetBanking and Wallet']);
    expect(after.turn).toMatchObject({ kind: 'unsupported', message: expect.stringContaining('All tracked payment methods are excluded') });
    expect(after.view).toBe(before.view);
  });

  it('warns when a refund request both includes and excludes the same merchant', () => {
    const { turn, view } = last(['show refunds for Saffron Kitchen except Saffron Kitchen']);
    expect(turn).toMatchObject({ kind: 'unsupported', message: expect.stringContaining('Both included and excluded: Saffron Kitchen') });
    expect(view).toBe(HOME);
  });

  it('“only Kestrel” and “except Kestrel” are disjoint and together are every failure of the day', () => {
    const a = failedIds(only), b = failedIds(except), every = failedIds(all);
    expect(a.length).toBeGreaterThan(0);
    expect(b.length).toBeGreaterThan(0);
    expect(a.filter((id) => b.includes(id))).toEqual([]);
    expect([...a, ...b].sort()).toEqual([...every].sort());
    const byId = txById(base);
    expect(b.every((id) => byId.get(id)!.gateway !== 'Kestrel')).toBe(true);
    // The failure list on the page counts the same payments.
    expect(render('failed_tx', base, plan(except).scope, 'investigate_failures')).toContain(`All ${b.length}<`);
  });

  it('the exclusion is shown as one, in the chips and the header', () => {
    expect(chips(except)).toEqual(['Today', 'Failed', 'Not Kestrel gateway']);
    expect(header(except)).toContain('Not Kestrel gateway');
    expect(chips(only)).toContain('Kestrel gateway');
  });

  it.each(['excluding Kestrel', 'not on Kestrel', 'other than Kestrel', 'apart from Kestrel'])('“%s” reads the same', (words) => {
    const v = last([`Show failed payments today ${words}`]).view;
    expect(failedIds(v).sort()).toEqual(failedIds(except).sort());
    expect(chips(v)).toContain('Not Kestrel gateway');
  });

  it('a follow-up excludes too, and lifting it brings the payments back', () => {
    const [, out, back] = talk(['Show failed payments today', 'except on Kestrel', 'any gateway']);
    expect(out.view.intent).toBe('investigate_failures');
    expect(failedIds(out.view).sort()).toEqual(failedIds(except).sort());
    expect(chips(out.view)).toContain('Not Kestrel gateway');
    expect(failedIds(back.view).sort()).toEqual(failedIds(all).sort());
    // On a Kestrel-only view, "except Kestrel" is every other gateway, named as the exclusion.
    const [, flipped] = talk(['Show failed payments today only on Kestrel', 'except Kestrel']);
    expect(failedIds(flipped.view).sort()).toEqual(failedIds(except).sort());
    expect(chips(flipped.view)).toContain('Not Kestrel gateway');
  });

  it('“except Kestrel gateway” is the same request (the word “gateway” names what is left out, not a task)', () => {
    const { turn, view } = last(['Show failed payments today except Kestrel gateway']);
    expect(turn.kind).toBe('apply');
    expect(failedIds(view).sort()).toEqual(failedIds(except).sort());
  });

  it('an outcome left out keeps every other outcome, named', () => {
    const v = last(['payments not failed today']).view;
    expect(v.entities.scope.statuses).toEqual(['success', 'pending', 'refunded']);
    expect(chips(v)).toEqual(['Today', 'Success', 'Pending', 'Refunded']);
    expect(applyScope(base.transactions, plan(v).scope).some((t) => t.status === 'failed')).toBe(false);
  });

  it('a place after the excluded names applies to the whole request', () => {
    const v = last(['Show failed payments today except on Kestrel in South']).view;
    expect(v.entities.scope.regions).toEqual(['South']);
    expect(chips(v)).toEqual(expect.arrayContaining(['South region', 'Not Kestrel gateway']));
  });
});

describe('S19 / S20 · amounts as written', () => {
  // Three failed payments yesterday on the boundary: ₹4,999, exactly ₹5,000 and ₹5,001.
  const yesterday = base.transactions.filter((t) => t.status === 'failed' && t.ts >= SOD - DAY && t.ts < SOD).slice(0, 3);
  const [below, at, above] = yesterday.map((t) => t.id);
  const amounts: Record<string, number> = { [below]: 4999, [at]: 5000, [above]: 5001 };
  const db: Database = { ...base, transactions: base.transactions.map((t): Transaction => (t.id in amounts ? { ...t, amount: amounts[t.id] } : t)) };
  const ids = (q: string) => failedIds(last([q]).view, db);

  it('reads Indian and western digit grouping as one amount', () => {
    expect(extractEntities('failed payments above ₹5,000', NOW).scope).toMatchObject({ minAmount: 5000, minExclusive: true });
    expect(extractEntities('payments up to ₹1,00,000', NOW).scope).toMatchObject({ maxAmount: 100000 });
    expect(extractEntities('payments over 1,000,000', NOW).scope).toMatchObject({ minAmount: 1000000 });
    expect(extractEntities('payments at least 5k', NOW).scope).toMatchObject({ minAmount: 5000 });
    expect(extractEntities('payments below 2 lakh', NOW).scope).toMatchObject({ maxAmount: 200000, maxExclusive: true });
  });

  it('“above” leaves exactly ₹5,000 out; “at least” keeps it', () => {
    expect(yesterday).toHaveLength(3);
    const strict = ids('Show failed payments above ₹5,000 yesterday');
    expect(strict).toContain(above);
    expect(strict).not.toContain(at);
    expect(strict).not.toContain(below);
    const inclusive = ids('Show failed payments of at least ₹5,000 yesterday');
    expect(inclusive).toEqual(expect.arrayContaining([at, above]));
    expect(inclusive).not.toContain(below);
    // Every row meets both filters.
    const byId = new Map(db.transactions.map((t) => [t.id, t]));
    expect(strict.every((id) => byId.get(id)!.amount > 5000 && byId.get(id)!.ts >= SOD - DAY && byId.get(id)!.ts < SOD)).toBe(true);
  });

  it('“below” leaves exactly ₹5,000 out; “at most” keeps it', () => {
    const strict = ids('Show failed payments below ₹5,000 yesterday');
    expect(strict).toContain(below);
    expect(strict).not.toContain(at);
    const inclusive = ids('Show failed payments of at most ₹5,000 yesterday');
    expect(inclusive).toEqual(expect.arrayContaining([below, at]));
    expect(inclusive).not.toContain(above);
  });

  it('the chips say which: > and < for above and below, ≥ and ≤ for at least and at most', () => {
    expect(chips(last(['Show failed payments above ₹5,000 yesterday']).view)).toContain('> ₹5,000');
    expect(chips(last(['Show failed payments of at least ₹5,000 yesterday']).view)).toContain('≥ ₹5,000');
    expect(chips(last(['Show failed payments of no more than ₹5,000 yesterday']).view)).toContain('≤ ₹5,000');
  });

  it('bounds that contradict each other are kept as typed, match nothing, and say why', () => {
    const v = last(['Show failed payments above ₹5,000 and below ₹500 yesterday']).view;
    expect(v.entities.scope).toMatchObject({ minAmount: 5000, maxAmount: 500, minExclusive: true, maxExclusive: true });
    expect(chips(v)).toEqual(expect.arrayContaining(['> ₹5,000', '< ₹500']));
    expect(failedIds(v, db)).toEqual([]);
    expect(impossibleNote(plan(v).scope)).toMatch(/above ₹5,000 and below ₹500 at once.*between ₹500 and ₹5,000/);
    // The same when the second bound comes as a follow-up: neither bound is dropped or swapped.
    const [, , both] = talk(['Show failed payments yesterday', 'above ₹5,000', 'below ₹500']);
    expect(both.view.entities.scope).toMatchObject({ minAmount: 5000, maxAmount: 500 });
    // The range it suggests reads as a range, not as a comparison.
    const range = last(['Show failed payments between ₹500 and ₹5,000 yesterday']).view;
    expect(range.intent).toBe('investigate_failures');
    expect(range.entities.scope).toMatchObject({ minAmount: 500, maxAmount: 5000 });
    expect(impossibleNote(plan(range).scope)).toBeUndefined();
  });
});

describe('C04 · refunds after a failure investigation', () => {
  const byId = txById(base);
  const of = (merchant: string, card: boolean) => base.transactions.find((t) => t.merchant === merchant && (t.method === 'Card') === card && t.status === 'success')!;
  const skCard = of('Saffron Kitchen', true), skUpi = of('Saffron Kitchen', false), lbCard = of('Lumen Books', true);
  const refund = (id: string, t: Transaction, requestedTs: number, flagged = false): Refund =>
    ({ id, txId: t.id, merchant: t.merchant, amount: 1000 + Number(id.slice(-1)), requestedTs, reason: 'Duplicate charge', status: 'pending', flagged });
  const IN = [refund('RF-T1', skCard, SOD - DAY + 11 * 3_600_000), refund('RF-T2', skCard, SOD - DAY + 12 * 3_600_000, true)];
  const OUT = [
    refund('RF-T3', skCard, SOD - 3 * DAY), // requested three days ago
    refund('RF-T4', skUpi, SOD - DAY + 13 * 3_600_000), // a UPI payment
    refund('RF-T5', lbCard, SOD - DAY + 14 * 3_600_000), // another merchant
    refund('RF-T6', skCard, SOD + 3_600_000), // requested today
  ];
  const db: Database = { ...base, refunds: [...IN, ...OUT] };
  const [, turn] = talk(['Show failed card payments for Saffron Kitchen yesterday', 'What about refunds for the same merchant?']);
  const scope = plan(turn.view).scope;

  it('carries the merchant, the period and the method into refunds, and drops “Failed”', () => {
    expect(byId.get(skCard.id)!.method).toBe('Card');
    expect(turn.view.intent).toBe('process_refunds');
    expect(scope).toMatchObject({ merchants: ['Saffron Kitchen'], methods: ['Card'], timeLabel: 'Yesterday' });
    expect(scope.statuses).toBeUndefined();
    expect(chips(turn.view)).toEqual(['Yesterday', 'Card', 'Saffron Kitchen']);
  });

  it('the queue, the counts and the batch hold the same refunds, and nothing outside the scope', () => {
    expect(scopedRefunds(db, scope).map((r) => r.id)).toEqual(['RF-T1', 'RF-T2']);
    const batch = refundBatch(db, scope);
    expect(batch.ids).toEqual(['RF-T1']);
    expect(batch.held.map((r) => r.id)).toEqual(['RF-T2']);
    const html = plan(turn.view).stages.flatMap((s) => s.widgets).map((w) => render(w.id, db, scope, 'process_refunds')).join('\n');
    expect(html).toContain('RF-T1');
    for (const r of OUT) expect(html, r.id).not.toContain(r.id);
    const bulk = render('refund_bulk', db, scope, 'process_refunds');
    expect(bulk).toContain('Process 1 refund');
    expect(bulk).toContain('Yesterday · Saffron Kitchen · Card');
    expect(render('kpi_refunds', db, scope, 'process_refunds')).toMatch(/>2<.*1 ready/);
  });

  it('with no refunds in the scope, the queue says so and the batch is empty', () => {
    const none: Database = { ...db, refunds: OUT };
    expect(refundBatch(none, scope).ids).toEqual([]);
    expect(render('refunds_queue', none, scope, 'process_refunds')).toContain('No refund requests for Yesterday · Saffron Kitchen · Card.');
    expect(render('refund_bulk', none, scope, 'process_refunds')).toContain('No pending refunds match Yesterday · Saffron Kitchen · Card');
    expect(render('refund_trend', none, scope, 'process_refunds')).toContain('No refund requests for Yesterday · Saffron Kitchen · Card.');
    expect(render('refund_review', none, scope, 'process_refunds')).toContain('No flagged refunds left to verify for Yesterday · Saffron Kitchen · Card.');
  });

  it('the task’s own default window never cuts the backlog', () => {
    const v = last(['Process pending refunds for Saffron Kitchen']).view;
    expect(scopedRefunds(db, plan(v).scope).map((r) => r.id).sort()).toEqual(['RF-T1', 'RF-T2', 'RF-T3', 'RF-T4', 'RF-T6']);
  });

  it('a fresh chargeback task inherits none of it', () => {
    const [, , chargebacks, lumen] = talk(['Show failed card payments for Saffron Kitchen yesterday', 'What about refunds for the same merchant?', 'Show open chargebacks', 'Only for Lumen Books']);
    expect(chargebacks.view.intent).toBe('manage_disputes');
    expect(chips(chargebacks.view)).toEqual([]);
    expect(chips(lumen.view)).toEqual(['Lumen Books']);
  });
});

describe('disputes · “open” is the state now, “yesterday” is when it was opened', () => {
  // Three merchants, so no case lists another as its merchant's history (context beside the queue, not the queue).
  const dispute = (id: string, merchant: string, openedTs: number, status: Dispute['status']): Dispute =>
    ({ ...base.disputes[0], id, merchant, openedTs, dueTs: NOW + 6 * DAY, status, evidence: [] });
  const db: Database = { ...base, disputes: [
    dispute('DSP-T1', 'Saffron Kitchen', SOD - DAY + 10 * 3_600_000, 'open'), // open, opened yesterday
    dispute('DSP-T2', 'Lumen Books', SOD + 2 * 3_600_000, 'open'), // open, opened today
    dispute('DSP-T3', 'Monsoon Travels', SOD - DAY + 12 * 3_600_000, 'won'), // closed, opened yesterday
  ] };
  /** The queue and its count, every step: the open disputes table, summary, deadlines, calendar and workbench. */
  const QUEUE = ['dispute_summary', 'disputes_table', 'dispute_deadlines', 'dispute_calendar', 'dispute_workbench'];
  const page = (v: View) => QUEUE.map((id) => render(id, db, plan(v).scope, 'manage_disputes')).join('\n');
  const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

  it('“Open chargebacks opened yesterday” lists only the open case opened yesterday, and counts one', () => {
    const v = last(['Open chargebacks opened yesterday']).view;
    expect(v.intent).toBe('manage_disputes');
    expect(chips(v)).toEqual(['Yesterday']);
    expect(scopedDisputes(db, plan(v).scope).filter(isOpenDispute).map((d) => d.id)).toEqual(['DSP-T1']);
    const html = page(v);
    expect(html).toContain('DSP-T1');
    expect(html).not.toContain('DSP-T2');
    expect(html).not.toContain('DSP-T3');
    expect(text(render('dispute_summary', db, plan(v).scope, 'manage_disputes'))).toMatch(/Open disputes 1 /);
  });

  it('plain “Show open chargebacks” still lists every open case, whenever it was opened', () => {
    const v = last(['Show open chargebacks']).view;
    expect(scopedDisputes(db, plan(v).scope).filter(isOpenDispute).map((d) => d.id)).toEqual(['DSP-T1', 'DSP-T2']);
    const html = page(v);
    expect(html).toContain('DSP-T1');
    expect(html).toContain('DSP-T2');
    expect(html).not.toContain('DSP-T3');
    expect(text(render('dispute_summary', db, plan(v).scope, 'manage_disputes'))).toMatch(/Open disputes 2 /);
    // On the seeded data too: every open dispute, opened across several days.
    const open = base.disputes.filter(isOpenDispute);
    expect(scopedDisputes(base, plan(v).scope).filter(isOpenDispute)).toEqual(open);
    expect(new Set(open.map((d) => startOfDay(d.openedTs))).size).toBeGreaterThan(1);
  });
});

describe('S12 · a gateway against a bank', () => {
  it('“Compare Kestrel vs Meridian Bank” asks which comparison, and ranks neither against the other', () => {
    const [first] = talk(['Compare Kestrel vs Meridian Bank']);
    expect(first.turn.kind).toBe('ask');
    const t = first.turn as Extract<Turn, { kind: 'ask' }>;
    expect(t.question).toMatch(/Kestrel is a gateway and Meridian Bank is a bank/);
    expect(t.choices.map((c) => c.label)).toEqual(['Kestrel against the other gateways', 'Meridian Bank against the other banks', 'Kestrel against the other gateways, Meridian Bank only']);
    // Each answer compares one kind; only the last keeps the bank, as a filter.
    expect(t.choices[0].entities.scope.banks).toBeUndefined();
    expect(t.choices[0].entities.compare).toMatchObject({ dim: 'gateway', focus: 'Kestrel' });
    expect(t.choices[1].entities.scope.gateways).toBeUndefined();
    expect(t.choices[1].entities.compare).toMatchObject({ dim: 'bank', focus: 'Meridian Bank' });
    expect(t.choices[2].entities.scope.banks).toEqual(['Meridian Bank']);
  });

  it('“Compare gateways for Meridian Bank” compares the gateways on that bank’s payments', () => {
    const { turn, view } = last(['Compare gateways for Meridian Bank']);
    expect(turn.kind).toBe('apply');
    expect(view.entities.compare).toEqual({ dim: 'gateway', values: ['Kestrel', 'Nimbus', 'Aurora'] });
    const scope = plan(view).scope;
    expect(scope.banks).toEqual(['Meridian Bank']);
    const rows = compareSegments(base, scope, view.entities.compare!).rows;
    for (const r of rows) {
      const own = applyScope(base.transactions, { from: scope.from, to: scope.to, banks: ['Meridian Bank'], gateways: [r.v] });
      expect(r.s.count, r.v).toBe(own.length);
    }
  });
});

describe('C02 · a typed answer is the same as a click', () => {
  const [ask] = talk(['Compare payment apps']);
  const question = ask.turn as Extract<Turn, { kind: 'ask' }>;

  it('typing “Gateways” gives the comparison that clicking it gives', () => {
    expect(question.kind).toBe('ask');
    const clicked = question.choices[0];
    const [, typed, pair, south] = talk(['Compare payment apps', 'Gateways', 'Kestrel vs Nimbus', 'Only in South']);
    expect(typed.turn.kind).toBe('apply');
    expect(typed.view.intent).toBe(clicked.intent);
    expect(typed.view.entities).toEqual(clicked.entities);
    expect(typed.view.query).toBe(clicked.query);
    // The app applies a click with the question's own reading: a typed answer carries the same.
    expect(typed.turn.kind === 'apply' && typed.turn.answer).toEqual(clicked);
    expect(typed.turn.kind === 'apply' && typed.turn.result.confidence).toBe(question.result.confidence);
    expect(pair.view.entities.compare?.values).toEqual(['Kestrel', 'Nimbus']);
    expect(south.view.entities.compare?.values).toEqual(['Kestrel', 'Nimbus']);
    expect(south.view.entities.scope.regions).toEqual(['South']);
  });

  it.each([['gateway', 0], ['the gateways please', 0], ['payment methods', 1], ['methods', 1], ['the second one', 1]])('“%s” answers it', (text, i) => {
    expect(answerOf(text as string, question)).toBe(question.choices[i as number]);
  });

  it('a clearly new request still starts its own task', () => {
    expect(answerOf('Show open chargebacks', question)).toBeUndefined();
    expect(last(['Compare payment apps', 'Show open chargebacks']).view.intent).toBe('manage_disputes');
    expect(last(['Compare payment apps', 'Is Kestrel healthy?']).view.intent).toBe('gateway_health');
    expect(last(['Compare payment apps', 'Compare UPI vs Card']).view.entities.compare?.values).toEqual(['UPI', 'Card']);
  });
});

it('only handles Ctrl/Cmd+K when the modal drawer is closed', () => {
  const querySelector = vi.fn((selector: string) => selector === '[role="dialog"]' ? {} : null);
  vi.stubGlobal('document', { querySelector });
  try {
    for (const metaKey of [false, true]) {
      expect(isCommandShortcut({ key: 'K', ctrlKey: !metaKey, metaKey })).toBe(false);
    }
    querySelector.mockReturnValue(null);
    expect(isCommandShortcut({ key: 'k', ctrlKey: true, metaKey: false })).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('keeps refunded payment statuses on Overview and refund requests in the queue', () => {
  const { turn } = last(['show failed successful pending refunded payments']);
  expect(turn).toMatchObject({ kind: 'apply', result: { intent: 'overview' } });
  expect(turn.result.entities.scope.statuses?.slice().sort()).toEqual(['failed', 'pending', 'refunded', 'success']);
  for (const query of ['process pending refunds', 'show processed refunds', 'refunds for Saffron Kitchen']) {
    expect(last([query]).turn).toMatchObject({ kind: 'apply', result: { intent: 'process_refunds' } });
  }
});

it('names the unavailable AOV measure before applying a superlative ranking', () => {
  expect(last(['top merchant of last century by aov']).turn).toMatchObject({
    kind: 'unsupported', message: expect.stringMatching(/aov.*revenue.*volume.*success rate.*latency/i),
  });
});
