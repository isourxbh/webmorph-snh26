import { describe, expect, it } from 'vitest';
import { detectIntent } from './detect';
import { entitySignature, extractEntities, parseTime } from './entities';
import { fillRows, planLayout, type PlannedWidget } from './planner';
import { DEFAULT_CONTEXT, type UIContext } from './context';
import { emptyLearned, implicitIntent, learnCorrection, rateLayout, rateWidget, recordInteraction, setHidden, togglePin } from './adaptation';
import { matchRoot } from './text';
import { repairQuery } from './spell';
import { generateDatabase, startOfDay } from '../data/generate';
import { applyScope, earlyDayNote, summarize, timeOf } from '../data/query';
import type { OpsEvent, Transaction } from '../data/types';
import { correlateEvents, describeCluster, detectOnset, findRootCauses, MIN_HISTORY } from './analysis';
import { api, store } from '../data/store';
import { rootCauseOf } from '../widgets/shared';

const NOW = new Date('2026-12-03T15:30:00').getTime();
const plan = (q: string, ctx: Partial<UIContext> = {}, learned = emptyLearned()) => {
  const r = detectIntent(q, learned, NOW);
  return planLayout({ intent: r.intent ?? 'overview', entities: r.entities, ctx: { ...DEFAULT_CONTEXT, ...ctx }, learned, now: NOW });
};

describe('text matching', () => {
  it('matches roots by prefix and tolerates one typo', () => {
    expect(matchRoot('failed', 'fail')).toBe(1);
    expect(matchRoot('settlements', 'settl')).toBe(1);
    expect(matchRoot('setlement', 'settl')).toBe(0.8);
    expect(matchRoot('cat', 'fail')).toBe(0);
  });

  it('keeps typo tolerance narrow: no fuzzy hits on short words or different opening letters', () => {
    expect(matchRoot('tpending', 'trend')).toBe(0);
    expect(matchRoot('book', 'books')).toBe(0);
    expect(matchRoot('refnd', 'refund')).toBe(0.8);
  });
});

describe('intent detection', () => {
  const cases: [string, string][] = [
    ["Investigate today's failed transactions", 'investigate_failures'],
    ['why are card payments getting declined', 'investigate_failures'],
    ["Reconcile yesterday's settlements", 'reconcile_settlements'],
    ['show revenue trends for last week', 'analyze_revenue'],
    ['review open chargebacks', 'manage_disputes'],
    ['process pending refunds', 'process_refunds'],
    ['any suspicious card testing?', 'review_fraud'],
    ['how is Saffron Kitchen doing', 'merchant_health'],
    ['is kestrel gateway latency ok', 'gateway_health'],
    ['compare UPI vs card success rate', 'compare'],
    ['back to the overview', 'overview'],
  ];
  it.each(cases)('“%s” → %s', (q, expected) => {
    expect(detectIntent(q, undefined, NOW).intent).toBe(expected);
  });

  it('survives typos', () => {
    expect(detectIntent('reconcle the setlements', undefined, NOW).intent).toBe('reconcile_settlements');
  });

  it('is confident on clear requests and asks for clarification on vague ones', () => {
    expect(detectIntent("Investigate today's failed transactions", undefined, NOW).confidence).toBeGreaterThan(0.7);
    const vague = detectIntent('hmm what now', undefined, NOW);
    expect(vague.needsClarification).toBe(true);
  });

  it('asks for clarification on out-of-scope typo queries instead of morphing (regression)', () => {
    const r = detectIntent('schedule the tpending taks', undefined, NOW);
    expect(r.needsClarification).toBe(true);
    expect(r.intent).not.toBe('analyze_revenue');
    expect(detectIntent('book a meeting tomorrow', undefined, NOW).needsClarification).toBe(true);
  });

  it('treats a lone weak keyword or weak typo-match as uncertain, but trusts strong typos', () => {
    expect(detectIntent('something is broken', undefined, NOW).needsClarification).toBe(true);
    const weak = detectIntent('mismach', undefined, NOW);
    expect(weak.needsClarification).toBe(true);
    expect(weak.clarifyReason).toMatch(/typo/);
    expect(detectIntent('refnd the custmer', undefined, NOW)).toMatchObject({ intent: 'process_refunds', needsClarification: false });
  });

  it('learns vocabulary from corrections', () => {
    const q = 'show me the leaky bucket';
    expect(detectIntent(q, undefined, NOW).intent).not.toBe('investigate_failures');
    const learned = learnCorrection(learnCorrection(emptyLearned(), q, 'investigate_failures'), q, 'investigate_failures');
    expect(detectIntent('leaky bucket please', learned, NOW).intent).toBe('investigate_failures');
  });
});

describe('reading what was meant', () => {
  const read = (q: string) => detectIntent(q, undefined, NOW);
  it('repairs slips of the keyboard towards known words only, and reports each one', () => {
    expect(repairQuery('upii success rate').text).toBe('upi success rate');
    expect(repairQuery('compare upivs card').text).toBe('compare upi vs card');
    expect(repairQuery('how is lumenbooks doing').text).toBe('how is lumen books doing');
    expect(repairQuery('show failedtransactions').text).toBe('show failed transactions');
    expect(repairQuery('process refnds').text).toBe('process refunds');
    expect(repairQuery('crad vs walllet').text).toBe('card vs wallet');
    expect(repairQuery('upi v/s card').text).toBe('upi vs card');
    expect(repairQuery('comparision of upi and card').fixes).toEqual([{ from: 'comparision', to: 'comparison' }]);
    // Ordinary words are never "corrected" into filters.
    expect(repairQuery('list the rest of the filed disputes').fixes).toEqual([]);
    expect(repairQuery('state of the gateways').fixes).toEqual([]);
  });
  it('a missing space or a typo gives the same answer as the clean request', () => {
    for (const [typo, clean] of [['compare upivs card', 'compare upi vs card'], ['how is upii doing', 'how is upi doing'], ['how is lumenbooks doing', 'how is lumen books doing']]) {
      const a = read(typo), b = read(clean);
      expect(a.intent).toBe(b.intent);
      expect(a.entities.scope).toEqual(b.entities.scope);
      expect(a.entities.compare).toEqual(b.entities.compare);
      expect(a.repairs?.length).toBeGreaterThan(0);
    }
  });
  it('one value against all of its kind', () => {
    const c = read('compare all the merchants with lumen books');
    expect(c.intent).toBe('compare');
    expect(c.entities.compare).toMatchObject({ dim: 'merchant', focus: 'Lumen Books' });
    expect(c.entities.compare!.values).toHaveLength(10);
    expect(read('rank gateways').entities.compare).toMatchObject({ dim: 'gateway', values: ['Kestrel', 'Nimbus', 'Aurora'] });
  });
  it('"how is X doing?" depends on what X is', () => {
    const cases: [string, string, string | undefined][] = [
      ['how is saffron kitchen doing', 'merchant_health', undefined],
      ['how is kestrel doing', 'gateway_health', undefined],
      ['kestrel', 'gateway_health', undefined],
      ['how is upi doing', 'compare', 'UPI'],
      ['upi', 'compare', 'UPI'],
      ['upi success rate', 'compare', 'UPI'],
      ['how is meridian bank doing', 'compare', 'Meridian Bank'],
      ['how is the north region doing', 'compare', 'North'],
      ['how are the gateways doing', 'gateway_health', undefined],
      ['how are payments doing', 'overview', undefined],
    ];
    for (const [q, intent, focus] of cases) {
      const r = read(q);
      expect([q, r.intent, r.needsClarification]).toEqual([q, intent, false]);
      expect([q, r.entities.compare?.focus]).toEqual([q, focus]);
    }
    expect(read('how are my merchants doing').entities.compare).toMatchObject({ dim: 'merchant' });
    // Only filters, no task: those payments on the overview. Still filters inside a task of their own.
    expect(read('card payments today')).toMatchObject({ intent: 'overview', needsClarification: false });
    expect(read('show me the leaky bucket').needsClarification).toBe(true);
    expect(read('refunds for upi').intent).toBe('process_refunds');
    expect(read('failed upi payments today').intent).toBe('investigate_failures');
  });
});

describe('entity extraction', () => {
  it('parses time windows', () => {
    expect(parseTime('today', NOW)).toMatchObject({ from: startOfDay(NOW), label: 'Today' });
    expect(parseTime('yesterday', NOW)?.label).toBe('Yesterday');
    expect(parseTime('in the last 3 days', NOW)).toMatchObject({ from: NOW - 3 * 86_400_000, label: 'Last 3 days' });
    expect(parseTime('past 2 hours', NOW)?.label).toBe('Last 2h');
    expect(parseTime('no time here', NOW)).toBeUndefined();
    // Every phrasing of the window is honoured, never silently replaced by the task's default week.
    for (const [q, label] of [['revenue trends for last day', 'Last 24h'], ['revenue trends for lastday', 'Last 24h'], ['revenue lastweek', 'Last 7 days'],
      ['revenue last month', 'Last 30 days'], ['revenue last year', 'Last 12 months'], ['previous quarter', 'Last 3 months'], ['revenue 7d', 'Last 7 days'],
      ['past 24h', 'Last 24h'], ['this year', 'This year'], ['last couple of days', 'Last 2 days']] as const) expect(parseTime(q, NOW)?.label).toBe(label);
    expect(parseTime('revenue over 5k', NOW)).toBeUndefined();
    const early = new Date('2026-12-03T01:00:00').getTime();
    // "Today" typed is the calendar day, also just after midnight (B2).
    expect(parseTime('today', early)).toMatchObject({ from: startOfDay(early), label: 'Today' });
    expect(parseTime('since midnight', early)).toMatchObject({ from: startOfDay(early), label: 'Today' });
  });

  it('extracts filters, amounts, urgency and comparisons', () => {
    const e = extractEntities('URGENT: failed UPI and card payments over 5k on Kestrel in the north!', NOW);
    expect(e.scope.methods).toEqual(['UPI', 'Card']);
    expect(e.scope.statuses).toEqual(['failed']);
    expect(e.scope.minAmount).toBe(5000);
    expect(e.scope.gateways).toEqual(['Kestrel']);
    expect(e.scope.regions).toEqual(['North']);
    expect(e.urgency).toBe(2);
    expect(e.compare).toEqual({ dim: 'method', values: ['UPI', 'Card'] });
  });

  it('explains filters it cannot apply instead of silently dropping them', () => {
    const e = extractEntities('failed cash payments today', NOW);
    expect(e.scope.methods).toBeUndefined();
    expect(e.ignored?.[0]).toMatchObject({ term: 'cash', note: expect.stringMatching(/isn't a tracked digital method — showing all methods/) });
    expect(extractEntities('upi and cheque refunds', NOW).ignored?.[0].note).toMatch(/showing UPI only/);
    expect(extractEntities('cash on delivery orders', NOW).ignored).toHaveLength(1);
    expect(extractEntities('show error codes', NOW).ignored).toBeUndefined(); // "codes" is not "cod"
  });

  it('fingerprints filters so live morph reacts to time / filter changes, not to timestamps', () => {
    const sig = (q: string, now = NOW) => entitySignature(extractEntities(q, now));
    expect(sig('revenue last week')).not.toBe(sig('revenue last month'));
    expect(sig('failed card payments')).not.toBe(sig('failed upi payments'));
    expect(sig('revenue last week')).toBe(sig('revenue last week', NOW + 60_000));
  });

  it('does not treat "failover" as a failed status', () => {
    expect(extractEntities('set up failover', NOW).scope.statuses).toBeUndefined();
  });
});

describe('custom workspace (free-form requests)', () => {
  it('builds a bento of the widgets a multi-topic request names, scoped to its entities', () => {
    const r = detectIntent('show latency, error codes and refunds for Meridian Bank', undefined, NOW);
    expect(r).toMatchObject({ intent: 'custom_view', needsClarification: false });
    expect(r.entities.scope.banks).toEqual(['Meridian Bank']);
    expect(r.entities.mentions.filter((m) => m.key === 'focus').map((m) => m.label)).toEqual(['Latency', 'Error codes', 'Refunds']);
    const p = plan('show latency, error codes and refunds for Meridian Bank');
    const ids = p.stages[0].widgets.map((w) => w.id);
    expect(p.mode).toBe('custom');
    expect(ids.length).toBeGreaterThanOrEqual(4);
    expect(ids.length).toBeLessThanOrEqual(8);
    expect(ids).toEqual(expect.arrayContaining(['kpi_latency', 'error_codes', 'refunds_queue']));
    expect(p.stages[0].widgets.every((w) => w.reasons.length > 0)).toBe(true);
    expect(p.decisions.join(' ')).toMatch(/custom workspace.*Latency, Error codes, Refunds/);
  });

  it('handles a second free-form mix (merchants + disputes in a region)', () => {
    const r = detectIntent('top merchants and open disputes in South', undefined, NOW);
    expect(r.intent).toBe('custom_view');
    expect(r.entities.scope.regions).toEqual(['South']);
    const ids = plan('top merchants and open disputes in South').stages[0].widgets.map((w) => w.id);
    expect(ids).toEqual(expect.arrayContaining(['top_merchants', 'disputes_table', 'kpi_disputes']));
  });

  it('leaves single-topic and workflow requests alone, and still asks on out-of-scope ones', () => {
    for (const [q, intent] of [
      ["Investigate today's failed transactions", 'investigate_failures'], ['show revenue by region and method', 'analyze_revenue'],
      ['gateway latency and error codes', 'gateway_health'], ['compare UPI vs card success rate', 'compare'],
      ['failed payments and error codes', 'investigate_failures'],
    ] as const) expect(detectIntent(q, undefined, NOW).intent).toBe(intent);
    const vague = detectIntent('schedule the tpending taks', undefined, NOW);
    expect(vague.needsClarification).toBe(true);
    expect(vague.intent).not.toBe('custom_view');
  });
});

describe('layout planner', () => {
  it('shows the 20-widget dashboard by default', () => {
    const p = plan('overview');
    expect(p.mode).toBe('dashboard');
    expect(p.stages[0].widgets).toHaveLength(20);
  });

  it('restructures around the investigate-failures workflow (the challenge example)', () => {
    const p = plan("Investigate today's failed transactions");
    expect(p.mode).toBe('workflow');
    expect(p.stages.map((s) => s.label)).toEqual(['Failed Transactions', 'Root Cause', 'Related Events', 'Resolution']);
    expect(p.scope.timeLabel).toBe('Today');
    expect(p.supporting.length).toBeLessThanOrEqual(5);
    expect(p.tray.length).toBeGreaterThan(0);
  });

  it('adapts to device: mobile gets one column, one stage at a time, bottom nav, no side widgets', () => {
    const p = plan("Investigate today's failed transactions", { device: 'mobile', width: 390 });
    expect(p.columns).toBe(1);
    expect(p.oneStageAtATime).toBe(true);
    expect(p.navigation).toBe('stepper-bottom');
    expect(p.supporting).toHaveLength(0);
    expect(p.stages[0].widgets.every((w) => w.variant === 'compact' || w.kind === 'kpi')).toBe(true);
  });

  it('adapts to urgency: action step first, fewer widgets, spacious density', () => {
    const calm = plan('investigate failed payments');
    const urgent = plan('URGENT investigate failed payments now!!');
    expect(urgent.urgency).toBe(2);
    expect(urgent.stages[0].actionable).toBe(true);
    expect(urgent.density).toBe('spacious');
    const count = (p: typeof calm) => p.stages.flatMap((s) => s.widgets).length + p.supporting.length;
    expect(count(urgent)).toBeLessThan(count(calm));
  });

  it('adapts to accessibility: screen-reader turns charts into text, large text reduces columns', () => {
    const p = plan('show revenue trends', { a11y: { largeText: true, highContrast: false, reducedMotion: false, screenReader: true } });
    const charts = p.stages.flatMap((s) => s.widgets).filter((w) => w.kind === 'chart');
    expect(charts.length).toBeGreaterThan(0);
    expect(charts.every((w) => w.variant === 'text')).toBe(true);
    expect(p.columns).toBe(2);
  });

  it('respects pins, hides and “too cluttered” feedback', () => {
    let l = emptyLearned();
    l = togglePin(l, 'investigate_failures', 'kpi_revenue');
    l = setHidden(l, 'investigate_failures', 'error_codes', true);
    l = rateLayout(l, 'investigate_failures', -1, 'cluttered', 5);
    const p = plan('investigate failed payments', {}, l);
    expect(p.pinned[0].id).toBe('kpi_revenue'); // brought-back widgets go to the main canvas, not the rail
    expect(p.supporting.some((w) => w.id === 'kpi_revenue')).toBe(false);
    expect(p.stages.flatMap((s) => s.widgets).some((w) => w.id === 'error_codes')).toBe(false);
    expect(p.tray.some((w) => w.id === 'error_codes')).toBe(true);
    expect(p.supporting.length).toBeLessThanOrEqual(3);
  });

  it('shows one step at a time on desktop by default, all steps on request', () => {
    expect(plan("Investigate today's failed transactions").oneStageAtATime).toBe(true);
    expect(plan("Investigate today's failed transactions", { stepView: 'all' }).oneStageAtATime).toBe(false);
    expect(plan('overview').oneStageAtATime).toBe(false);
  });

  it('pairs compact charts side by side instead of stacking full-width rows', () => {
    const drivers = plan('compare UPI vs card vs wallet success rate').stages.find((s) => s.id === 'drivers')!;
    expect(drivers.widgets.map((w) => [w.id, !!w.half])).toEqual([['region_breakdown', true], ['error_codes', true]]);
    const breakdown = plan('show revenue trends for last week').stages.find((s) => s.id === 'breakdown')!;
    expect(breakdown.widgets.filter((w) => w.half).map((w) => w.id)).toEqual(['revenue_breakdown', 'region_breakdown']);
    expect(plan('compare UPI vs card', { device: 'mobile', width: 390 }).stages.flatMap((s) => s.widgets).some((w) => w.half)).toBe(false);
  });

  it('leaves out widgets that would only repeat the view', () => {
    const where = (p: ReturnType<typeof plan>, id: string) => [...p.stages.flatMap((s) => s.widgets), ...p.supporting].some((w) => w.id === id);
    // Comparing methods: the comparison already shows every method, so no method mix in Drivers.
    const methods = plan('compare UPI vs card vs wallet success rate');
    expect(where(methods, 'method_mix')).toBe(false);
    expect(methods.tray.find((w) => w.id === 'method_mix')?.hiddenWhy).toMatch(/already shows every method/);
    // One merchant ranked against all: its table is the ranking, so no Top merchants beside it.
    expect(where(plan('compare lumen books with all merchants'), 'top_merchants')).toBe(false);
    // Card testing is about cards only: a "mix" of one method says nothing.
    const fraud = plan('any suspicious card testing today?');
    if (fraud.scope.methods?.length === 1) expect(where(fraud, 'method_mix')).toBe(false);
    // Revenue by method is the method mix; the failed-payments filters count every error code.
    expect(where(plan('show revenue trends for last week'), 'method_mix')).toBe(false);
    expect(plan('how is saffron kitchen doing?').supporting.some((w) => w.id === 'error_codes')).toBe(false);
  });

  it('labels hidden widgets: hidden by you vs auto-hidden for the task', () => {
    const l = setHidden(emptyLearned(), 'investigate_failures', 'error_codes', true);
    const p = plan('investigate failed payments', {}, l);
    expect(p.tray.find((w) => w.id === 'error_codes')?.hiddenBy).toBe('user');
    const autos = p.tray.filter((w) => w.id !== 'error_codes');
    expect(autos.length).toBeGreaterThan(10);
    expect(autos.every((w) => w.hiddenBy === 'auto' && !!w.hiddenWhy)).toBe(true);
  });

  it('never stretches a single-number KPI across a row', () => {
    const w = (id: string, kind: PlannedWidget['kind'], span: number) => ({ id, title: id, kind, span, variant: 'full', score: 1, reasons: [], pinned: false, primary: false }) as PlannedWidget;
    const lone = fillRows([w('k', 'kpi', 1), w('t', 'table', 3)], 3);
    expect(lone.map((x) => x.span)).toEqual([1, 2]);
    const three = fillRows([w('a', 'kpi', 1), w('b', 'kpi', 1), w('c', 'kpi', 1)], 4);
    expect(three.every((x) => x.span === 1 && x.share === 1 / 3)).toBe(true);
    for (const q of ['review open chargebacks', 'process pending refunds', 'any suspicious card testing', 'show revenue trends']) {
      const first = plan(q).stages[0].widgets[0];
      expect(first.kind === 'kpi' && first.span > 1 && !/summary/.test(first.id)).toBe(false);
    }
    expect(plan('review open chargebacks').stages[0].widgets[0].id).toBe('dispute_summary');
  });

  it('places brought-back widgets in the main canvas, even ones a summary strip covers', () => {
    const l = togglePin(togglePin(emptyLearned(), 'review_fraud', 'kpi_risk'), 'review_fraud', 'top_merchants');
    const p = plan('any suspicious card testing', {}, l);
    expect(p.pinned.map((w) => w.id).sort()).toEqual(['kpi_risk', 'top_merchants']);
    expect(p.tray.some((w) => w.id === 'kpi_risk' || w.id === 'top_merchants')).toBe(false);
    expect(p.supporting.some((w) => w.pinned)).toBe(false);
    // packed like everything else: the lone KPI shares its row with the other card instead of stretching
    expect(p.pinned.map((w) => [w.id, w.span])).toEqual([['kpi_risk', 1], ['top_merchants', 2]]);
  });

  it('balances sparse steps: merchant profile pairs with latest activity; the rail gets the same ranked list in both views', () => {
    const profile = plan('How is Saffron Kitchen doing?').stages[0].widgets;
    expect(profile.map((x) => [x.id, !!x.half])).toEqual([['merchant_profile', true], ['merchant_activity', true]]);
    // Steps now fill the screen in step view too, so the rail is not cut to three up front (the canvas trims it to what fits).
    const ids = (v: 'step' | 'all') => plan("Investigate today's failed transactions", { stepView: v }).supporting.map((w) => w.id);
    expect(ids('step')).toEqual(ids('all'));
    expect(ids('step').length).toBeGreaterThan(3);
  });

  it('every placed widget carries an explanation', () => {
    const p = plan('compare UPI vs card');
    for (const w of [...p.stages.flatMap((s) => s.widgets), ...p.supporting]) expect(w.reasons.length).toBeGreaterThan(0);
  });
});

describe('passive interactions never change priority', () => {
  it('clicking widgets leaves scores and order untouched (dashboard and workflow)', () => {
    for (const q of ['overview', "Investigate today's failed transactions"]) {
      const before = plan(q);
      let l = emptyLearned();
      for (let i = 0; i < 25; i++) for (const w of ['recent_tx', 'disputes_table', 'error_codes', 'alerts_feed']) l = recordInteraction(l, w, before.intent, NOW);
      const after = plan(q, {}, l);
      const flat = (p: typeof before) => [...p.stages.flatMap((s) => s.widgets), ...p.supporting].map((w) => `${w.id}:${w.score}:${w.span}`);
      expect(flat(after)).toEqual(flat(before));
      expect(after.tray.map((w) => w.id)).toEqual(before.tray.map((w) => w.id));
    }
  });

  it('explicit 👍 does change priority', () => {
    const before = plan('overview');
    const after = plan('overview', {}, rateWidget(emptyLearned(), 'overview', 'disputes_table', 2));
    const score = (p: typeof before) => p.stages[0].widgets.find((w) => w.id === 'disputes_table')!.score;
    expect(score(after)).toBeGreaterThan(score(before));
  });
});

describe('implicit intent from interaction history', () => {
  it('infers investigation from clicks on failure widgets', () => {
    let l = emptyLearned();
    for (const w of ['kpi_failed', 'error_codes', 'failure_trend']) l = recordInteraction(l, w, 'overview', NOW);
    expect(implicitIntent(l, NOW - 60_000, 'overview')?.intent).toBe('investigate_failures');
  });
});

describe('root cause analysis on the demo data', () => {
  it('finds the injected Kestrel · Meridian · Card incident and the deploy before it', () => {
    const db = generateDatabase(NOW);
    const today = applyScope(db.transactions, { from: startOfDay(NOW), to: NOW });
    const baseline = applyScope(db.transactions, { from: startOfDay(NOW) - 7 * 86_400_000, to: startOfDay(NOW) });
    const [top] = findRootCauses(today, baseline);
    expect(top.dims.gateway).toBe('Kestrel');
    expect(Object.values(top.dims)).toEqual(expect.arrayContaining(['Kestrel']));
    expect(top.lift).toBeGreaterThan(5);
    const onset = detectOnset(today, startOfDay(NOW), NOW);
    expect(onset).toBeDefined();
    const [first] = correlateEvents(db.events, onset, top, NOW);
    expect(first.event.title).toMatch(/Kestrel gateway v4.12/);
  });
});

describe('clock times', () => {
  it('are 24-hour whatever the locale, and never "24:05" after midnight', () => {
    expect(timeOf(new Date(2026, 11, 4, 0, 5).getTime())).toBe('00:05');
    expect(timeOf(new Date(2026, 11, 4, 15, 30).getTime())).toBe('15:30');
  });
});

describe('root cause at scale', () => {
  it('reuses the indexed history across live ticks and gives the same answer', () => {
    const db = generateDatabase(NOW);
    const from = startOfDay(NOW);
    const window = db.transactions.filter((t) => t.ts >= from);
    const history = db.transactions.filter((t) => t.ts >= from - 7 * 86_400_000 && t.ts < from);
    expect(findRootCauses(window, history, 4, 'h')).toEqual(findRootCauses(window, history));
    // A tick: new failing payments arrive in the window; the history (and its key) is unchanged.
    const fresh = window.slice(0, 6).map((t, i) => ({ ...t, id: `TXT${i}`, ts: NOW + 1000, status: 'failed' as const }));
    expect(findRootCauses([...fresh, ...window], history, 4, 'h')).toEqual(findRootCauses([...fresh, ...window], history));
  });
});

describe('every rate is defensible', () => {
  const pay = (i: number, status: Transaction['status'], ts = NOW - i * 60_000): Transaction => ({
    id: `T${i}`, ts, amount: 500, method: 'Card', gateway: 'Kestrel', bank: 'Meridian Bank', status, errorCode: status === 'failed' ? 'ISSUER_TIMEOUT' : undefined,
    latencyMs: 400, merchant: 'Saffron Kitchen', region: 'North', riskScore: 5, customerId: `C${i}`,
  });
  // 8 went through, 4 failed, 8 still pending, and no history at all for this segment.
  const window = [...Array.from({ length: 8 }, (_, i) => pay(i, 'success')), ...Array.from({ length: 4 }, (_, i) => pay(10 + i, 'failed')),
    ...Array.from({ length: 8 }, (_, i) => pay(20 + i, 'pending'))];

  it('the dashboard and the investigation count the same failures over the same payments', () => {
    const s = summarize(window);
    expect(s).toMatchObject({ failed: 4, settled: 12 });
    const [top] = findRootCauses(window, []);
    // Pending payments have no outcome yet: 4 of 12, not 4 of 20.
    expect(top).toMatchObject({ failed: 4, total: 12 });
    expect(top.failRate).toBeCloseTo(s.failed / s.settled);
    expect(describeCluster(top)).toContain('4 of 12 settled payments failed (33%)');
  });

  it('without history there is no baseline and no lift — and it says so, instead of a made-up 3 %', () => {
    const [top] = findRootCauses(window, []);
    expect(top.baselineRate).toBeNull();
    expect(top.lift).toBeNull();
    expect(describeCluster(top)).toMatch(/no history to compare with \(0 settled payments in the previous 7 days, 20 needed\)/);
    expect(describeCluster(top)).not.toMatch(/×|3\.0%/);
  });

  it('with history, the baseline names what it was measured on', () => {
    const history = Array.from({ length: 100 }, (_, i) => pay(100 + i, i < 3 ? 'failed' : 'success', NOW - 2 * 86_400_000 - i * 60_000));
    const [top] = findRootCauses(window, history);
    expect(top.history).toEqual({ failed: 3, settled: 100 });
    expect(top.baselineRate).toBeCloseTo(0.03);
    expect(top.lift).toBeCloseTo((4 / 12) / 0.03);
    expect(describeCluster(top)).toContain('vs 3.0% over the previous 7 days (3 of 100), 11.1× its usual rate');
    expect(MIN_HISTORY).toBe(20);
  });
});

describe('a change is a likely cause only when it is linked to the failures', () => {
  const onset = NOW - 3 * 3_600_000;
  const cluster = { dims: { gateway: 'Kestrel', bank: 'Meridian Bank', method: 'Card' } } as Parameters<typeof correlateEvents>[2];
  const change = (source: string, title: string, detail: string, minutes = -5): OpsEvent => ({ id: title, ts: onset + minutes * 60_000, kind: 'deploy', source, title, detail, severity: 'info' });

  it('a Kestrel deploy just before the onset is the likely cause', () => {
    const [e] = correlateEvents([change('Kestrel', 'Kestrel gateway v4.12 rolled out', 'TLS changes', -9)], onset, cluster, NOW);
    expect(e.role).toBe('likely cause');
  });

  it('an unrelated deploy five minutes before is context, with no link — never the suspect', () => {
    const [e] = correlateEvents([change('Storefront', 'Catalogue search v2.3 deployed', 'Search ranking and autocomplete for the storefront.')], onset, cluster, NOW);
    expect(e.role).toBe('context');
    expect(e.why).toMatch(/no link to the failing segment/);
  });

  it('with no change at all there is no likely cause', () => {
    expect(correlateEvents([], onset, cluster, NOW).some((e) => e.role === 'likely cause')).toBe(false);
  });
});

describe('the incident story holds at any hour', () => {
  // The demo data is anchored to the clock, so the same request is checked at every 20 minutes of a day: the onset
  // lands within half an hour of the injected spike, and the Kestrel rollout is the likely cause.
  it('onset near the spike and the Kestrel rollout as the likely cause, all day', () => {
    const bad: string[] = [];
    // From 00:20: at midnight itself a typed "today" has no payments yet (asserted below).
    for (let m = 20; m < 24 * 60; m += 20) {
      const now = new Date('2026-12-04T00:00:00').getTime() + m * 60_000;
      const db = generateDatabase(now);
      const r = detectIntent("Investigate today's failed transactions", undefined, now);
      const scope = planLayout({ intent: r.intent!, entities: r.entities, ctx: DEFAULT_CONTEXT, learned: emptyLearned(), now }).scope;
      const { onset, events } = rootCauseOf(db, scope);
      const cause = events.find((e) => e.role === 'likely cause')?.event.title ?? '';
      const off = onset === undefined ? Infinity : Math.abs(onset - (now - 3 * 3_600_000)) / 60_000;
      if (off > 30 || !/Kestrel gateway v4.12/.test(cause)) bad.push(`${Math.floor(m / 60)}:${m % 60} off ${off} cause ${cause}`);
    }
    expect(bad).toEqual([]);
  });

  it('just after midnight, "today" lists only since midnight, while the onset is still found last night (B2)', () => {
    const now = new Date('2026-12-04T00:05:00').getTime();
    const sod = startOfDay(now);
    const db = generateDatabase(now);
    const plan = (q: string) => { const r = detectIntent(q, undefined, now); return planLayout({ intent: r.intent!, entities: r.entities, ctx: DEFAULT_CONTEXT, learned: emptyLearned(), now }).scope; };
    const today = plan('Show failed payments today');
    expect(today).toMatchObject({ from: sod, to: now, timeLabel: 'Today' });
    const failed = db.transactions.filter((t) => t.status === 'failed');
    const shown = applyScope(db.transactions, today).map((t) => t.id).sort();
    // Independently: every failed payment from midnight to now, and none from just before midnight.
    expect(shown).toEqual(failed.filter((t) => t.ts >= sod && t.ts <= now).map((t) => t.id).sort());
    expect(failed.some((t) => t.ts >= sod - 3_600_000 && t.ts < sod)).toBe(true);
    // "Since 2 hours ago" reaches back into yesterday, as typed.
    expect(plan('Show failed payments since 2 hours ago')).toMatchObject({ from: now - 2 * 3_600_000 });
    // With no period typed, the task's own default still reads the last 24 hours before 6 AM.
    expect(plan('Investigate failed transactions')).toMatchObject({ from: now - 86_400_000, timeLabel: 'Last 24h', timeDefault: true });
    // The incident began at 21:05: its onset is still found from a since-midnight window (from 00:20 the Kestrel
    // rollout is named too, above), and the page says how short "today" is so far, with the wider window to ask for.
    const inv = plan("Investigate today's failed transactions");
    expect(Math.abs(rootCauseOf(db, inv).onset! - (now - 3 * 3_600_000))).toBeLessThanOrEqual(30 * 60_000);
    expect(earlyDayNote(inv, now)).toBe('Today began 5 min ago — showing since midnight only. Ask for “last 24 hours” to include last night');
    expect(earlyDayNote(plan('Investigate failed transactions'), now)).toBeUndefined();
    // Before 6 AM the onset (and so which change came before it) is the same as the last 24 hours would time it.
    for (let m = 10; m < 6 * 60; m += 10) {
      const t = new Date('2026-12-04T00:00:00').getTime() + m * 60_000;
      const d = generateDatabase(t);
      const r = detectIntent("Investigate today's failed transactions", undefined, t);
      const typed = planLayout({ intent: r.intent!, entities: r.entities, ctx: DEFAULT_CONTEXT, learned: emptyLearned(), now: t }).scope;
      expect(typed.from, `${m}`).toBe(startOfDay(t));
      expect(rootCauseOf(d, typed).onset, `${m}`).toBe(rootCauseOf(d, { ...typed, from: t - 86_400_000, timeLabel: 'Last 24h' }).onset);
    }
    // At midnight itself "today" holds nothing yet.
    const midnight = new Date('2026-12-04T00:00:00').getTime();
    const r = detectIntent('Show failed payments today', undefined, midnight);
    const s0 = planLayout({ intent: r.intent!, entities: r.entities, ctx: DEFAULT_CONTEXT, learned: emptyLearned(), now: midnight }).scope;
    expect(applyScope(generateDatabase(midnight).transactions, s0).filter((t) => t.ts < midnight)).toEqual([]);
  });
});

describe('live data', () => {
  it('windows that end "now" slide forward; fixed windows do not', () => {
    expect(parseTime('today', NOW)?.live).toBe(true);
    expect(parseTime('yesterday', NOW)?.live).toBeUndefined();
    const e = extractEntities('investigate failed payments today', NOW);
    const later = NOW + 5 * 60_000;
    const p = planLayout({ intent: 'investigate_failures', entities: e, ctx: DEFAULT_CONTEXT, learned: emptyLearned(), now: later });
    expect(p.scope.to).toBe(later);
    // "last N" windows roll forward and keep their length; "today" keeps its start of day.
    const rolling = extractEntities('revenue last 3 days', NOW);
    const r = planLayout({ intent: 'analyze_revenue', entities: rolling, ctx: DEFAULT_CONTEXT, learned: emptyLearned(), now: later });
    expect(r.scope.to! - r.scope.from!).toBe(3 * 86_400_000);
    expect(p.scope.from).toBe(startOfDay(NOW));
  });

  it('new payments react to operator actions: Kestrel card failures stop after rollback', () => {
    const kestrelCardFailures = (n: number) => {
      const before = store.get().transactions.length;
      for (let i = 0; i < n; i++) store.tick();
      const fresh = store.get().transactions.slice(0, store.get().transactions.length - before);
      return fresh.filter((t) => t.gateway === 'Kestrel' && t.method === 'Card' && t.status === 'failed').length;
    };
    store.reset();
    expect(kestrelCardFailures(400)).toBeGreaterThan(0);
    api.rollback('Kestrel');
    const after = store.get().transactions.length;
    for (let i = 0; i < 400; i++) store.tick();
    const fresh = store.get().transactions.slice(0, store.get().transactions.length - after);
    expect(fresh.some((t) => t.errorCode === 'ISSUER_TIMEOUT' || t.errorCode === 'TLS_HANDSHAKE_FAILED')).toBe(false);
    store.reset();
  });
});
