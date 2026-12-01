import { describe, expect, it } from 'vitest';
import { detectIntent } from './detect';
import { extractEntities, parseTime } from './entities';
import { planLayout } from './planner';
import { DEFAULT_CONTEXT, type UIContext } from './context';
import { emptyLearned, implicitIntent, learnCorrection, rateLayout, rateWidget, recordInteraction, setHidden, togglePin } from './adaptation';
import { matchRoot } from './text';
import { generateDatabase, startOfDay } from '../data/generate';
import { applyScope } from '../data/query';
import { correlateEvents, detectOnset, findRootCauses } from './analysis';
import { api, store } from '../data/store';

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

describe('entity extraction', () => {
  it('parses time windows', () => {
    expect(parseTime('today', NOW)).toMatchObject({ from: startOfDay(NOW), label: 'Today' });
    expect(parseTime('yesterday', NOW)?.label).toBe('Yesterday');
    expect(parseTime('in the last 3 days', NOW)).toMatchObject({ from: NOW - 3 * 86_400_000, label: 'Last 3 days' });
    expect(parseTime('past 2 hours', NOW)?.label).toBe('Last 2h');
    expect(parseTime('no time here', NOW)).toBeUndefined();
    const early = new Date('2026-12-03T01:00:00').getTime();
    expect(parseTime('today', early)).toMatchObject({ from: early - 86_400_000, label: 'Last 24h' });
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

  it('does not treat "failover" as a failed status', () => {
    expect(extractEntities('set up failover', NOW).scope.statuses).toBeUndefined();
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
    expect(p.supporting[0].id).toBe('kpi_revenue');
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
    const drivers = plan('compare UPI vs card success rate').stages.find((s) => s.id === 'drivers')!;
    expect(drivers.widgets.map((w) => [w.id, !!w.half])).toEqual([['method_mix', false], ['region_breakdown', true], ['error_codes', true]]);
    const breakdown = plan('show revenue trends for last week').stages.find((s) => s.id === 'breakdown')!;
    expect(breakdown.widgets.filter((w) => w.half).map((w) => w.id)).toEqual(['method_mix', 'region_breakdown']);
    expect(plan('compare UPI vs card', { device: 'mobile', width: 390 }).stages.flatMap((s) => s.widgets).some((w) => w.half)).toBe(false);
  });

  it('labels hidden widgets: hidden by you vs auto-hidden for the task', () => {
    const l = setHidden(emptyLearned(), 'investigate_failures', 'error_codes', true);
    const p = plan('investigate failed payments', {}, l);
    expect(p.tray.find((w) => w.id === 'error_codes')?.hiddenBy).toBe('user');
    const autos = p.tray.filter((w) => w.id !== 'error_codes');
    expect(autos.length).toBeGreaterThan(10);
    expect(autos.every((w) => w.hiddenBy === 'auto' && !!w.hiddenWhy)).toBe(true);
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
