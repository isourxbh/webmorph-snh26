import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { converse, liveApplicable, type Turn, type View } from './engine/converse';
import { droppedMentions, extractEntities } from './engine/entities';
import { detectIntent } from './engine/detect';
import { listOf, planLayout } from './engine/planner';
import { DEFAULT_CONTEXT } from './engine/context';
import { emptyLearned, learnCorrection, type Learned } from './engine/adaptation';
import { INTENT_LIST, type IntentId } from './engine/intents';
import { MERCHANTS, generateDatabase } from './data/generate';
import { applyScope, type Scope } from './data/query';
import { MEASURES, rankRows } from './data/measures';
import { compareSegments, isOpenDispute, scopedDisputes, scopedRefunds } from './data/scoped';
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
    expect(answer).toContain(`${ranked[0].v} : ${MEASURES.revenue.format(ranked[0].value)} net revenue this year`);
    expect(answer).toContain(`The highest of ${MERCHANTS.length} merchants. Next: ${ranked[1].v}`);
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
    expect(answer).toContain(pos === 1 ? 'The highest of 3 gateways' : `${['', '1st', '2nd', '3rd'][pos]} of 3 gateways. ${ranked[0].v} has the highest`);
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
    expect(text(render('answer', view, p.scope))).toContain(`${ranked[0].v} : ${ranked[0].value} failed payments today The most of 3 gateways.`);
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
