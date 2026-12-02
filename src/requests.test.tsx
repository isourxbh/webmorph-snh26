import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { detectIntent } from './engine/detect';
import { droppedMentions, extractEntities, parseTime } from './engine/entities';
import { planLayout, resolveScope } from './engine/planner';
import { DEFAULT_CONTEXT } from './engine/context';
import { emptyLearned } from './engine/adaptation';
import { generateDatabase, startOfDay } from './data/generate';
import { applyScope } from './data/query';
import { compareSegments, scopedSettlements, settlementMismatches } from './data/scoped';
import { store } from './data/store';
import { WIDGETS, type WidgetProps } from './widgets/registry';
import { ClarifyCard, layoutSummary } from './components/Panels';
import type { IntentId } from './engine/intents';

/** Requests as people actually type them — spelling variants, paraphrases, comparisons that can't run. */
const NOW = new Date('2026-12-03T15:30:00').getTime();
const AFTER_MIDNIGHT = new Date('2026-12-03T00:20:00').getTime();
const noop = () => undefined;
const render = (id: string, q: string, now = store.get().now) => {
  const r = detectIntent(q, undefined, now);
  const plan = planLayout({ intent: r.intent ?? 'overview', entities: r.entities, ctx: DEFAULT_CONTEXT, learned: emptyLearned(), now });
  const props: WidgetProps = { db: store.get(), scope: plan.scope, variant: 'full', intent: (r.intent ?? 'overview') as IntentId, entities: r.entities, refine: noop, completeStage: noop, goIntent: noop, widen: noop, openRecord: noop };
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
    expect(parseTime("reconcile todays' settlements", AFTER_MIDNIGHT)).toMatchObject({ day: sod, label: 'Last 24h' });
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
    expect(dup).toContain('Card vs UPI');
    expect(dup).not.toContain('leads');
    const cash = render('comparison', 'Compare cash vs cash success rate');
    expect(cash).toContain('Cash isn&#x27;t a payment method we track');
    expect(cash).not.toContain('leads');
  });

  it('three names, all-method requests and regions still work', () => {
    expect(detectIntent('compare upi vs card vs wallet', undefined, NOW).entities.compare).toEqual({ dim: 'method', values: ['UPI', 'Card', 'Wallet'] });
    const all = detectIntent('compare payment methods', undefined, NOW).entities;
    expect(all.compare).toBeUndefined();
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
    expect(html).toMatch(/(Lumen Books|Saffron Kitchen) leads (Lumen Books|Saffron Kitchen)/);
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
    expect(layoutSummary(plan, r.entities)).toBe('Showing Saffron Kitchen’s payments, failures and disputes for the last 7 days, in 3 steps.');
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
