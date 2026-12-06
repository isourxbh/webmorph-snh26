import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { converse, liveApplicable, type Turn, type View } from './engine/converse';
import { droppedMentions, extractEntities } from './engine/entities';
import { detectIntent } from './engine/detect';
import { listOf, planLayout } from './engine/planner';
import { DEFAULT_CONTEXT } from './engine/context';
import { emptyLearned, learnCorrection, type Learned } from './engine/adaptation';
import { INTENT_LIST, type IntentId } from './engine/intents';
import { MERCHANTS, generateDatabase, startOfDay } from './data/generate';
import { applyScope, inr, type Scope } from './data/query';
import { MEASURES, rankRows } from './data/measures';
import { compareSegments, isOpenDispute, scopedDisputes, scopedRefunds, segmentPair, segmentSides } from './data/scoped';
import { periodDrivers } from './data/periods';
import { WIDGETS, type WidgetProps } from './widgets/registry';

/**
 * Questions with one answer ("top merchant this month", "which gateway fails most", "how many refunds
 * yesterday"): read as a ranking by a sensible measure or a count, answered first, the existing widgets below as
 * evidence, and never the same list twice on one screen.
 */
const NOW = new Date('2026-12-04T15:30:00').getTime();
const db = generateDatabase(NOW);
const noop = () => undefined;
const HOME: View = { intent: 'overview', entities: extractEntities('', NOW), query: '' };
const chips = (v: View) => v.entities.mentions.map((m) => m.label);
const applied = (t: Turn) => { if (t.kind !== 'apply') throw new Error(`expected apply, got ${t.kind}`); return t.result; };
function talk(lines: string[], learned?: Learned) {
  let view = HOME;
  return lines.map((q) => {
    const turn = converse(q, view, learned, NOW);
    if (turn.kind === 'apply') view = { intent: turn.result.intent, entities: turn.result.entities, query: q };
    return { q, turn, view };
  });
}
const plan = (v: View, learned = emptyLearned()) => planLayout({ intent: v.intent, entities: v.entities, ctx: DEFAULT_CONTEXT, learned, now: NOW });
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const render = (id: string, v: View, scope: Scope) => {
  const props: WidgetProps = { db, scope, variant: 'full', intent: v.intent, entities: v.entities, refine: noop, completeStage: noop, goIntent: noop, widen: noop, openRecord: noop };
  const W = WIDGETS[id];
  return renderToStaticMarkup(<W {...props} />);
};

/**
 * The command bar with live morph on, edited key by key from one request to another (backspace to where they
 * differ, then type the rest): every state the page shows. Like the command bar, a page never morphs on a
 * half-typed word, a question, or text that has lost a filter the page shows (until Enter).
 */
function editOut(from: View, to: string, learned?: Learned) {
  const was = from.query;
  let keep = 0;
  while (keep < Math.min(was.length, to.length) && was[keep] === to[keep]) keep++;
  const keys = [...Array.from({ length: was.length - keep }, (_, i) => was.slice(0, was.length - i - 1)), ...Array.from({ length: to.length - keep }, (_, i) => to.slice(0, keep + i + 1))];
  let cur = from;
  const states = [`${cur.intent}|${chips(cur).join(',')}`];
  for (const typed of keys) {
    const live = liveApplicable(typed, converse(typed, cur, learned, NOW));
    const dropped = live && !live.followUp && live.intent === cur.intent ? droppedMentions(cur.entities, live.entities) : [];
    if (live && !dropped.length) cur = { intent: live.intent, entities: live.entities, query: typed };
    states.push(`${cur.intent}|${chips(cur).join(',')}`);
  }
  return { states: [...new Set(states)], view: cur };
}

describe('“top merchant of this month” → “this year”', () => {
  const [first] = talk(['top merchant of this month']);
  const month = first.view;

  it('reads as the merchants ranked by net revenue, sure enough to morph live', () => {
    const r = applied(first.turn);
    expect(r.intent).toBe('compare');
    expect(r.confidence).toBeGreaterThanOrEqual(0.62);
    expect(r.entities.compare).toMatchObject({ dim: 'merchant', values: [...MERCHANTS], rank: { by: 'revenue' } });
    expect(r.entities.question).toEqual({ kind: 'rank', dim: 'merchant', rank: { by: 'revenue' } });
    expect(chips(month)).toEqual(['This month']);
  });

  it('edited in place, the page goes from this month’s ranking to this year’s and nothing in between', () => {
    const { states, view } = editOut(month, 'top merchant of this year');
    expect(states).toEqual(['compare|This month', 'compare|This year']);
    expect(view.entities.question).toEqual({ kind: 'rank', dim: 'merchant', rank: { by: 'revenue' } });
    // The answer is this year's leader, the same one the ranked table puts first.
    const scope = plan(view).scope;
    const { ranked } = rankRows(compareSegments(db, scope, view.entities.compare!).rows, { by: 'revenue' });
    const answer = text(render('answer', view, scope));
    expect(answer).toBe(`${ranked[0].v} has the highest net revenue this year, ${MEASURES.revenue.format(ranked[0].value)}`);
    // The runner-up and the field size are the table's to show, not the answer's.
    expect(answer).not.toContain(ranked[1].v);
    expect(text(render('comparison', view, scope))).toMatch(new RegExp(`^Merchants ranked by net revenue # Merchant Net revenue .*? 1 ${ranked[0].v} ${MEASURES.revenue.format(ranked[0].value).replace(/[.]/g, '\\.')}`));
  });

  it('typed from scratch, “this mon…” never shows Monday on its way to “this month”', () => {
    const { states } = editOut(HOME, 'top merchant of this month');
    expect(states.at(-1)).toBe('compare|This month');
    expect(states.filter((x) => /Mon/.test(x))).toEqual([]);
  });

  it('the same edit after “Review a merchant” was once picked for this request', () => {
    // Today's pick learns only its task word; an older browser also learned "top" and "month" for it.
    const picked = learnCorrection(emptyLearned(), 'top merchant of this month', 'merchant_health');
    const older: Learned = { ...emptyLearned(), vocab: { top: { merchant_health: 1.5 }, merchant: { merchant_health: 1.5 }, month: { merchant_health: 1.5 } } };
    for (const learned of [picked, older]) {
      const r = detectIntent('top merchant of this month', learned, NOW);
      expect(r).toMatchObject({ intent: 'compare', needsClarification: false });
      expect(r.confidence).toBeGreaterThanOrEqual(0.62);
      const [start] = talk(['top merchant of this month'], learned);
      expect(editOut(start.view, 'top merchant of this year', learned).states).toEqual(['compare|This month', 'compare|This year']);
    }
  });
});

describe('a pick after a question learns task words only', () => {
  it('no periods, names, filters or ranking words', () => {
    expect(Object.keys(learnCorrection(emptyLearned(), 'top merchant of this month', 'merchant_health').vocab)).toEqual(['merchant']);
    const vocab = learnCorrection(emptyLearned(), 'show failed card payments on Kestrel yesterday in the South', 'investigate_failures').vocab;
    expect(Object.keys(vocab).sort()).toEqual(['failed', 'payment']);
  });

  it('words learned before this rule never tie a period to a task', () => {
    const older: Learned = { ...emptyLearned(), vocab: { month: { merchant_health: 5 }, yesterday: { process_refunds: 5 } } };
    expect(detectIntent('failed payments this month', older, NOW).ranked.flatMap((r) => r.evidence.map((e) => e.term))).not.toContain('month (learned)');
    expect(detectIntent('Show revenue trends for yesterday', older, NOW).intent).toBe('analyze_revenue');
  });
});

describe('superlatives rank by a sensible measure', () => {
  it.each([
    ['best gateway', 'gateway', { by: 'success' }],
    ['worst gateway this week', 'gateway', { by: 'success', low: true }],
    ['which gateway has the most failures today', 'gateway', { by: 'failures' }],
    ['fastest gateway', 'gateway', { by: 'latency', low: true }],
    ['slowest bank', 'bank', { by: 'latency' }],
    ['busiest merchant today', 'merchant', { by: 'payments' }],
    ['which region earns the most', 'region', { by: 'revenue' }],
    ['top 3 merchants by success rate', 'merchant', { by: 'success', n: 3 }],
    ['merchants with the lowest success rate', 'merchant', { by: 'success', low: true }],
    ['top merchants by revenue', 'merchant', { by: 'revenue' }],
    ['best payment method', 'method', { by: 'success' }],
  ])('“%s” → %s by %o', (q, dim, rank) => {
    const r = applied(converse(q, HOME, undefined, NOW));
    expect(r.intent).toBe('compare');
    expect(r.confidence).toBeGreaterThanOrEqual(0.62);
    expect(r.entities.compare).toMatchObject({ dim, rank });
    expect(r.entities.compare!.rank).toEqual(rank);
  });

  it('one name is ranked against the rest; an exclusion leaves it out of the field', () => {
    const one = applied(converse('is Kestrel the best gateway', HOME, undefined, NOW));
    expect(one.entities.compare).toMatchObject({ dim: 'gateway', focus: 'Kestrel', values: ['Kestrel', 'Nimbus', 'Aurora'] });
    const scope = plan({ intent: one.intent, entities: one.entities, query: '' }).scope;
    const { ranked } = rankRows(compareSegments(db, scope, one.entities.compare!).rows, { by: 'success' });
    const pos = ranked.findIndex((x) => x.v === 'Kestrel') + 1;
    const answer = text(render('answer', { intent: one.intent, entities: one.entities, query: '' }, scope));
    expect(answer).toContain(pos === 1 ? 'Kestrel has the highest success rate' : `Kestrel is ${['', '1st', '2nd', '3rd'][pos]} of 3 gateways for success rate`);
    if (pos > 1) expect(answer).toContain(`Behind ${ranked[0].v} by`);
    const out = applied(converse('best gateway except Kestrel', HOME, undefined, NOW));
    expect(out.confidence).toBeGreaterThanOrEqual(0.62);
    expect(out.entities.compare?.values).toEqual(['Nimbus', 'Aurora']);
  });

  it('what it cannot rank honestly keeps its own task', () => {
    expect(detectIntent('which merchant has the most refunds', undefined, NOW)).toMatchObject({ intent: 'process_refunds' });
    expect(detectIntent('which merchant has the most refunds', undefined, NOW).entities.question).toBeUndefined();
    expect(extractEntities('fastest growing merchant', NOW).question).toBeUndefined();
    expect(extractEntities('how many payments will fail on Kestrel tomorrow', NOW).question).toBeUndefined();
    expect(detectIntent('show the biggest refunds for Saffron Kitchen', undefined, NOW).intent).toBe('process_refunds');
  });

  it('a follow-up keeps the ranking; “by success rate” changes what it ranks by', () => {
    const [, south, success] = talk(['top merchant of this month', 'only in South', 'by success rate']);
    expect(chips(south.view)).toEqual(['This month', 'South region']);
    expect(south.view.entities.compare?.rank).toEqual({ by: 'revenue' });
    expect(success.view.entities.compare?.rank).toEqual({ by: 'success' });
    expect(success.view.entities.question).toEqual({ kind: 'rank', dim: 'merchant', rank: { by: 'success' } });
  });
});

describe('the answer first, the evidence below', () => {
  it('a ranking question opens with its answer; the ranked table below does not repeat it as a headline', () => {
    const [{ view }] = talk(['which gateway has the most failures today']);
    const p = plan(view);
    expect(p.stages[0].widgets.map((w) => w.id).slice(0, 2)).toEqual(['answer', 'comparison']);
    expect(p.stages[0].widgets[0].span).toBe(p.columns);
    const { ranked } = rankRows(compareSegments(db, p.scope, view.entities.compare!).rows, { by: 'failures' });
    expect(text(render('answer', view, p.scope))).toContain(`${ranked[0].v} has the most failed payments today, ${ranked[0].value}`);
    const table = render('comparison', view, p.scope);
    expect(table).not.toContain('compare-headline');
    expect(text(table)).toContain('Gateways ranked by failed payments, highest first');
    // The answer is never offered again in the side panel or under Hidden.
    expect([...p.supporting, ...p.tray].some((w) => w.id === 'answer')).toBe(false);
  });

  it('“how many” is counted from the same records as the widgets', () => {
    const [{ view: refunds }] = talk(['how many refunds yesterday']);
    const rp = plan(refunds);
    expect(rp.stages[0].widgets[0].id).toBe('answer');
    const n = scopedRefunds(db, rp.scope).length;
    expect(text(render('answer', refunds, rp.scope))).toMatch(new RegExp(`^${n} refunds? requested yesterday`));

    const [{ view: card }] = talk(['how many card payments today']);
    const cp = plan(card);
    expect(cp.stages[0].widgets[0].id).toBe('answer');
    expect(text(render('answer', card, cp.scope))).toMatch(new RegExp(`^${applyScope(db.transactions, cp.scope).length.toLocaleString('en-IN')} payments today Card`));
  });

  it('when a figure on the page already answers it, that figure is marked instead of repeated', () => {
    for (const [q, id, count] of [
      ['how many open disputes', 'dispute_summary', (s: Scope) => scopedDisputes(db, s).filter(isOpenDispute).length],
      ['how many failed payments today', 'impact_summary', (s: Scope) => applyScope(db.transactions, s).filter((t) => t.status === 'failed').length],
    ] as const) {
      const [{ view }] = talk([q]);
      const p = plan(view);
      const ids = p.stages[0].widgets.map((w) => w.id);
      expect(ids).not.toContain('answer');
      expect(ids[0]).toBe(id);
      const html = render(id, view, p.scope);
      expect(html.match(/is-answer/g)).toHaveLength(1);
      expect(text(html)).toMatch(new RegExp(`Answer ${count(p.scope)}`));
    }
  });
});

describe('no list twice on one screen', () => {
  it('the merchant picker and Top merchants never sit side by side', () => {
    for (const q of ['merchant performance', 'top merchant of this month']) {
      const r = detectIntent(q, undefined, NOW);
      const v: View = { intent: 'merchant_health', entities: r.entities, query: q }; // "Review a merchant", picked
      const p = plan(v);
      expect(p.stages[0].widgets.map((w) => w.id)).toContain('merchant_profile');
      expect(p.supporting.map((w) => w.id)).not.toContain('top_merchants');
      expect(p.tray.find((w) => w.id === 'top_merchants')?.hiddenWhy).toBe('Merchant profile already lists these merchants');
    }
  });

  it('no task, with or without a question, shows the same records in two widgets', () => {
    const requests = ['', 'top merchant of this month', 'how many failed payments today', 'merchant performance', 'how is Saffron Kitchen doing?'];
    for (const def of INTENT_LIST.filter((d) => d.id !== 'custom_view')) {
      for (const q of requests) {
        const p = plan({ intent: def.id as IntentId, entities: detectIntent(q, undefined, NOW).entities, query: q });
        const shown = [...p.stages.flatMap((s) => s.widgets), ...p.supporting, ...p.pinned].map((w) => listOf(w.id, p.scope)).filter(Boolean);
        expect(new Set(shown).size, `${def.id} · “${q}”: ${shown}`).toBe(shown.length);
      }
    }
  });
});

describe('both ends of a ranking, and the answer said once', () => {
  const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').replace(/ ([,;])/g, '$1').trim();
  const ask = (q: string) => { const r = applied(converse(q, HOME, undefined, NOW)); const v: View = { intent: r.intent, entities: r.entities, query: q }; return { v, scope: plan(v).scope }; };

  it.each([
    ['compare the worst and the best merchants', 'merchant', { by: 'success', low: true, ends: true }],
    ['best and worst gateways', 'gateway', { by: 'success', ends: true }],
    ['top vs bottom merchants this month', 'merchant', { by: 'revenue', ends: true }],
    ['highest and lowest revenue merchants', 'merchant', { by: 'revenue', ends: true }],
    ['fastest and slowest banks', 'bank', { by: 'latency', low: true, ends: true }],
    ['the busiest and quietest regions', 'region', { by: 'payments', ends: true }],
  ] as const)('“%s” asks for both ends', (q, dim, rank) => {
    expect(extractEntities(q, NOW).question).toEqual({ kind: 'rank', dim, rank });
  });

  it('two superlatives on two different kinds are not both ends of one ranking', () => {
    expect(extractEntities('worst merchants and best banks', NOW).question?.kind === 'rank' && extractEntities('worst merchants and best banks', NOW).question).not.toMatchObject({ rank: { ends: true } });
    expect(extractEntities('top 3 merchants', NOW).question).toEqual({ kind: 'rank', dim: 'merchant', rank: { by: 'revenue', n: 3 } });
  });

  it('the answer names both ends (every value tied at each), with the gap and whether it is real', () => {
    const { v, scope } = ask('compare the worst and the best banks of all time');
    const { ranked } = rankRows(compareSegments(db, scope, v.entities.compare!).rows, { by: 'success', low: true });
    const f = MEASURES.success.format;
    const at = (x: (typeof ranked)[0]) => ranked.filter((y) => f(y.value) === f(x.value)).map((y) => y.v);
    const low = at(ranked[0]), high = at(ranked[ranked.length - 1]);
    const answer = text(render('answer', v, scope));
    expect(answer).toContain(`${low.join(' and ')} ${low.length > 1 ? 'have' : 'has'} the lowest success rate across all time, ${f(ranked[0].value)}`);
    expect(answer).toContain(`${high.join(' and ')} ${high.length > 1 ? 'have' : 'has'} the highest, ${f(ranked[ranked.length - 1].value)}`);
    expect(answer).toMatch(/A gap of \d+\.\d pts: (a real gap|within normal variation) \(±\d+\.\d at 95%\)\./);
    // The trend draws only the two ends, so the gap between them reads over time.
    const trend = render('compare_trend', v, scope);
    expect(ranked.filter((x) => trend.includes(`${x.v}: success rate`)).map((x) => x.v)).toEqual([ranked[0].v, ranked[ranked.length - 1].v]);
  });

  it('a tie for first names everyone tied; the gap is to the next value outside the tie', () => {
    const { v, scope } = ask('compare the worst and the best merchants');
    const { ranked } = rankRows(compareSegments(db, scope, v.entities.compare!).rows, { by: 'success' });
    const f = MEASURES.success.format;
    const first = ranked.filter((y) => f(y.value) === f(ranked[0].value)).map((y) => y.v);
    const best = ask('best merchant');
    const answer = text(render('answer', best.v, best.scope));
    if (first.length > 1) expect(answer).toContain(`${first.slice(0, -1).join(', ')} and ${first.at(-1)} have the highest success rate in the last 7 days, ${f(ranked[0].value)} Ahead of ${ranked[first.length].v} by`);
    else expect(answer).toMatch(new RegExp(`^${ranked[0].v} has the highest success rate in the last 7 days, ${f(ranked[0].value).replace('.', '\\.')} (Ahead of|$)`));
  });

  it('a top-n answer lists the names; the figures and order are the table’s', () => {
    const { v, scope } = ask('the 3 slowest banks this week');
    const { ranked } = rankRows(compareSegments(db, scope, v.entities.compare!).rows, { by: 'latency' });
    expect(text(render('answer', v, scope))).toBe(`${ranked[0].v}, ${ranked[1].v} and ${ranked[2].v} have the slowest average latency this week`);
  });

  it('names in a headline are inline text on the sentence’s baseline, never a “Name: value” pair', () => {
    const { v, scope } = ask('top merchant this month');
    const html = render('answer', v, scope);
    expect(html).not.toContain('answer-line');
    expect(text(html)).not.toMatch(/ : /);
  });
});

describe('one value against another: “is Kestrel healthier than Aurora?”', () => {
  const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').replace(/ ([,;.])/g, '$1').trim();
  const ask = (q: string) => { const r = applied(converse(q, HOME, undefined, NOW)); const v: View = { intent: r.intent, entities: r.entities, query: q }; return { v, p: plan(v) }; };
  const margin = (a: { successRate: number | null; settled: number }, b: typeof a) =>
    1.96 * Math.sqrt((a.successRate! * (1 - a.successRate!)) / a.settled + (b.successRate! * (1 - b.successRate!)) / b.settled) * 100;

  it.each(['Is the Kestrel gateway healthier than aurora?', 'Is the Kestrel gateway healthier than nimbus?', 'is aurora worse than kestrel', 'is nimbus more reliable than aurora'])(
    '“%s” is answered yes, no or not clearly about the first one named', (q) => {
      const { v, p } = ask(q);
      expect(v.entities.question).toMatchObject({ kind: 'rank', yesNo: true });
      const [x, y] = compareSegments(db, p.scope, v.entities.compare!).rows;
      const f = MEASURES.success.format;
      const level = f(x.s.successRate!) === f(y.s.successRate!);
      const pts = Math.abs(x.s.successRate! - y.s.successRate!) * 100;
      const real = !level && pts > margin(x.s, y.s);
      const asked = !level && (x.s.successRate! > y.s.successRate!) === !(v.entities.question as { rank: { low?: boolean } }).rank.low;
      const answer = text(render('answer', v, p.scope));
      expect(answer.startsWith(!real ? 'Not clearly.' : asked ? 'Yes.' : 'No.'), answer).toBe(true);
      expect(answer).toContain(level ? `${x.v} and ${y.v} are level on success rate` : `${x.v} has a ${x.s.successRate! > y.s.successRate! ? 'higher' : 'lower'} success rate than ${y.v} in the last 7 days, ${f(x.s.successRate!)} vs ${f(y.s.successRate!)}`);
      expect(answer).toMatch(real ? /A real gap of \d+\.\d pts/ : /within normal variation|Within normal variation/i);
      // Never "X and Y have the highest" for two values.
      expect(answer).not.toMatch(/the highest|the lowest/);
    });

  it('“which is more reliable, X or Y?” names the one that is, with no yes or no', () => {
    const { v, p } = ask('which is more reliable, kestrel or aurora?');
    const rows = compareSegments(db, p.scope, v.entities.compare!).rows;
    const [hi, lo] = [...rows].sort((a, b) => b.s.successRate! - a.s.successRate!);
    const answer = text(render('answer', v, p.scope));
    expect(answer).toMatch(new RegExp(`^${hi.v} has a higher success rate than ${lo.v}`));
  });

  it('other measures read as a comparison too: faster, more revenue', () => {
    const fast = ask('is UPI faster than card?');
    const [u, c] = compareSegments(db, fast.p.scope, fast.v.entities.compare!).rows;
    expect(text(render('answer', fast.v, fast.p.scope))).toBe(`${u.s.avgLatency < c.s.avgLatency ? 'Yes' : 'No'}. UPI is ${u.s.avgLatency < c.s.avgLatency ? 'faster' : 'slower'} on average than Card in the last 7 days, ${Math.round(u.s.avgLatency)} ms vs ${Math.round(c.s.avgLatency)} ms`);
  });

  it('“…in terms of volume?” answers on payment volume, with its own trend and no success-rate drivers', () => {
    for (const [q, other] of [['is kestrel better than nimbus in terms of volume?', 'Nimbus'], ['is kestrel better than aurora in terms of volume?', 'Aurora']] as const) {
      const { v, p } = ask(q);
      expect(v.entities.question).toMatchObject({ kind: 'rank', yesNo: true, rank: { by: 'volume' } });
      const [k, o] = compareSegments(db, p.scope, v.entities.compare!).rows;
      const more = k.s.volume > o.s.volume;
      expect(text(render('answer', v, p.scope))).toBe(`${more ? 'Yes' : 'No'}. Kestrel has ${more ? 'more' : 'less'} payment volume than ${other} in the last 7 days, ${inr(k.s.volume)} vs ${inr(o.s.volume)}`);
      const ws = p.stages.map((st) => st.widgets.map((w) => [w.id, w.title]));
      expect(ws).toEqual([[['answer', 'Answer'], ['comparison', 'Gateways by payment volume'], ['compare_trend', 'Payment volume over time']]]);
      const trend = text(render('compare_trend', v, p.scope));
      expect(trend).toMatch(/Kestrel peak ₹[\d.]+ L ahead in \d of 7 days/);
      expect(trend).not.toMatch(/%/);
    }
  });

  it('“Compare A vs B by <measure>” answers on that measure, never on success rate in its place (A1)', () => {
    // A pair whose volume leader is not its success-rate leader, so a silent fallback would show.
    const yest = applyScope(db.transactions, { from: startOfDay(NOW) - 86_400_000, to: startOfDay(NOW) - 1 });
    const of = (m: string) => {
      const txs = yest.filter((t) => t.merchant === m), settled = txs.filter((t) => t.status !== 'pending');
      return { volume: txs.reduce((n, t) => n + t.amount, 0), rate: settled.filter((t) => t.status === 'success' || t.status === 'refunded').length / settled.length };
    };
    const [a, b] = MERCHANTS.flatMap((x, i) => MERCHANTS.slice(i + 1).map((y) => [x, y])).find(([x, y]) => (of(x).volume > of(y).volume) !== (of(x).rate > of(y).rate))!;
    const [hi, lo] = of(a).volume > of(b).volume ? [a, b] : [b, a];
    for (const q of [`Compare ${a} vs ${b} in terms of volume yesterday`, `compare ${a} vs ${b} by volume yesterday`, `${a} vs ${b} volume yesterday`]) {
      const { v, p } = ask(q);
      expect(v.entities.compare, q).toMatchObject({ values: [a, b], rank: { by: 'volume' } });
      expect(text(render('answer', v, p.scope)), q).toBe(`${hi} has more payment volume than ${lo} yesterday, ${inr(of(hi).volume)} vs ${inr(of(lo).volume)}`);
      expect(p.stages.flatMap((st) => st.widgets.map((w) => w.title)), q).toEqual(['Answer', 'Merchants by payment volume', 'Payment volume over time']);
    }
    // The same pair on success rate keeps its own answer: the other merchant leads.
    const rate = ask(`Compare ${a} vs ${b} in terms of success rate yesterday`);
    expect(rate.v.entities.compare?.rank).toBeUndefined();
    expect(text(render('comparison', rate.v, rate.p.scope))).toContain(`${hi === a ? b : a} leads ${hi} by`);
    // Revenue and latency are read too; a failure rate is a rate, never a count of failed payments.
    expect(ask('compare upi vs card by revenue').v.entities.compare?.rank).toEqual({ by: 'revenue' });
    expect(ask('compare kestrel vs aurora by latency').v.entities.compare?.rank).toEqual({ by: 'latency' });
    expect(ask('compare kestrel vs aurora by failure rate').v.entities.compare?.rank).toBeUndefined();
    // Words that describe the payments filter them; they are not the measure.
    expect(ask('compare failed upi vs card payments').v.entities.compare?.rank).toBeUndefined();
    // A measure the console does not keep is said so, not swapped for success rate in silence.
    const aov = ask(`compare ${a} vs ${b} by aov yesterday`);
    expect(aov.v.entities.compare?.rank).toBeUndefined();
    expect(aov.v.entities.ignored?.[0]).toMatchObject({ chip: '“aov” not a measure' });
    expect(aov.v.entities.ignored?.[0].note).toMatch(/^“aov” isn't a measure this console keeps — comparing by success rate/);
  });

  it('“which has more X, A or B?” names the leader and the other one, also when the first named leads', () => {
    const { v, p } = ask('which has more volume, upi or card?');
    const rows = compareSegments(db, p.scope, v.entities.compare!).rows;
    const [hi, lo] = [...rows].sort((a, b) => b.s.volume - a.s.volume);
    expect(hi.v).toBe('UPI');
    expect(text(render('answer', v, p.scope))).toBe(`UPI has more payment volume than Card in the last 7 days, ${inr(hi.s.volume)} vs ${inr(lo.s.volume)}`);
  });

  it('one pair is explained by its own gap: every split of the two sides adds up to it', () => {
    for (const q of ['Is the Kestrel gateway healthier than aurora?', 'compare the worst and the best merchants', 'compare UPI vs card']) {
      const { v, p } = ask(q);
      const drivers = p.stages.find((s) => s.id === 'drivers')!;
      expect(drivers.widgets.map((w) => w.id), q).toEqual(['segment_drivers']);
      // The mix of both sides together explains nothing about the gap between them.
      expect([...p.stages.flatMap((s) => s.widgets), ...p.supporting].map((w) => w.id).filter((id) => ['method_mix', 'region_breakdown', 'error_codes'].includes(id)), q).toEqual([]);
      const pair = segmentPair(db, p.scope, v.entities.compare)!;
      const c = segmentSides(db, p.scope, v.entities.compare!.dim, pair);
      for (const d of ['method', 'bank', 'region', 'errorCode'] as const) {
        if (d === v.entities.compare!.dim) continue;
        expect(periodDrivers(c, d).reduce((a, r) => a + r.effect, 0), `${q} by ${d}`).toBeCloseTo(c.diff!, 6);
      }
      const html = text(render('segment_drivers', v, p.scope));
      expect(html).toMatch(new RegExp(`(of the|leaving a gap of) [+−]\\d+\\.\\d pts( gap)? in success rate between ${pair[0]} and ${pair[1]}`));
    }
    // Rows left over are folded behind a real button, never a bare "1 more" line; a single row is just shown.
    for (const q of ['compare UPI vs card', 'Is the Kestrel gateway healthier than aurora?']) {
      const { v, p } = ask(q);
      const html = render('segment_drivers', v, p.scope);
      expect(html, q).not.toMatch(/<span class="muted">\d+ more<\/span>/);
      expect(html, q).not.toMatch(/Show 1 more/);
      for (const m of html.matchAll(/Show (\d+) more/g)) expect(Number(m[1])).toBeGreaterThan(1);
      expect(html.match(/Show \d+ more/g)?.length ?? 0, q).toBe(html.match(/<button type="button" class="table-more" aria-expanded="false">Show \d+ more/g)?.length ?? 0);
    }
    // Three or more values keep the usual drivers.
    expect(ask('compare UPI vs card vs wallet').p.stages.find((s) => s.id === 'drivers')!.widgets.map((w) => w.id)).not.toContain('segment_drivers');
  });
});
