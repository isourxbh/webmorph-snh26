import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { detectIntent } from './engine/detect';
import { droppedMentions, extractEntities, parseTime } from './engine/entities';
import { planLayout, resolveScope } from './engine/planner';
import { DEFAULT_CONTEXT, LARGE_TEXT_SCALE } from './engine/context';
import { emptyLearned } from './engine/adaptation';
import { generateDatabase, startOfDay } from './data/generate';
import { applyScope, plural } from './data/query';
import { compareSegments, scopedSettlements, settlementMismatches, suspiciousCustomers } from './data/scoped';
import { api, store } from './data/store';
import { WIDGETS, type WidgetProps } from './widgets/registry';
import { TIME_KEYS, csvText } from './widgets/shared';
import { ScaleContext } from './widgets/space';
import { ClarifyCard, layoutSummary } from './components/Panels';
import type { IntentId } from './engine/intents';

/** Requests as people actually type them — spelling variants, paraphrases, comparisons that can't run. */
const NOW = new Date('2026-12-03T15:30:00').getTime();
const AFTER_MIDNIGHT = new Date('2026-12-03T00:20:00').getTime();
const noop = () => undefined;
const render = (id: string, q: string, db = store.get()) => {
  const now = db.now;
  const r = detectIntent(q, undefined, now);
  const plan = planLayout({ intent: r.intent ?? 'overview', entities: r.entities, ctx: DEFAULT_CONTEXT, learned: emptyLearned(), now });
  const props: WidgetProps = { db, scope: plan.scope, variant: 'full', intent: (r.intent ?? 'overview') as IntentId, entities: r.entities, refine: noop, completeStage: noop, goIntent: noop, widen: noop, openRecord: noop };
  const Widget = WIDGETS[id];
  return renderToStaticMarkup(<Widget {...props} />);
};

describe('day words as typed', () => {
  it.each([
    ["Investigate yesterdays' failed transactions", 'Yesterday'], ["investigate yesterday' failed transactions", 'Yesterday'], ['reconcile yday settlements', 'Yesterday'],
    ['yesteday failures', 'Yesterday'], ["reconcile todays' settlements", 'Today'], ['revenue this weeks', 'This week'],
  ])('“%s” → %s', (q, label) => {
    expect(parseTime(q, NOW)?.label).toBe(label);
  });

  it('marks the calendar day for today / yesterday, also just after midnight', () => {
    const sod = startOfDay(AFTER_MIDNIGHT);
    expect(parseTime("reconcile todays' settlements", AFTER_MIDNIGHT)).toMatchObject({ day: sod, from: sod, label: 'Today' });
    expect(parseTime("reconcile yesterdays' settlements", AFTER_MIDNIGHT)).toMatchObject({ day: sod - 86_400_000, label: 'Yesterday' });
    expect(parseTime('reconcile the books', NOW)).toBeUndefined();
    expect(parseTime('total revenue', NOW)).toBeUndefined();
  });

  it('live morph never applies a half-typed edit that drops a filter the page shows', () => {
    const shown = extractEntities("investigate yesterday's failed transactions", NOW);
    expect(droppedMentions(shown, extractEntities('investigate yes failed transactions', NOW))).toEqual(['Yesterday']);
    expect(droppedMentions(shown, extractEntities("investigate yesterdays' failed transactions", NOW))).toEqual([]);
    expect(droppedMentions(shown, extractEntities('investigate last week failed transactions', NOW))).toEqual([]);
  });
});

describe('settlements follow the day you name', () => {
  const db = generateDatabase(AFTER_MIDNIGHT);
  const scopeFor = (q: string) => {
    const r = detectIntent(q, undefined, AFTER_MIDNIGHT);
    expect(r.intent).toBe('reconcile_settlements');
    return resolveScope('reconcile_settlements', r.entities, AFTER_MIDNIGHT).scope;
  };
  it('“todays’” just after midnight means today’s (pending) batches, labelled Today', () => {
    const scope = scopeFor("reconcile todays' settlements");
    const batches = scopedSettlements(db, scope);
    expect(scope.timeLabel).toBe('Today');
    expect(batches).toHaveLength(3);
    expect(batches.every((s) => s.status === 'pending' && s.date === startOfDay(AFTER_MIDNIGHT))).toBe(true);
  });
  it('“yesterdays’” means yesterday’s three batches, with the older mismatches noted outside', () => {
    const m = settlementMismatches(db, scopeFor("reconcile yesterdays' settlements"));
    expect(m.batches.map((s) => s.date)).toEqual(Array(3).fill(startOfDay(AFTER_MIDNIGHT) - 86_400_000));
    expect(m.mismatches.map((s) => s.gateway)).toEqual(['Nimbus']);
    expect(m.outside.length).toBe(2);
  });
  it('longer windows see every settled day in the data, not just the last week', () => {
    const m = settlementMismatches(db, scopeFor('reconcile settlements for the last month'));
    expect(m.settled).toHaveLength(13 * 3);
    expect(m.pending).toHaveLength(3);
  });
});

describe('comparisons as asked', () => {
  it.each([
    ['Compare card vs card success rate', 'duplicate', ['Card']],
    ['Compare cash vs cash success rate', 'unsupported', []],
    ['compare card vs cash', 'unsupported', ['Card']],
    ['compare saffron kitchen vs saffron kitchen', 'duplicate', ['Saffron Kitchen']],
    ['compare saffron kitchen vs acme', 'single', ['Saffron Kitchen']],
  ] as const)('“%s” is flagged as %s, never silently widened to all methods', (q, kind, known) => {
    const r = detectIntent(q, undefined, NOW);
    expect(r.intent).toBe('compare');
    expect(r.entities.compare).toBeUndefined();
    expect(r.entities.compareIssue).toMatchObject({ kind, known: [...known] });
  });

  it('explains the problem where the comparison would be, with pairs that work', () => {
    store.reset();
    const dup = render('comparison', 'Compare card vs card success rate');
    expect(dup).toContain('Choose a different second method');
    // every other method, with its rate and gap against Card, one click from the real comparison
    for (const m of ['UPI', 'NetBanking', 'Wallet']) expect(dup).toContain(`aria-label="Compare Card vs ${m}"`);
    expect(dup).not.toContain('aria-label="Compare Card vs Card"');
    expect(dup).toMatch(/[+−±]\d+\.\d pts/);
    expect(dup).not.toContain('leads');
    const vsCash = render('comparison', 'compare card vs cash');
    expect(vsCash).toContain('aria-label="Compare Card vs UPI"');
    const cash = render('comparison', 'Compare cash vs cash success rate');
    expect(cash).toContain('Cash isn&#x27;t a payment method we track');
    expect(cash).not.toContain('leads');
  });

  it('three names, all-method requests and regions still work', () => {
    expect(detectIntent('compare upi vs card vs wallet', undefined, NOW).entities.compare).toEqual({ dim: 'method', values: ['UPI', 'Card', 'Wallet'] });
    const all = detectIntent('compare payment methods', undefined, NOW).entities;
    expect(all.compare).toEqual({ dim: 'method', values: ['UPI', 'Card', 'NetBanking', 'Wallet'] });
    expect(all.compareIssue).toBeUndefined();
    expect(detectIntent('compare north vs south', undefined, NOW).entities.compare).toEqual({ dim: 'region', values: ['North', 'South'] });
  });

  it('compares two merchants in the order typed, on the same metric and period', () => {
    const a = detectIntent('compare lumen books vs saffron kitchen', undefined, NOW);
    const b = detectIntent('compare saffron kitchen vs lumen books', undefined, NOW);
    expect(a.entities.compare).toEqual({ dim: 'merchant', values: ['Lumen Books', 'Saffron Kitchen'] });
    expect(b.entities.compare).toEqual({ dim: 'merchant', values: ['Saffron Kitchen', 'Lumen Books'] });
    const db = generateDatabase(NOW);
    const scope = resolveScope('compare', a.entities, NOW).scope;
    const c = compareSegments(db, scope, a.entities.compare!);
    for (const row of c.rows) expect(row.s.count).toBe(applyScope(db.transactions, { ...scope, merchants: [row.v] }, { ignoreStatus: true }).length);
    store.reset();
    const html = render('comparison', 'compare lumen books vs saffron kitchen');
    // Live data: one leads, or (when the rates display the same) they read as level.
    expect(html).toMatch(/(Lumen Books|Saffron Kitchen) leads (Lumen Books|Saffron Kitchen)|(Lumen Books|Saffron Kitchen) and (Lumen Books|Saffron Kitchen) are level/);
    expect(html).not.toContain('UPI leads');
  });

  it('a merchant with no payments in the period shows “—” and cannot win', () => {
    const db = generateDatabase(NOW);
    const c = compareSegments(db, { from: NOW + 1, to: NOW + 2 }, { dim: 'merchant', values: ['Saffron Kitchen', 'Lumen Books'] });
    expect(c.rows.every((r) => r.s.successRate === null)).toBe(true);
    expect(c.leader).toBeUndefined();
  });
});

describe('merchant requests, however they are phrased', () => {
  it.each([
    ['how is kitchen performing', 'Saffron Kitchen'], ['what is the performance of saffron kitchen', 'Saffron Kitchen'], ['what is going on with saffron', 'Saffron Kitchen'],
    ['saffron kitchen stats', 'Saffron Kitchen'], ['tell me about lumen books', 'Lumen Books'], ['status of peak fitness', 'Peak Fitness'],
    ['overview of saffron kitchen', 'Saffron Kitchen'], ['how is the fitness merchant doing', 'Peak Fitness'],
  ])('“%s” → merchant health for %s, no clarification', (q, merchant) => {
    const r = detectIntent(q, undefined, NOW);
    expect(r).toMatchObject({ intent: 'merchant_health', needsClarification: false });
    expect(r.entities.scope.merchants).toEqual([merchant]);
  });

  it('task words are not mistaken for merchants', () => {
    expect(detectIntent('reconcile the books', undefined, NOW).entities.scope.merchants).toBeUndefined();
    expect(detectIntent('Saffron Kitchen revenue last week', undefined, NOW).intent).toBe('analyze_revenue');
  });

  it('a merchant question without a known name offers the merchants (picker page, or focused choices when unsure)', () => {
    const page = detectIntent('how is acme performing', undefined, NOW);
    expect(page).toMatchObject({ intent: 'merchant_health', needsClarification: false });
    expect(page.entities.scope.merchants).toBeUndefined(); // the profile step becomes a ranked merchant picker
    const r = detectIntent('how is acme', undefined, NOW);
    expect(r.needsClarification).toBe(true);
    const html = renderToStaticMarkup(<ClarifyCard query="how is acme" result={r} reason="unsure" onPick={noop} onDismiss={noop}
      merchants={['Saffron Kitchen', 'Lumen Books']} onMerchant={noop} showing="Monitoring everything" />);
    expect(html).toContain('Which merchant?');
    expect(html).toContain('Saffron Kitchen');
    expect((html.match(/class="chip on"/g) ?? []).length).toBeLessThanOrEqual(3);
  });

  it('“Why this layout?” leads with one plain sentence', () => {
    const r = detectIntent('How is Saffron Kitchen doing?', undefined, NOW);
    const plan = planLayout({ intent: r.intent!, entities: r.entities, ctx: DEFAULT_CONTEXT, learned: emptyLearned(), now: NOW });
    expect(layoutSummary(plan, r.entities)).toBe('Showing Saffron Kitchen’s payments, failures and disputes in the last 7 days, in 3 steps.');
  });

  it('latest activity counts every payment in the last hour, not just the rows shown', () => {
    store.reset();
    for (let i = 0; i < 250; i++) store.tick(Date.now());
    const db = store.get();
    const real = db.transactions.filter((t) => t.merchant === 'Saffron Kitchen' && db.now - t.ts < 3_600_000).length;
    expect(real).toBeGreaterThan(40);
    expect(render('merchant_activity', 'How is Saffron Kitchen doing?')).toContain(`>${real.toLocaleString('en-IN')}</strong> payments in the last hour`);
  });
});

describe('urgent requests keep steps useful', () => {
  it('grouped metrics take the whole row; each step keeps its key widget and a chart / status / timeline partner', () => {
    const r = detectIntent('URGENT: card payments failing on Kestrel!', undefined, NOW);
    const p = planLayout({ intent: r.intent!, entities: r.entities, ctx: DEFAULT_CONTEXT, learned: emptyLearned(), now: NOW });
    const byId = Object.fromEntries(p.stages.map((s) => [s.id, s.widgets]));
    expect(p.stages[0].label).toMatch(/^Act now/);
    expect(byId.failed.map((w) => w.id)).toEqual(['impact_summary', 'error_codes']);
    expect(byId.failed[0].span).toBe(p.columns);
    expect(byId.root.map((w) => w.id)).toEqual(['root_cause', 'failure_trend']);
    expect(byId.events.map((w) => [w.id, !!w.half])).toEqual([['related_events', true], ['gateway_status', true]]);
    expect(p.tray.some((w) => w.id === 'failed_tx')).toBe(true);
  });
});

describe('review fixes (ASTRA, 3 Dec)', () => {
  const at = (hh: number, mm = 0) => new Date(`2026-12-03T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00`).getTime();
  const sod = startOfDay(at(12));
  it.each([
    ['this morning', at(2, 30), sod, 'Since midnight'],
    ['this morning', at(10), sod + 6 * 3_600_000, 'Since 6 AM'],
    ['since 14', at(15, 30), sod + 14 * 3_600_000, 'Since 14:00'],
    ['since 17:30', at(18), sod + 17.5 * 3_600_000, 'Since 17:30'],
    ['since 17:30', at(2, 30), sod - 6.5 * 3_600_000, 'Since 17:30 yesterday'],
    ['since 6 pm', at(20), sod + 18 * 3_600_000, 'Since 6 PM'],
    ['since 9am', at(11), sod + 9 * 3_600_000, 'Since 9 AM'],
    ['failures since 9.15 p.m.', at(22), sod + 21.25 * 3_600_000, 'Since 9:15 PM'],
    ['since 12 am', at(3), sod, 'Since 12 AM'],
    ['since yesterday', at(11), sod - 86_400_000, 'Since yesterday'],
  ] as const)('“%s” at a fixed clock → an ordered window with an accurate label', (q, now, from, label) => {
    const t = parseTime(q, now)!;
    expect(t).toMatchObject({ from, to: now, label });
    expect(t.from).toBeLessThan(t.to);
  });
  it('rejects impossible clock times instead of guessing', () => {
    expect(parseTime('since 25', at(12))).toBeUndefined();
    expect(parseTime('since 13 pm', at(14))).toBeUndefined();
  });

  it('the open-dispute queue lists exactly the open disputes the summary counts', () => {
    store.reset();
    const db = store.get();
    const open = db.disputes.filter((d) => d.status === 'open' || d.status === 'evidence').length;
    expect(db.disputes.length).toBeGreaterThan(open); // there is closed history to leave out
    const html = render('disputes_table', 'Review open chargebacks');
    const shown = (html.match(/<tbody>(.*?)<\/tbody>/s)?.[1].match(/<tr/g) ?? []).length;
    const more = Number(html.match(/Show all \(\+(\d+) more\)/)?.[1] ?? 0);
    expect(shown + more).toBe(open);
    expect(html).not.toMatch(/>(submitted|won|lost)</);
    // elsewhere (overview) the full history is listed, open cases first
    const all = render('disputes_table', 'overview');
    const allShown = (all.match(/<tbody>(.*?)<\/tbody>/s)?.[1].match(/<tr/g) ?? []).length;
    expect(allShown + Number(all.match(/Show all \(\+(\d+) more\)/)?.[1] ?? 0)).toBe(db.disputes.length);
  });

  it('no case still awaiting a response is already past its deadline', () => {
    for (const at of [NOW, AFTER_MIDNIGHT, new Date('2026-12-06T09:00:00').getTime()]) {
      const db = generateDatabase(at);
      const open = db.disputes.filter((d) => d.status === 'open' || d.status === 'evidence');
      expect(open.length).toBeGreaterThan(0);
      for (const d of open) expect(d.dueTs).toBeGreaterThan(at);
    }
  });

  it('a comparison that cannot run has no Drivers step to preview or go to', () => {
    const r = detectIntent('compare card vs cash', undefined, NOW);
    const p = planLayout({ intent: 'compare', entities: r.entities, ctx: DEFAULT_CONTEXT, learned: emptyLearned(), now: NOW });
    expect(p.stages.map((s) => s.id)).toEqual(['compare']);
    expect(p.tray.some((w) => w.id === 'method_mix' && /valid/.test(w.hiddenWhy ?? ''))).toBe(true);
    const ok = detectIntent('compare card vs upi', undefined, NOW);
    expect(planLayout({ intent: 'compare', entities: ok.entities, ctx: DEFAULT_CONTEXT, learned: emptyLearned(), now: NOW }).stages.map((s) => s.id)).toEqual(['compare', 'drivers']);
  });

  it('“N more” on a clarification matches the choices it reveals', () => {
    const r = detectIntent('show me the leaky bucket', undefined, NOW);
    const html = renderToStaticMarkup(<ClarifyCard query="show me the leaky bucket" result={r} reason="unsure" onPick={noop} onDismiss={noop} merchants={[]} onMerchant={noop} showing="x" />);
    const primary = (html.match(/class="chip on"/g) ?? []).length;
    expect(html).toContain(`>${10 - primary} more<`);
  });

  it('counts read as English', () => {
    expect(plural(1, 'customer')).toBe('1 customer');
    expect(plural(2, 'customer')).toBe('2 customers');
    expect(plural(1234, 'payment')).toBe('1,234 payments');
    expect(plural(0, 'batch', 'batches')).toBe('0 batches');
  });

  it('the side-rail gateway panel is one row per gateway with the same numbers as the tiles', () => {
    const db = store.get();
    const props: WidgetProps = { db, scope: {}, variant: 'compact', intent: 'compare', entities: extractEntities('compare gateways', NOW), refine: noop, completeStage: noop, goIntent: noop, widen: noop, openRecord: noop };
    const Widget = WIDGETS.gateway_status;
    const html = renderToStaticMarkup(<Widget {...props} />);
    expect((html.match(/class="gw-row"/g) ?? []).length).toBe(db.gateways.length);
    expect(html).not.toContain('gateway-grid');
    const full = renderToStaticMarkup(<Widget {...props} variant="full" />);
    for (const g of db.gateways) expect(full).toContain(g.name);
  });

  it('phones show single-number KPIs two to a row', () => {
    const r = detectIntent('overview', undefined, NOW);
    const p = planLayout({ intent: 'overview', entities: r.entities, ctx: { ...DEFAULT_CONTEXT, device: 'mobile', width: 390 }, learned: emptyLearned(), now: NOW });
    const kpis = p.stages[0].widgets.filter((w) => w.kind === 'kpi');
    expect(p.columns).toBe(1);
    expect(kpis.length).toBeGreaterThan(3);
    expect(kpis.every((w) => w.share === 0.5)).toBe(true);
  });
});

describe('final steps carry their own context', () => {
  const planFor = (q: string, intent: IntentId) => planLayout({ intent, entities: detectIntent(q, undefined, NOW).entities, ctx: DEFAULT_CONTEXT, learned: emptyLearned(), now: NOW });
  it.each([
    ['Review open chargebacks', 'manage_disputes', 'respond', 'dispute_reasons'],
    ['Is the Kestrel gateway healthy?', 'gateway_health', 'routing', 'card_success_trend'],
    ['Any suspicious card testing today?', 'review_fraud', 'decide', 'customer_payments'],
    ["Reconcile yesterday's settlements", 'reconcile_settlements', 'close', 'settlement_recap'],
  ] as const)('“%s” → the %s step %s also shows %s', (q, intent, step, extra) => {
    const p = planFor(q, intent);
    expect(p.stages.find((s) => s.id === step)!.widgets.map((w) => w.id)).toContain(extra);
    // never the same widget twice across steps (All steps renders them together)
    const ids = p.stages.flatMap((s) => s.widgets.map((w) => w.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('the evidence workbench lists the open cases itself: no separate Due next list beside it or in the rail', () => {
    const p = planFor('Review open chargebacks', 'manage_disputes');
    const st = p.stages.find((s) => s.id === 'respond')!;
    expect(st.widgets.map((w) => [w.id, !!w.half])).toEqual([['dispute_workbench', false], ['dispute_reasons', false]]);
    expect([...p.stages.flatMap((s) => s.widgets), ...p.supporting].map((w) => w.id)).not.toContain('dispute_queue');
  });

  it('the workbench lists only cases awaiting a response, soonest deadline first, with one case open', () => {
    store.reset();
    const db = store.get();
    const html = render('dispute_workbench', 'Review open chargebacks');
    const ids = [...html.matchAll(/<strong class="num">(DSP-\d+)<\/strong>/g)].map((m) => m[1]);
    const open = db.disputes.filter((d) => d.status === 'open' || d.status === 'evidence').sort((a, b) => a.dueTs - b.dueTs).map((d) => d.id);
    // six beside the workbench, the rest one click away
    expect(ids).toEqual(open.slice(0, 6));
    expect(Number(html.match(/Show all \(\+(\d+) more\)/)?.[1] ?? 0)).toBe(Math.max(0, open.length - 6));
    expect((html.match(/aria-expanded="true"/g) ?? []).length).toBe(1);
    expect(html).toContain('class="case-panel"');
  });

  it('the settlement recap has one cell per batch and opens each one', () => {
    store.reset();
    const db = store.get();
    const q = 'Reconcile settlements for the last 7 days';
    const scope = resolveScope('reconcile_settlements', detectIntent(q, undefined, db.now).entities, db.now).scope;
    const m = settlementMismatches(db, scope);
    const html = render('settlement_recap', q);
    expect((html.match(/<button type="button" class="recap-cell/g) ?? []).length).toBe(m.batches.length);
    for (const s of m.mismatches) expect(html).toContain(`aria-label="${s.id}, `);
  });

  it('payments by these customers are only the customers under review', () => {
    store.reset();
    const db = store.get();
    const q = 'Any suspicious card testing today?';
    const html = render('customer_payments', q);
    const shown = [...html.matchAll(/<td>(CUS-\d+)/g)].map((m) => m[1]);
    expect(shown.length).toBeGreaterThan(0);
    const people = new Set(suspiciousCustomers(db, resolveScope('review_fraud', detectIntent(q, undefined, db.now).entities, db.now).scope).map((c) => c.customer));
    for (const c of shown) expect(people.has(c)).toBe(true);
  });

  it('shows an empty fraud payment list just after midnight when all card testing happened yesterday', () => {
    const db = generateDatabase(new Date(2026, 11, 4, 0, 3).getTime());
    expect(db.transactions.some((t) => t.riskScore >= 80)).toBe(true);
    expect(db.transactions.filter((t) => t.riskScore >= 80 && t.ts >= startOfDay(db.now))).toHaveLength(0);
    expect(render('customer_payments', 'Any suspicious card testing today?', db)).not.toContain('<td>');
    expect(render('customer_payments', 'Any suspicious card testing yesterday?', db)).toContain('<td>CUS-7741');
  });

  it('card success by gateway draws one line per gateway on one scale', () => {
    store.reset();
    const html = render('card_success_trend', 'Is the Kestrel gateway healthy?');
    expect((html.match(/class="trend-row"/g) ?? []).length).toBe(store.get().gateways.length);
    // one shared scale, named on the axis row
    expect(html).toMatch(/\d+–100 %/);
    expect(html).toContain('Card payments only');
  });

  it('CSV exports open as UTF-8 in Excel: byte-order mark, quoted cells, CRLF rows', () => {
    const csv = csvText([['merchant', 'amount'], ['Saffron Kitchen', '₹1,234'], ['Say "hi"', 5]]);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toBe('﻿"merchant","amount"\r\n"Saffron Kitchen","₹1,234"\r\n"Say ""hi""","5"\r\n');
  });
});

describe('step view shows only the step you are on', () => {
  const planFor = (q: string) => {
    const r = detectIntent(q, undefined, NOW);
    return planLayout({ intent: r.intent!, entities: r.entities, ctx: DEFAULT_CONTEXT, learned: emptyLearned(), now: NOW });
  };
  // Steps that used to be short enough to show the next step's widgets beneath them now carry their own chart.
  it.each([
    ["Reconcile yesterday's settlements", 'batches', 'settlement_trend'],
    ['Process pending refunds', 'verify', 'refund_trend'],
    ['Review open chargebacks', 'deadlines', 'dispute_calendar'],
    ['Any suspicious card testing today?', 'signals', 'risk_trend'],
    ['Any suspicious card testing today?', 'context', 'risk_spread'],
    ['Is the Kestrel gateway healthy?', 'status', 'latency_trend'],
    ['Compare UPI vs card success rate', 'compare', 'compare_trend'],
    ["Investigate today's failed transactions", 'resolve', 'recovery_trend'],
    ['Show revenue trends for last week', 'merchants', 'merchant_trend'],
    ["Reconcile yesterday's settlements", 'mismatch', 'mismatch_trend'],
    ['Review open chargebacks', 'respond', 'dispute_reasons'],
  ])('“%s” · %s step has %s, and no widget repeats across steps', (q, step, id) => {
    const p = planFor(q);
    expect(p.stages.find((s) => s.id === step)!.widgets.map((w) => w.id)).toContain(id);
    const ids = p.stages.flatMap((s) => s.widgets.map((w) => w.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it.each([
    ['compare_trend', 'Compare UPI vs card success rate'], ['compare_trend', 'compare kestrel vs nimbus vs aurora'],
    ['latency_trend', 'Is the Kestrel gateway healthy?'], ['recovery_trend', 'URGENT: card payments failing on Kestrel!'],
    ['settlement_trend', "Reconcile yesterday's settlements"], ['merchant_trend', 'Show revenue trends for last week'],
    ['mismatch_trend', "Reconcile yesterday's settlements"],
  ])('%s draws one line per segment on one named scale (%s)', (id, q) => {
    store.reset();
    const html = render(id, q);
    expect((html.match(/class="trend-row"/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect(html).toContain('trend-axis');
    expect(html).toContain('data-grow');
  });

  it('the comparison states its gap once: no sub-line repeating the rates the tiles show', () => {
    store.reset();
    const html = render('comparison', 'Compare UPI vs card success rate');
    expect(html).not.toContain('compare-sub');
  });

  it('the calendar, risk and refund charts grow into a short step', () => {
    store.reset();
    for (const [id, q] of [['dispute_calendar', 'Review open chargebacks'], ['risk_spread', 'Any suspicious card testing today?'],
      ['risk_trend', 'Any suspicious card testing today?'], ['refund_trend', 'Process pending refunds']]) {
      expect(render(id, q), id).toContain('data-grow');
    }
  });

  it('Show all on a named settlement day widens to every date (the day is part of the window)', () => {
    expect(TIME_KEYS).toContain('day');
    const r = detectIntent("Reconcile yesterday's settlements", undefined, NOW);
    const scope = { ...r.entities.scope };
    TIME_KEYS.forEach((k) => { delete scope[k]; });
    const wide = resolveScope('reconcile_settlements', { ...r.entities, scope, timeExplicit: true }, NOW).scope;
    expect(wide.timeLabel).toBeUndefined();
    expect(scopedSettlements(store.get(), wide).length).toBe(store.get().settlements.length);
  });
});

describe('a reconciled batch keeps its shortfall in the history', () => {
  it('the shortfall trend still shows the gap after the batch is matched', () => {
    store.reset();
    const short = store.get().settlements.find((s) => s.status === 'mismatch')!;
    const gap = short.expected - short.settled;
    api.reconcileSettlements([short.id]);
    const after = store.get().settlements.find((s) => s.id === short.id)!;
    expect(after).toMatchObject({ status: 'matched', settled: short.expected, recovered: gap });
    expect(render('mismatch_trend', "Reconcile yesterday's settlements")).toContain('short day');
  });
});

/**
 * Large text makes type bigger and nothing else smaller: on a desktop, charts that sit side by side stay side by
 * side (so they keep their height), and charts and gauges are drawn larger than their base size, never smaller.
 */
describe('large text never shrinks charts or gauges', () => {
  const LARGE = { ...DEFAULT_CONTEXT, a11y: { ...DEFAULT_CONTEXT.a11y, largeText: true } };
  const planFor = (q: string, ctx = DEFAULT_CONTEXT) => {
    const r = detectIntent(q, undefined, NOW);
    return planLayout({ intent: r.intent!, entities: r.entities, ctx, learned: emptyLearned(), now: NOW });
  };
  const halves = (p: ReturnType<typeof planFor>) => p.stages.map((s) => s.widgets.filter((w) => w.half).map((w) => w.id));

  it('a desktop keeps its chart pairs with one column fewer', () => {
    const normal = planFor('Is the Kestrel gateway healthy?'), large = planFor('Is the Kestrel gateway healthy?', LARGE);
    expect(large.columns).toBe(normal.columns - 1);
    expect(halves(normal).flat().length).toBeGreaterThan(0);
    expect(halves(large)).toEqual(halves(normal));
    expect([normal.scale, large.scale]).toEqual([1, LARGE_TEXT_SCALE]);
    expect(large.decisions).toContain('Large text: 2 columns, charts and gauges 15% larger');
  });

  it('phones and tablets still stack', () => {
    for (const device of ['mobile', 'tablet'] as const) {
      expect(halves(planFor('Is the Kestrel gateway healthy?', { ...LARGE, device })).flat()).toEqual([]);
    }
  });

  it('charts, gauges and trend lines draw their base size larger', () => {
    const db = store.get();
    const p = planFor('Is the Kestrel gateway healthy?');
    const props: WidgetProps = { db, scope: p.scope, variant: 'full', intent: 'gateway_health', entities: detectIntent('Is the Kestrel gateway healthy?', undefined, NOW).entities, refine: noop, completeStage: noop, goIntent: noop, widen: noop, openRecord: noop };
    const sizes = (scale: number) => ['gateway_status', 'failure_trend', 'error_codes', 'latency_trend'].map((id) => {
      const W = WIDGETS[id];
      const html = renderToStaticMarkup(<ScaleContext.Provider value={scale}><W {...props} /></ScaleContext.Provider>);
      return [...html.matchAll(/--(?:gs|plot-h|spark-h):\s*(\d+)px/g)].map((m) => +m[1]);
    });
    const [base, large] = [sizes(1), sizes(LARGE_TEXT_SCALE)];
    expect(base.flat().length).toBeGreaterThan(3);
    base.forEach((b, i) => b.forEach((v, j) => expect(large[i][j]).toBe(Math.round(v * LARGE_TEXT_SCALE))));
  });
});
