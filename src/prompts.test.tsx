import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { converse, liveApplicable, type Turn, type View } from './engine/converse';
import { extractEntities, futureTime, namedMeasure, parseTime } from './engine/entities';
import { detectIntent } from './engine/detect';
import { planLayout } from './engine/planner';
import { DEFAULT_CONTEXT } from './engine/context';
import { emptyLearned, learnCorrection } from './engine/adaptation';
import { generateDatabase, historyStart } from './data/generate';
import { dateOf, rateText, type Scope } from './data/query';
import { comparePeriods, periodLabel } from './data/periods';
import { WIDGETS, type WidgetProps } from './widgets/registry';
import { GrowContext, HasRegionBreakdownContext } from './widgets/space';
import { enterHint } from './components/CommandBar';

/**
 * Prompts from a review of the command bar, each read the way it was meant: a quarter, "since the beginning", a
 * superlative or comparative with a quality ("most successful", "more reliable … X or Y"), three periods, a split
 * within two periods. The pages they open neither repeat themselves nor leave a step half empty.
 */
const NOW = new Date('2026-12-04T15:30:00').getTime();
const db = generateDatabase(NOW);
const noop = () => undefined;
const HOME: View = { intent: 'overview', entities: extractEntities('', NOW), query: '' };
const chips = (v: View) => v.entities.mentions.map((m) => m.label);
const applied = (t: Turn) => { if (t.kind !== 'apply') throw new Error(`expected apply, got ${t.kind}`); return t.result; };
function talk(lines: string[]) {
  let view = HOME;
  return lines.map((q) => {
    const turn = converse(q, view, undefined, NOW);
    if (turn.kind === 'apply') view = { intent: turn.result.intent, entities: turn.result.entities, query: q };
    return { q, turn, view };
  });
}
const plan = (v: View) => planLayout({ intent: v.intent, entities: v.entities, ctx: DEFAULT_CONTEXT, learned: emptyLearned(), now: NOW });
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const render = (id: string, v: View, scope: Scope, grow = 0, hasRegionBreakdown = false) => {
  const props: WidgetProps = { db, scope, variant: 'full', intent: v.intent, entities: v.entities, refine: noop, completeStage: noop, goIntent: noop, widen: noop, openRecord: noop };
  const W = WIDGETS[id];
  return renderToStaticMarkup(<HasRegionBreakdownContext.Provider value={hasRegionBreakdown}>
    <GrowContext.Provider value={grow}><W {...props} /></GrowContext.Provider>
  </HasRegionBreakdownContext.Provider>);
};
const window = (q: string) => { const t = parseTime(q, NOW); return t && { label: t.label, from: new Date(t.from), to: new Date(t.to) }; };
const at = (y: number, m: number, d: number) => new Date(y, m, d);
const end = (y: number, m: number) => new Date(new Date(y, m + 1, 1).getTime() - 1);

describe('quarters, months and “since the beginning”', () => {
  it.each([
    ['the first quarter of this year', 'Q1 2026', at(2026, 0, 1), end(2026, 2)],
    ['q3 2025', 'Q3 2025', at(2025, 6, 1), end(2025, 8)],
    ['final quarter of last year', 'Q4 2025', at(2025, 9, 1), end(2025, 11)],
    ['second half of last year', 'H2 2025', at(2025, 6, 1), end(2025, 11)],
    ['november', 'November 2026', at(2026, 10, 1), end(2026, 10)],
    ['jan to mar', 'Jan – Mar 2026', at(2026, 0, 1), end(2026, 2)],
    ['last december', 'December 2025', at(2025, 11, 1), end(2025, 11)],
  ])('“%s” → %s', (q, label, from, to) => {
    expect(window(q)).toEqual({ label, from, to });
  });

  it('a period still under way runs to now; one ahead has no data yet', () => {
    expect(window('this quarter')).toEqual({ label: 'This quarter', from: at(2026, 9, 1), to: new Date(NOW) });
    expect(window('q4')).toEqual({ label: 'Q4 2026', from: at(2026, 9, 1), to: new Date(NOW) });
    expect(window('since october')).toMatchObject({ from: at(2026, 9, 1), to: new Date(NOW) });
    expect(futureTime('q1 2027', NOW)).toBe('Q1 2027');
    // A quarter typed with no year, still ahead this year, is last year's.
    const feb = new Date('2027-02-10T12:00:00').getTime();
    expect(parseTime('q4', feb)?.label).toBe('Q4 2026');
  });

  it('typed key by key, a word on its way to another never shows a month or “All time”', () => {
    for (const q of ['refunds for declined payments', 'show every merchant', 'failures in north region', 'refunds for november']) {
      let view = HOME;
      const seen = new Set<string>();
      for (let i = 1; i <= q.length; i++) {
        const live = liveApplicable(q.slice(0, i), converse(q.slice(0, i), view, undefined, NOW));
        if (live) view = { intent: live.intent, entities: live.entities, query: q.slice(0, i) };
        view.entities.mentions.filter((m) => m.key === 'timeLabel').forEach((m) => seen.add(m.label));
      }
      expect([...seen], q).toEqual(q.endsWith('november') ? ['November 2026'] : []);
    }
  });

  it('“may” is a month only as one; “since the start of the month” is this month', () => {
    expect(parseTime('may i see the refunds', NOW)).toBeUndefined();
    expect(parseTime('refunds for may', NOW)?.label).toBe('May 2026');
    expect(parseTime('since the start of the month', NOW)?.label).toBe('This month');
    expect(parseTime('declined payments', NOW)).toBeUndefined();
  });

  it('“since the beginning of the company” is every payment on record, and “company” is not “compare”', () => {
    for (const q of ['since the beginning', 'all time', 'since inception', 'ever']) expect(parseTime(q, NOW)).toMatchObject({ label: 'All time', from: 0 });
    const r = detectIntent('any suspicious card payments since beginning of the company', undefined, NOW);
    expect(r).toMatchObject({ intent: 'review_fraud', needsClarification: false });
    expect(r.ranked.some((x) => x.intent === 'compare')).toBe(false);
    expect(chips({ intent: 'review_fraud', entities: r.entities, query: '' })).toEqual(['All time', 'Card']);
    // A word of its own is never a typo of a task word.
    const restaurant = detectIntent('restaurant payments', undefined, NOW);
    expect(restaurant.ranked.flatMap((x) => x.evidence).some((e) => e.term.startsWith('restaurant'))).toBe(false);
  });

  it('a quarter before the demo data is said once, with ways to go on; a learned pick never asks “Compare which?”', () => {
    const q = "what is saffron kitchens' performance for the first quarter of this year?";
    const turn = converse(q, HOME, undefined, NOW);
    expect(turn.kind).toBe('unsupported');
    if (turn.kind !== 'unsupported') return;
    expect(turn.message).toBe(`There's no data for “Q1 2026” — payments are on record from ${dateOf(historyStart(NOW))}.`);
    expect(turn.choices.map((c) => c.label)).toEqual(['Merchant health · all 14 days', 'Merchant health · last 7 days']);
    expect(turn.choices.every((c) => c.intent === 'merchant_health' && c.entities.scope.merchants?.[0] === 'Saffron Kitchen')).toBe(true);
    // "Performance" once picked as Compare: still about the merchant, nothing to compare.
    const learned = learnCorrection(emptyLearned(), 'gateway performance', 'compare');
    const again = converse('what is saffron kitchens performance', HOME, learned, NOW);
    expect(again.kind).toBe('apply');
    expect(applied(again).intent).toBe('merchant_health');
  });
});

describe('rankings asked with a quality or a comparative', () => {
  it.each([
    ['which the most successfull payment gateway', 'gateway', ['Kestrel', 'Nimbus', 'Aurora'], { by: 'success' }],
    ['which payment gateway is the most successful', 'gateway', ['Kestrel', 'Nimbus', 'Aurora'], { by: 'success' }],
    ['which is most consistent merchant, saffron kitchen or lumen books?', 'merchant', ['Saffron Kitchen', 'Lumen Books'], { by: 'success' }],
    ['which is more reliable gateway , kestrel or aurora?', 'gateway', ['Kestrel', 'Aurora'], { by: 'success' }],
    ['is upi faster than card', 'method', ['UPI', 'Card'], { by: 'latency', low: true }, true],
    ['which earns more, saffron kitchen or lumen books', 'merchant', ['Saffron Kitchen', 'Lumen Books'], { by: 'revenue' }],
    ['kestrel or aurora, which fails more', 'gateway', ['Kestrel', 'Aurora'], { by: 'failures' }],
  ] as [string, string, string[], object, boolean?][])('“%s” → %s %o', (q, dim, values, rank, yesNo) => {
    const r = applied(converse(q, HOME, undefined, NOW));
    expect(r.intent).toBe('compare');
    expect(r.confidence).toBeGreaterThanOrEqual(0.62);
    expect(r.entities.compare).toEqual({ dim, values, rank });
    // Asked as "is X …er than Y?": answered yes or no about X.
    expect(r.entities.question).toEqual({ kind: 'rank', dim, rank, ...(yesNo ? { yesNo } : {}) });
  });

  it('the outcome a ranking is by is its measure, not a filter', () => {
    for (const q of ['which the most successfull payment gateway', 'which gateway has the most failures today']) {
      const r = applied(converse(q, HOME, undefined, NOW));
      expect(r.entities.scope.statuses).toBeUndefined();
      expect(r.entities.mentions.some((m) => m.key === 'statuses')).toBe(false);
    }
    // A count still filters by it.
    expect(extractEntities('how many failed payments today', NOW).scope.statuses).toEqual(['failed']);
  });

  it('treats “on basis of” as a measure phrase when comparing gateways', () => {
    const result = applied(converse('Compare Kestrel vs Nimbus on basis of avg latency', HOME, undefined, NOW));
    expect(result.intent).toBe('compare');
    expect(result.entities.compare).toMatchObject({ values: ['Kestrel', 'Nimbus'], rank: { by: 'latency' } });
    expect(namedMeasure('on basis of aov')).toEqual({ unkept: 'aov' });
  });

  it('“more than ₹5,000” is an amount, and “more” alone ranks nothing', () => {
    const r = extractEntities('upi and card payments more than 5000', NOW);
    expect(r.question).toBeUndefined();
    expect(r.compare?.rank).toBeUndefined();
    expect(extractEntities('show more card and upi payments', NOW).question).toBeUndefined();
  });
});

describe('two periods side by side', () => {
  it('a third period typed is said to be left out', () => {
    const e = extractEntities('card success rate today vs yesterday vs the day before yesterday', NOW);
    expect(e.periods).toEqual([{ unit: 'day', offset: 0 }, { unit: 'day', offset: -1 }]);
    const third = periodLabel({ unit: 'day', offset: -2 }, NOW);
    expect(e.ignored).toEqual([{ term: third, chip: `${third} left out`, note: `Two periods compare at a time — showing today vs yesterday; ${third} is left out` }]);
  });

  it('“UPI vs card” within them is a row each, and the drivers do not split by method again', () => {
    const [{ view }, { view: only }] = talk(['upi vs card success rate today vs yesterday', 'only upi']);
    expect(view.entities.split).toEqual({ dim: 'method', values: ['UPI', 'Card'] });
    const p = plan(view);
    const html = text(render('period_compare', view, p.scope));
    expect(html).toContain('By method');
    for (const v of ['UPI', 'Card'] as const) {
      const c = comparePeriods(db, { ...p.scope, methods: [v] }, view.entities.periods!);
      expect(html).toContain(`${v} ${rateText(c.a.s.successRate)} · ${c.a.s.settled.toLocaleString('en-IN')} ${rateText(c.b.s.successRate)} · ${c.b.s.settled.toLocaleString('en-IN')}`);
    }
    expect(text(render('period_drivers', view, p.scope))).not.toContain('By method');
    // "Only UPI" leaves nothing to set side by side.
    expect(chips(only)).toEqual(['Today vs yesterday', 'UPI']);
    expect(only.entities.split).toBeUndefined();
  });
});

describe('steps that neither repeat nor run empty', () => {
  const sk = talk(["show saffron kitchen's revenue trend in north region"])[0].view;
  const skScope = plan(sk).scope;

  it('the revenue breakdown offers no split the view is pinned to, and uses spare height for the next one', () => {
    const tabs = (html: string) => [...html.matchAll(/role="tab"[^>]*>(\w+)</g)].map((m) => m[1]);
    expect(tabs(render('revenue_breakdown', sk, skScope))).toEqual(['method', 'gateway']);
    const tall = render('revenue_breakdown', sk, skScope, 600);
    expect(tabs(tall)).toEqual([]);
    expect(text(tall).match(/net revenue/g)).toHaveLength(1); // the total in the first centre only
    expect(text(tall)).toContain('3 gateways');
  });

  it('uses merchant for the extra revenue donut only when a region chart already shares the step', () => {
    const [{ view }] = talk(['Show revenue trends for last week']);
    const p = plan(view);
    const stage = p.stages.find((s) => s.id === 'breakdown')!;
    const withRegion = stage.widgets.some((w) => w.id === 'region_breakdown');
    const donuts = (paired: boolean) => [...render('revenue_breakdown', view, p.scope, 280, paired)
      .matchAll(/aria-label="Revenue by (\w+):/g)].map((m) => m[1]);
    expect(donuts(withRegion)).toEqual(['method', 'merchant']);
    expect(donuts(false)).toEqual(['method', 'region']);
  });

  it('Top merchants marks the merchant you named, not the top three', () => {
    const html = render('top_merchants', sk, skScope);
    expect(html.match(/var\(--accent-fill\)/g)).toHaveLength(1);
    expect(html.indexOf('var(--accent-fill)')).toBeLessThan(html.indexOf('Saffron Kitchen') + 400);
  });

  it('under UPI, the fraud review shows no card events and says no one is to be reviewed once', () => {
    const upi = talk(['any suspicious upi payments'])[0].view;
    const p = plan(upi);
    const feed = text(render('alerts_feed', upi, p.scope));
    expect(feed).not.toMatch(/card/i);
    expect(feed).toMatch(/^No related events for UPI\. \d+ events? outside your filter/);
    const card = talk(['any suspicious card payments'])[0].view;
    expect(text(render('alerts_feed', card, plan(card).scope))).toContain('Velocity rule triggered: CUS-7741');
    expect(text(render('fraud_actions', upi, p.scope))).toContain('No customers to review for UPI.');
    const payments = render('customer_payments', upi, p.scope);
    expect(payments).toContain('widget-gone');
    expect(text(payments)).toBe('');
  });

  it('Enter on a request it is unsure of picks the task, it applies nothing', () => {
    const r = detectIntent('performance for the first quarter', undefined, NOW);
    expect(enterHint({ kind: 'clarify', result: r }, [], true)).toBe('Enter to pick the task');
    expect(enterHint(undefined, [], true)).toBe('Enter to apply now');
  });
});
