import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { converse, followUpLine, liveApplicable, type Choice, type Turn, type View } from './engine/converse';
import { extractEntities } from './engine/entities';
import { planLayout } from './engine/planner';
import { DEFAULT_CONTEXT } from './engine/context';
import { emptyLearned } from './engine/adaptation';
import { generateDatabase, startOfDay } from './data/generate';
import { applyScope } from './data/query';
import { comparePeriods, periodDrivers } from './data/periods';
import { resolveScope } from './engine/planner';
import { WIDGETS } from './widgets/registry';
import { ClarifyCard, ContextBar } from './components/Panels';
import type { IntentId } from './engine/intents';

/**
 * Conversations in the command bar, end to end: each typed turn is read against the view on screen (as the app
 * does on Enter), the result is planned, the header chips are rendered with the real component, and the payments
 * the page would show are checked against what was asked.
 */
const NOW = new Date('2026-12-04T15:30:00').getTime(); // a Friday
const DAY = 86_400_000;
const SOD = startOfDay(NOW);
const db = generateDatabase(NOW);
const noop = () => undefined;
const HOME: View = { intent: 'overview', entities: extractEntities('', NOW), query: '' };

/** One conversation: every turn's outcome, and the view after it (a question or a gap leaves the view as it was). */
function talk(lines: string[], start: View = HOME) {
  let view = start;
  return lines.map((q) => {
    const turn = converse(q, view, undefined, NOW);
    if (turn.kind === 'apply') view = { intent: turn.result.intent, entities: turn.result.entities, query: q };
    return { q, turn, view };
  });
}
const applied = (t: Turn) => {
  if (t.kind !== 'apply') throw new Error(`expected the request to apply, got ${t.kind}: ${'question' in t ? t.question : 'message' in t ? t.message : ''}`);
  return t.result;
};
const chips = (v: View) => v.entities.mentions.map((m) => m.label);
const plan = (v: View) => planLayout({ intent: v.intent, entities: v.entities, ctx: DEFAULT_CONTEXT, learned: emptyLearned(), now: NOW });
const header = (v: View) => renderToStaticMarkup(<ContextBar plan={plan(v)} entities={v.entities} confidence={0.9} onRemoveMention={noop} onExplain={noop} onHome={noop} onRate={noop} rated={0} onSave={noop} />);
const pick = (c: Choice): View => ({ intent: c.intent, entities: c.entities, query: c.query });
const asked = (t: Turn) => {
  if (t.kind !== 'ask' && t.kind !== 'unsupported') throw new Error(`expected a question or a gap, got ${t.kind}`);
  return t;
};

describe('follow-ups change only what they name', () => {
  it('“why are card payments failing on Kestrel today?” → “what about yesterday?” → “only for Meridian Bank.” → “show open chargebacks”', () => {
    const [first, second, third, fourth] = talk(['Why are card payments failing on Kestrel today?', 'What about yesterday?', 'Only for Meridian Bank.', 'Show open chargebacks']);

    expect(applied(first.turn).intent).toBe('investigate_failures');
    expect(chips(first.view)).toEqual(['Today', 'Card', 'Failed', 'Kestrel gateway']);

    // Only the date changes.
    const y = applied(second.turn);
    expect(y.intent).toBe('investigate_failures');
    expect(chips(second.view)).toEqual(['Yesterday', 'Card', 'Failed', 'Kestrel gateway']);
    expect(y.followUp).toMatchObject({ of: 'Why are card payments failing on Kestrel today?', changed: ['Yesterday instead of Today'], kept: ['Card', 'Failed', 'Kestrel gateway'] });
    expect(second.view.entities.scope).toMatchObject({ from: SOD - DAY, day: SOD - DAY });

    // Only the bank is added; the date and the rest stay.
    expect(applied(third.turn).intent).toBe('investigate_failures');
    expect(chips(third.view)).toEqual(['Yesterday', 'Card', 'Failed', 'Kestrel gateway', 'Meridian Bank']);
    expect(applied(third.turn).followUp?.kept).toEqual(['Yesterday', 'Card', 'Failed', 'Kestrel gateway']);

    // The page shows exactly those payments, and says so in its header.
    const shown = applyScope(db.transactions, plan(third.view).scope);
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.every((t) => t.method === 'Card' && t.gateway === 'Kestrel' && t.bank === 'Meridian Bank' && t.status === 'failed' && t.ts >= SOD - DAY && t.ts < SOD)).toBe(true);
    const html = header(third.view);
    for (const c of ['Yesterday', 'Card', 'Failed', 'Kestrel gateway', 'Meridian Bank']) expect(html).toContain(`>${c} <`);

    // A new task starts fresh: nothing of the investigation is carried into the disputes.
    expect(applied(fourth.turn)).toMatchObject({ intent: 'manage_disputes' });
    expect(fourth.turn.kind === 'apply' && fourth.turn.result.followUp).toBeFalsy();
    expect(chips(fourth.view)).toEqual([]);
  });

  it('the same conversation in other words, typos and shorthand included', () => {
    const turns = talk(['y r card txns failing on kestral?', 'and yday?', 'just meridian', 'the day before', 'without kestrel', 'upi too', 'any bank']);
    const views = turns.map((t) => (applied(t.turn), t.view));
    expect(views[0].intent).toBe('investigate_failures');
    expect(chips(views[0])).toEqual(['Card', 'Failed', 'Kestrel gateway']);
    expect(chips(views[1])).toEqual(['Yesterday', 'Card', 'Failed', 'Kestrel gateway']);
    expect(chips(views[2])).toEqual(['Yesterday', 'Card', 'Failed', 'Kestrel gateway', 'Meridian Bank']);
    // "The day before" moves the day the view shows, one back.
    expect(views[3].entities.scope).toMatchObject({ from: SOD - 2 * DAY, day: SOD - 2 * DAY });
    // "Without Kestrel" on a Kestrel-only view means the other gateways.
    expect(views[4].entities.scope.gateways).toEqual(['Nimbus', 'Aurora']);
    expect(views[5].entities.scope.methods).toEqual(['Card', 'UPI']);
    expect(views[6].entities.scope.banks).toBeUndefined();
    expect(views.every((v) => v.intent === 'investigate_failures')).toBe(true);
  });

  it('“what about …” with a task of its own carries the filters into that task, but not the old status filter', () => {
    const [, , refunds] = talk(['Why are card payments failing on Kestrel today?', 'only Meridian Bank', 'what about refunds?']);
    const r = applied(refunds.turn);
    expect(r.intent).toBe('process_refunds');
    expect(refunds.view.entities.scope).toMatchObject({ methods: ['Card'], gateways: ['Kestrel'], banks: ['Meridian Bank'] });
    expect(refunds.view.entities.scope.statuses).toBeUndefined();
    expect(r.followUp?.changed[0]).toBe('Process refunds instead of Investigate failures');
  });

  it('a request that opens with a task or a question starts fresh, even when it is short', () => {
    for (const q of ["Investigate today's failed transactions", 'How is Saffron Kitchen doing?', 'Review open chargebacks', 'show card payments']) {
      const [, next] = talk(['Why are card payments failing on Kestrel today?', q]);
      const r = applied(next.turn);
      expect(r.followUp, q).toBeUndefined();
      expect(next.view.entities.scope.gateways, q).toBeUndefined();
    }
  });

  it.each(['URGENT card payments down!!', 'card payments are down', 'customers complaining that checkout is broken'])(
    'opens the urgent resolution step for “%s” on its own or after refunds', (q) => {
      const refunds = talk(['Process pending refunds for Saffron Kitchen yesterday'])[0].view;
      for (const start of [HOME, refunds]) {
        const [{ turn, view }] = talk([q], start);
        expect(applied(turn).followUp).toBeUndefined();
        expect(view.intent).toBe('investigate_failures');
        expect(plan(view).stages[0]).toMatchObject({ id: 'resolve', label: 'Act now · Resolution' });
        expect(view.entities.scope.merchants).toBeUndefined();
        expect(view.entities.scope.statuses).toBeUndefined();
        expect(view.entities.scope.refundStates).toBeUndefined();
        expect(view.entities.timeExplicit).toBe(false);
      }
    },
  );

  it('ranks all merchants after a pending refunds request', () => {
    const q = 'top merchant this month';
    const [, next] = talk(['Process pending refunds', q]);
    expect(applied(next.turn).intent).toBe('compare');
    expect(applied(next.turn).followUp).toBeUndefined();
    expect(next.view.entities).toEqual(talk([q])[0].view.entities);
  });

  it('leaves a weak new task to the detector instead of merging its card filter into refunds', () => {
    const q = 'slow card payments today';
    const [, next] = talk(['Process pending refunds', q]);
    expect(next.turn).toEqual(converse(q, null, undefined, NOW));
    expect(next.turn.result.followUp).toBeUndefined();
  });

  it('reads money owed to customers as a refund request', () => {
    const [, next] = talk(['Show revenue trends for last week', 'show me money we owe customers']);
    expect(applied(next.turn).intent).toBe('process_refunds');
    expect(applied(next.turn).followUp).toBeUndefined();
    expect(next.view.entities.timeExplicit).toBe(false);
  });

  it.each(["payouts didn't match the bank file", 'match payments'])('reads “%s” as reconciliation without a calendar filter', (q) => {
    const [{ turn, view }] = talk([q]);
    expect(applied(turn).intent).toBe('reconcile_settlements');
    expect(view.entities.timeExplicit).toBe(false);
    expect(applied(turn).repairs ?? []).not.toContainEqual({ from: 'match', to: 'march' });
  });

  it('keeps the original explanation when live morph or Enter reads the applied text again', () => {
    let view = HOME;
    for (const q of ["Investigate today's failed transactions", 'What about yesterday?', 'the day before']) {
      const result = applied(converse(q, view, undefined, NOW));
      if (view === HOME) expect(result.followUp).toBeUndefined();
      else expect(followUpLine(result.followUp!)).toContain('instead of');
      view = { query: q, intent: result.intent, entities: result.entities, result };
      expect(applied(converse(q, view, undefined, NOW))).toEqual(result);
    }
    const [, yesterday, same] = talk(["Investigate today's failed transactions", 'What about yesterday?', 'only yesterday']);
    expect(applied(yesterday.turn).followUp?.changed).toEqual(['Yesterday instead of Today']);
    expect(followUpLine(applied(same.turn).followUp!)).toBe('');
  });

  it('a follow-up that keeps the task keeps the step you are on (the app passes it through)', () => {
    const [, y] = talk(['Why are card payments failing on Kestrel today?', 'what about yesterday']);
    expect(applied(y.turn).intent).toBe('investigate_failures');
    expect(plan(y.view).stages.map((s) => s.id)).toEqual(['failed', 'root', 'events', 'resolve']);
  });

  it('comparisons grow, shrink and move in time without losing their filters', () => {
    const turns = talk(['Compare UPI vs card success rate', 'what about wallet?', 'last month', 'only on Nimbus', 'card vs upi', 'without wallet']);
    const v = turns.map((t) => (applied(t.turn), t.view));
    expect(v[1].entities.compare?.values).toEqual(['UPI', 'Card', 'Wallet']);
    expect(v[2].entities.scope.timeLabel).toBe('Last 30 days');
    expect(v[3].entities.scope.gateways).toEqual(['Nimbus']);
    // The other order, still the same period and gateway.
    expect(v[4].entities.compare?.values).toEqual(['Card', 'UPI']);
    expect(v[4].entities.scope).toMatchObject({ timeLabel: 'Last 30 days', gateways: ['Nimbus'] });
    expect(v.every((x) => x.intent === 'compare')).toBe(true);
  });

  it('merchant follow-ups by name or by trade', () => {
    const turns = talk(['How is Saffron Kitchen doing?', 'what about lumen books?', 'and the pharmacy', 'last 3 days']);
    expect(turns.map((t) => t.view.entities.scope.merchants)).toEqual([['Saffron Kitchen'], ['Lumen Books'], ['Nova Pharmacy'], ['Nova Pharmacy']]);
    expect(turns.every((t) => t.view.intent === 'merchant_health')).toBe(true);
    expect(turns[3].view.entities.scope.timeLabel).toBe('Last 3 days');
  });

  it('a custom workspace takes and drops topics', () => {
    const turns = talk(['Show latency, error codes and refunds for Meridian Bank', 'also disputes', 'without refunds', 'yesterday']);
    const areas = turns.map((t) => t.view.entities.focus?.areas);
    expect(areas[1]).toContain('disputes');
    expect(areas[2]).not.toContain('refunds');
    expect(turns[3].view).toMatchObject({ intent: 'custom_view' });
    expect(turns[3].view.entities.scope).toMatchObject({ banks: ['Meridian Bank'], timeLabel: 'Yesterday' });
  });
});

describe('names, aliases, dates and comparisons as operators type them', () => {
  const read = (q: string) => applied(converse(q, null, undefined, NOW));

  it('merchants by their trade', () => {
    expect(read('how is the pharmacy doing').entities.scope.merchants).toEqual(['Nova Pharmacy']);
    expect(read('refunds for the gym').entities.scope.merchants).toEqual(['Peak Fitness']);
    expect(read('disputes at our bookstore').entities.scope.merchants).toEqual(['Lumen Books']);
    expect(read('grocery store revenue last week').entities.scope.merchants).toEqual(['Verde Grocers']);
    expect(read("whats up with kestrel").intent).toBe('gateway_health');
  });

  it('date ranges, weekdays and days ago', () => {
    const range = (q: string) => read(q).entities.scope;
    const d = (day: number, month = 11) => new Date(2026, month, day).getTime();
    expect(range('failed payments from 1 dec to 3 dec')).toMatchObject({ from: d(1), to: d(4) - 1 });
    expect(range('revenue between 28 nov and 2 dec')).toMatchObject({ from: d(28, 10), to: d(3) - 1 });
    expect(range('revenue 1-3 dec')).toMatchObject({ from: d(1), to: d(4) - 1 });
    expect(range('settlements dec 1 to 3')).toMatchObject({ from: d(1), to: d(4) - 1 });
    expect(range('refunds since monday')).toMatchObject({ from: d(30, 10), to: NOW });
    expect(range('failures on tuesday')).toMatchObject({ from: d(1), to: d(2) - 1, day: d(1) });
    expect(range('failures 2 days ago')).toMatchObject({ from: SOD - 2 * DAY, day: SOD - 2 * DAY });
    expect(range('failures the day before yesterday')).toMatchObject({ day: SOD - 2 * DAY });
    expect(range('revenue on 2/12')).toMatchObject({ day: d(2) });
    // The clock-time reading is untouched.
    expect(range('failures since 14:30').timeLabel).toBe('Since 14:30');
  });

  it('a named day reads the settlement batches of that day', () => {
    const v = read('reconcile settlements on tuesday');
    expect(v.intent).toBe('reconcile_settlements');
    expect(plan({ intent: v.intent, entities: v.entities, query: '' }).scope.timeLabel).toMatch(/1 Dec/);
  });

  it('comparisons in either order, with the period on either side', () => {
    expect(read('kestrel vs nimbus').entities.compare?.values).toEqual(['Kestrel', 'Nimbus']);
    expect(read('nimbus vs kestrel').entities.compare?.values).toEqual(['Nimbus', 'Kestrel']);
    expect(read('how does nimbus compare to kestrel').entities.compare?.values).toEqual(['Nimbus', 'Kestrel']);
    expect(read('is upi better than card').entities.compare?.values).toEqual(['UPI', 'Card']);
    const a = read('compare upi and card from 1 dec to 3 dec'), b = read('from 1 dec to 3 dec compare card and upi');
    expect([a.intent, b.intent]).toEqual(['compare', 'compare']);
    expect(a.entities.scope.from).toBe(b.entities.scope.from);
    expect(a.entities.scope.to).toBe(b.entities.scope.to);
    expect(b.entities.compare?.values).toEqual(['Card', 'UPI']);
  });
});

describe('two plausible readings: one focused question', () => {
  it('“compare all the payment apps” asks gateways or methods; each answer runs as is', () => {
    const t = asked(converse('compare all the payment apps', HOME, undefined, NOW));
    expect(t.kind).toBe('ask');
    expect(t.choices.map((c) => c.entities.compare?.dim)).toEqual(['gateway', 'method']);
    const gw = pick(t.choices[0]);
    expect(gw.entities.compare?.values).toEqual(['Kestrel', 'Nimbus', 'Aurora']);
    expect(plan(gw).stages[0].widgets.map((w) => w.id)).toContain('comparison');
    const html = renderToStaticMarkup(<ClarifyCard query="compare all the payment apps" result={t.result} reason="unsure" onPick={noop} onDismiss={noop} merchants={[]} onMerchant={noop} showing="Monitoring everything" turn={t} onChoice={noop} />);
    expect(html).toContain('do you mean the gateways or the payment methods?');
    expect((html.match(/class="chip on"/g) ?? []).length).toBe(2);
  });

  it('names of two kinds in one comparison, and “compare” with nothing to compare', () => {
    const mixed = asked(converse('compare kestrel and meridian bank', HOME, undefined, NOW));
    // Each against its own kind, or the first against its kind on the second's payments only.
    expect(mixed.choices.map((c) => c.entities.compare?.focus)).toEqual(['Kestrel', 'Meridian Bank', 'Kestrel']);
    expect(mixed.choices[2].entities.scope.banks).toEqual(['Meridian Bank']);
    expect(asked(converse('compare all', HOME, undefined, NOW)).choices).toHaveLength(5);
  });

  it('a bare name after a task: narrow the task to it, or open its own page?', () => {
    const [, sk] = talk(["Investigate today's failed transactions", 'Saffron Kitchen']);
    const t = asked(sk.turn);
    expect(t.kind).toBe('ask');
    expect(t.choices.map((c) => c.intent)).toEqual(['investigate_failures', 'merchant_health']);
    expect(t.choices[0].entities.scope).toMatchObject({ merchants: ['Saffron Kitchen'], statuses: ['failed'] });
    // The page below stays as it was until an answer is picked.
    expect(sk.view.query).toBe("Investigate today's failed transactions");
  });
});

describe('requests the data can’t answer say what is missing', () => {
  const gap = (q: string, prev: View = HOME) => {
    const t = asked(converse(q, prev, undefined, NOW));
    expect(t.kind, q).toBe('unsupported');
    return t as Extract<Turn, { kind: 'unsupported' }>;
  };

  it.each([
    ['revenue by city last week', /split by city/],
    ['conversion rate by device', /conversion rate.*isn't tracked/],
    ['show customer churn', /churn.*isn't tracked/],
    ['payments in usd', /rupees/],
    ['revenue tomorrow', /no data for “tomorrow”/],
    ['forecast next month revenue', /Forecasts aren't available/],
    ['visa vs mastercard', /card network/],
    ['refunds for amazon', /no merchant, gateway or bank called “Amazon”/],
    ['how is acme doing', /no merchant called “Acme”/],
    ['revenue on 20 dec', /no data for “20 dec”/],
  ])('“%s”', (q, re) => {
    const t = gap(q);
    expect(t.message).toMatch(re);
    // Every way forward is a complete request that runs without another question.
    expect(t.choices.length).toBeGreaterThan(0);
    for (const c of t.choices) expect(planLayout({ intent: c.intent, entities: c.entities, ctx: DEFAULT_CONTEXT, learned: emptyLearned(), now: NOW }).intent).toBe(c.intent);
  });

  it('an unknown name offers the names that exist instead of showing every merchant', () => {
    const t = gap('refunds for amazon');
    expect(t.choices.slice(0, 10).map((c) => c.entities.scope.merchants?.[0])).toHaveLength(10);
    expect(t.choices.every((c) => c.intent === 'process_refunds')).toBe(true);
    // A name a few letters off is offered first.
    const near = gap('how is lumina doing');
    expect(near.note).toBe('Did you mean Lumen Books?');
    expect(near.choices.map((c) => [c.intent, c.entities.scope.merchants])).toEqual([['merchant_health', ['Lumen Books']]]);
  });

  it('a gap in a follow-up leaves the view as it was', () => {
    const [, byCity] = talk(['Why are card payments failing on Kestrel today?', 'what about by city?']);
    expect(byCity.turn.kind).toBe('unsupported');
    expect(chips(byCity.view)).toEqual(['Today', 'Card', 'Failed', 'Kestrel gateway']);
  });
});

describe('two periods side by side', () => {
  const scopeOf = (v: View) => resolveScope(v.intent, v.entities, NOW).scope;
  const render = (id: string, v: View) => {
    const C = WIDGETS[id];
    return renderToStaticMarkup(<C db={{ ...db, now: NOW }} scope={scopeOf(v)} variant="full" intent={v.intent} entities={v.entities}
      refine={noop} completeStage={noop} goIntent={noop} widen={noop} openRecord={noop} />);
  };
  const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, ' ');

  it('“Compare Saffron Kitchen’s card success rate today vs yesterday” → “Only Meridian Bank.”', () => {
    const [first, second] = talk(["Compare Saffron Kitchen's card success rate today vs yesterday", 'Only Meridian Bank.']);
    expect(applied(first.turn).intent).toBe('compare');
    expect(chips(first.view)).toEqual(['Today vs yesterday', 'Card', 'Saffron Kitchen']);
    expect(first.view.entities.periods).toEqual([{ unit: 'day', offset: 0 }, { unit: 'day', offset: -1 }]);
    expect(plan(first.view).stages.map((s) => s.widgets.map((w) => w.id))).toEqual([['period_compare', 'period_trend'], ['period_drivers']]);

    // The follow-up adds the bank; both periods, the merchant and the method stay.
    expect(applied(second.turn).followUp).toMatchObject({ changed: ['Meridian Bank'], kept: ['Today vs yesterday', 'Card', 'Saffron Kitchen'] });
    expect(second.view.entities.periods).toEqual(first.view.entities.periods);
    const c = comparePeriods({ ...db, now: NOW }, scopeOf(second.view), second.view.entities.periods!);
    for (const t of [...c.a.tx, ...c.b.tx]) expect([t.merchant, t.method, t.bank]).toEqual(['Saffron Kitchen', 'Card', 'Meridian Bank']);

    // Like for like: today so far against yesterday up to the same time.
    expect(c.a).toMatchObject({ from: SOD, to: NOW, current: true, cut: false });
    expect(c.b).toMatchObject({ from: SOD - DAY, to: SOD - DAY + (NOW - SOD), cut: true });
    // Settled payments only; the difference is in points of success rate.
    for (const x of [c.a, c.b]) {
      expect(x.s.settled).toBe(x.tx.filter((t) => t.status !== 'pending').length);
      expect(x.s.settled).toBeGreaterThan(0);
    }
    expect(c.diff).toBeCloseTo((c.a.s.successRate! - c.b.s.successRate!) * 100, 6);

    // On screen: both ranges, the counts, both rates, the difference, and the payments behind each figure.
    const raw = render('period_compare', second.view).replace(/&#x27;|&#39;/g, "'");
    const html = text(raw);
    expect(html).toContain(c.a.range);
    expect(html).toContain(c.b.range);
    for (const x of [c.a, c.b]) {
      expect(html).toContain(`${x.s.succeeded} of ${x.s.settled} settled payments went through`);
      expect(raw).toContain(`aria-label="Show the ${x.s.settled} payments behind ${x.label.toLowerCase()}'s`);
    }
    expect(html).toMatch(new RegExp(`Today is ${Math.abs(c.diff!).toFixed(1)} percentage points (below|above) yesterday`));
    expect(html).toContain('Yesterday is counted up to');
  });

  it('“compare today’s failures with last 5 days’ failures”: today against each of the 5 days before it, like for like', () => {
    const [{ turn, view: v }] = talk(["compare today's failures with last 5 days' failures"]);
    expect(applied(turn).intent).toBe('compare');
    expect(v.entities.periods).toEqual([{ unit: 'day', offset: 0 }, { unit: 'day', offset: -1, count: 5 }]);
    expect(v.entities.ignored ?? []).toEqual([]);
    const c = comparePeriods({ ...db, now: NOW }, scopeOf(v), v.entities.periods!);
    expect(c.b.label).toBe('Previous 5 days');
    expect(c.b.starts).toEqual([5, 4, 3, 2, 1].map((n) => SOD - n * DAY));
    // Each of the 5 days counted only up to 15:30, the point today has reached.
    expect(c.b.parts).toEqual(c.b.starts!.map((st) => [st, st + (NOW - SOD)]));
    expect(c.b.cut).toBe(true);
    expect(c.b.tx.length).toBeGreaterThan(0);
    for (const t of c.b.tx) expect(t.ts - startOfDay(t.ts)).toBeLessThanOrEqual(NOW - SOD);
    const html = text(render('period_compare', v));
    expect(html).toMatch(new RegExp(`Today is ${Math.abs(c.diff!).toFixed(1)} percentage points (below|above) the previous 5 days`));
    expect(html).toContain('Each of the 5 days is counted up to 15:30');
    expect(html).toContain(c.b.range);
    expect(html).toMatch(/Previous 5 days, a day/);
    expect(text(render('period_trend', v))).toContain('each day overlaid');
  });

  it('a run of days or weeks sits before the other period, never over it', () => {
    const [y] = talk(['yesterday vs the last 5 days']);
    expect(y.view.entities.periods).toEqual([{ unit: 'day', offset: -1 }, { unit: 'day', offset: -2, count: 5 }]);
    expect(chips(y.view)[0]).toBe('Yesterday vs the 5 days before yesterday');
    expect(y.view.entities.ignored ?? []).toEqual([]);
    const c = comparePeriods({ ...db, now: NOW }, scopeOf(y.view), y.view.entities.periods!);
    expect(c.b).toMatchObject({ from: SOD - 6 * DAY, to: SOD - DAY - 1, cut: false });
    const [w] = talk(['success rate this week vs the previous four weeks']);
    expect(w.view.entities.periods).toEqual([{ unit: 'week', offset: 0 }, { unit: 'week', offset: -1, count: 4 }]);
  });

  it('with nothing settled on one side, there is no difference to report', () => {
    const [v] = talk(['card success rate this month vs last month']).map((x) => x.view);
    const c = comparePeriods({ ...db, now: NOW }, scopeOf(v), v.entities.periods!);
    expect(c.b.s.settled).toBe(0);
    expect(c.diff).toBeNull();
    const html = text(render('period_compare', v));
    expect(html).toContain('No difference to report: last month has no settled payments');
    expect(html).not.toMatch(/percentage points/);
    expect(html).toMatch(/Payments are on record from/);
    expect(text(render('period_drivers', v))).toContain('No change to explain');
  });

  it('the rows of every split add up to the change', () => {
    const [v] = talk(['card success rate today vs yesterday']).map((x) => x.view);
    const c = comparePeriods({ ...db, now: NOW }, scopeOf(v), v.entities.periods!);
    for (const dim of ['gateway', 'bank', 'region', 'merchant'] as const) {
      expect(periodDrivers(c, dim).reduce((s, d) => s + d.effect, 0), dim).toBeCloseTo(c.diff!, 6);
    }
    // The failing Kestrel path explains most of today's drop.
    expect(periodDrivers(c, 'gateway')[0].value).toBe('Kestrel');
    expect(text(render('period_drivers', v))).toMatch(/Kestrel accounts for −\d+\.\d pts of the −\d+\.\d pts change/);
  });

  it('one period named during a comparison is compared with the one before it; “only” ends the comparison', () => {
    const [, week, before, only] = talk(['today vs yesterday', 'what about this week?', 'the week before', 'only yesterday']);
    expect(chips(week.view)).toEqual(['This week vs last week']);
    expect(chips(before.view)).toEqual(['Last week vs week of 16 Nov']);
    expect(applied(before.turn).followUp?.changed).toEqual(['Last week vs week of 16 Nov instead of This week vs last week']);
    expect(only.view.entities.periods).toBeUndefined();
    expect(chips(only.view)).toEqual(['Yesterday']);
  });

  it('“compare with yesterday” puts the view’s own day beside it, filters kept', () => {
    const [, cmp] = talk(['Why are card payments failing on Kestrel today?', 'compare with yesterday']);
    expect(applied(cmp.turn).intent).toBe('compare');
    expect(chips(cmp.view)).toEqual(['Today vs yesterday', 'Card', 'Failed', 'Kestrel gateway']);
    // From the home page too.
    const [home] = talk(['compare with yesterday']);
    expect(chips(home.view)).toEqual(['Today vs yesterday']);
  });

  it('another task keeps the first period; two periods without “vs” are one window', () => {
    const [, refunds] = talk(['today vs yesterday', 'what about refunds?']);
    expect(refunds.view.intent).toBe('process_refunds');
    expect(refunds.view.entities.periods).toBeUndefined();
    expect(chips(refunds.view)).toEqual(['Today']);
    const [both] = talk(['refunds today and yesterday']);
    expect(both.view.entities.periods).toBeUndefined();
    expect(both.view.entities.scope).toMatchObject({ from: SOD - DAY, timeLabel: 'Since yesterday' });
  });

  it.each([
    ['week over week', 'This week vs last week'], ['is today worse than yesterday?', 'Today vs yesterday'],
    ['upi success rate yesterday vs today', 'Yesterday vs today'], ['mom', 'This month vs last month'],
  ])('“%s” → %s', (q, label) => {
    const [v] = talk([q]);
    expect(applied(v.turn).intent).toBe('compare');
    expect(v.view.entities.scope.timeLabel).toBe(label);
  });
});

describe('words it has never seen', () => {
  it('are named back, with the tasks to teach it (the answer is learned for next time)', () => {
    const t = converse('show me the leaky bucket', HOME, undefined, NOW);
    expect(t.kind).toBe('clarify');
    const html = renderToStaticMarkup(<ClarifyCard query="show me the leaky bucket" result={t.result} reason="unsure" onPick={noop} onDismiss={noop} merchants={[]} onMerchant={noop} showing="x" />);
    expect(html).toContain('I don&#x27;t know “leaky bucket” yet — which task is it?');
    expect(html).toContain('I&#x27;ll remember it');
  });
});

describe('typing keeps the last valid dashboard', () => {
  /** What live morph would do at every keystroke of `typed`, given the view on screen. */
  function typeOut(typed: string, view: View) {
    const states: string[] = [];
    let cur = view;
    for (let i = 1; i <= typed.length; i++) {
      const text = typed.slice(0, i);
      const r = liveApplicable(text, converse(text, cur, undefined, NOW));
      if (r) cur = { intent: r.intent, entities: r.entities, query: cur.query };
      states.push(`${cur.intent}|${chips(cur).join(',')}`);
    }
    return [...new Set(states)];
  }
  const start = talk(['Why are card payments failing on Kestrel today?'])[0].view;

  it('a follow-up typed letter by letter only ever shows the view before and after it', () => {
    expect(typeOut('What about yesterday?', start)).toEqual([
      'investigate_failures|Today,Card,Failed,Kestrel gateway',
      'investigate_failures|Yesterday,Card,Failed,Kestrel gateway',
    ]);
    expect(typeOut('Only for Meridian Bank.', start)).toEqual([
      'investigate_failures|Today,Card,Failed,Kestrel gateway',
      'investigate_failures|Today,Card,Failed,Kestrel gateway,Meridian Bank',
    ]);
  });

  it('questions, gaps and half-typed words never reach the page', () => {
    for (const q of ['compare all the payment apps', 'refunds for amazon', 'revenue by city']) {
      for (let i = 1; i <= q.length; i++) {
        const text = q.slice(0, i);
        const r = liveApplicable(text, converse(text, start, undefined, NOW));
        if (r && i === q.length) throw new Error(`${q} would be applied`);
      }
    }
    expect(liveApplicable('only for mer', converse('only for mer', start, undefined, NOW))).toBeNull();
    expect(liveApplicable('what about yes', converse('what about yes', start, undefined, NOW))).toBeNull();
  });
});

/** A guard against regressions in the example prompts themselves. */
describe('the example prompts still read as before', () => {
  it.each([
    ["Investigate today's failed transactions", 'investigate_failures'], ['URGENT: card payments failing on Kestrel!', 'investigate_failures'],
    ["Reconcile yesterday's settlements", 'reconcile_settlements'], ['Show revenue trends for last week', 'analyze_revenue'],
    ['Compare UPI vs card success rate', 'compare'], ['Any suspicious card testing today?', 'review_fraud'], ['Review open chargebacks', 'manage_disputes'],
    ['How is Saffron Kitchen doing?', 'merchant_health'], ['Is the Kestrel gateway healthy?', 'gateway_health'], ['Process pending refunds', 'process_refunds'],
    ['Show latency, error codes and refunds for Meridian Bank', 'custom_view'],
  ] as [string, IntentId][])('“%s” → %s', (q, intent) => {
    expect(applied(converse(q, null, undefined, NOW)).intent).toBe(intent);
    // …and in the middle of another conversation, they start fresh.
    const [, again] = talk(['Why are card payments failing on Kestrel today?', q]);
    expect(applied(again.turn).followUp).toBeUndefined();
  });
});
