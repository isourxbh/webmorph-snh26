import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { api, fromSnapshot, store, toSnapshot } from './data/store';
import { applyScope, attemptsOf, dateOf, inr, summarize, timeOf, type Scope } from './data/query';
import { compareSegments, refundBatch, scopeKey, scopedRefunds, settlementMismatches, suspiciousCustomers, txById } from './data/scoped';
import { incidentStatus, OBSERVE_MIN, TRANSIENT } from './data/incident';
import type { Dispute, Transaction } from './data/types';
import { derivedCompletion } from './data/progress';
import { detectIntent } from './engine/detect';
import { converse, type View } from './engine/converse';
import { generateDatabase, startOfDay } from './data/generate';
import { packPinned, planLayout, type PlannedWidget } from './engine/planner';
import { DEFAULT_CONTEXT } from './engine/context';
import { emptyLearned, togglePin } from './engine/adaptation';
import { WIDGETS, rootCauseOf, type WidgetProps } from './widgets/registry';
import { PaymentView } from './components/RecordPanel';
import type { IntentId } from './engine/intents';

/**
 * End-to-end through the boundaries that matter: typed request → planned scope → the records a widget shows
 * → the button's action → the resulting state. Widgets are rendered to markup with the real components.
 */
const request = (q: string) => {
  const db = store.get();
  const r = detectIntent(q, undefined, db.now);
  const plan = planLayout({ intent: r.intent ?? 'overview', entities: r.entities, ctx: DEFAULT_CONTEXT, learned: emptyLearned(), now: db.now });
  return { r, plan, scope: plan.scope };
};
const noop = () => undefined;
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const render = (id: string, scope: Scope, intent: IntentId = 'overview', entities = detectIntent('', undefined, store.get().now).entities) => {
  const props: WidgetProps = { db: store.get(), scope, variant: 'full', intent, entities, refine: noop, completeStage: noop, goIntent: noop, widen: noop, openRecord: noop };
  const W = WIDGETS[id];
  return renderToStaticMarkup(<W {...props} />);
};

describe('a refund\'s own state is searched as asked (round 2)', () => {
  it('“processed”, “approved” and “rejected” refunds list only that state, from the raw rows, and never offer a batch', () => {
    store.reset();
    const db0 = store.get();
    // The operator's journey: approve one pending refund in its drawer, reject another (the drawer's own actions).
    const pend = db0.refunds.filter((r) => r.status === 'pending');
    const approved = pend.find((r) => !r.flagged)!;
    const rejected = pend.find((r) => r.id !== approved.id && r.merchant !== approved.merchant)!;
    api.processRefunds([approved.id]);
    api.rejectRefund(rejected.id);
    const db = store.get();
    const ids = (q: string) => { const { scope } = request(q); return scopedRefunds(db, scope).map((r) => r.id).sort(); };
    const raw = (status: string, m?: string) => db.refunds.filter((r) => r.status === status && (!m || r.merchant === m)).map((r) => r.id).sort();

    for (const [q, status, m] of [
      [`Show processed refunds for ${approved.merchant}`, 'processed', approved.merchant], [`show approved refunds for ${approved.merchant}`, 'processed', approved.merchant],
      ['Show processed refunds', 'processed', undefined], [`show rejected refunds for ${rejected.merchant}`, 'rejected', rejected.merchant], ['show rejected refunds', 'rejected', undefined],
    ] as const) {
      const { r, scope } = request(q);
      expect(r.intent, q).toBe('process_refunds');
      expect(scope.refundStates, q).toEqual([status]);
      expect(scope.statuses, q).toBeUndefined(); // the refund's state, never its payment's status
      expect(r.entities.mentions.map((x) => x.label), q).toContain(status[0].toUpperCase() + status.slice(1));
      expect(ids(q), q).toEqual(raw(status, m));
      // The queue lists exactly those; the summary counts them; no batch is offered from a history.
      const queue = render('refunds_queue', scope, 'process_refunds', r.entities);
      const shown = [...queue.matchAll(/aria-label="Open refund (RF-[\w-]+)"/g)].map((x) => x[1]);
      expect(shown.length, q).toBe(Math.min(8, raw(status, m).length));
      expect(shown.every((id) => raw(status, m).includes(id)), q).toBe(true);
      expect(text(render('refund_summary', scope, 'process_refunds', r.entities)), q).toContain(`${status[0].toUpperCase()}${status.slice(1)} refunds ${raw(status, m).length}`);
      expect(render('refund_bulk', scope, 'process_refunds', r.entities), q).not.toMatch(/>Process \d+ refund/);
    }
    // The approved one shows as processed and has left the pending queue; the rejected one likewise.
    expect(ids(`Show processed refunds for ${approved.merchant}`)).toContain(approved.id);
    expect(ids(`Show pending refunds for ${approved.merchant}`)).not.toContain(approved.id);
    expect(ids(`show rejected refunds for ${rejected.merchant}`)).toContain(rejected.id);
    expect(ids(`Show pending refunds for ${rejected.merchant}`)).not.toContain(rejected.id);
    // Both states at once; the pending queue as before.
    expect(ids('show pending and processed refunds')).toEqual([...raw('pending'), ...raw('processed')].sort());
    // Zero matches: said, with the chip, and never a batch.
    const none = db.refunds.map((r) => r.merchant).find((m) => !db.refunds.some((r) => r.merchant === m && r.status === 'rejected'));
    if (none) {
      const { r, scope } = request(`show rejected refunds for ${none}`);
      expect(ids(`show rejected refunds for ${none}`)).toEqual([]);
      expect(text(render('refunds_queue', scope, 'process_refunds', r.entities))).toContain(`No rejected refunds for ${none}.`);
      expect(text(render('refund_summary', scope, 'process_refunds', r.entities))).toContain('Rejected refunds 0');
    }
    // "Declined" about payments stays a payment status.
    expect(request('refunds for declined payments').scope.refundStates).toBeUndefined();
  });

  it('on a refund view, a state said alone is the refunds\' state; a new task drops it', () => {
    const now = store.get().now;
    let view: View = { intent: 'overview', entities: detectIntent('', undefined, now).entities, query: '' };
    const say = (q: string) => { const t = converse(q, view, undefined, now); if (t.kind !== 'apply') throw new Error(`${q}: ${t.kind}`); view = { intent: t.result.intent, entities: t.result.entities, query: q }; return view.entities.mentions.map((m) => m.label); };
    expect(say('show processed refunds')).toEqual(['Processed']);
    expect(say('for Monsoon Travels')).toEqual(['Processed', 'Monsoon Travels']);
    expect(say('only rejected')).toEqual(['Rejected', 'Monsoon Travels']);
    expect(say('what about approved?')).toEqual(['Processed', 'Monsoon Travels']);
    expect(say('only rejected yesterday')).toEqual(['Yesterday', 'Rejected', 'Monsoon Travels']);
    say('show failed payments today');
    expect(view.entities.scope.refundStates).toBeUndefined();
  });

  it('a refund requested exactly at the three-day cutoff is counted once (B1 boundary, fixed fixture)', () => {
    store.reset();
    const db = store.get();
    const tx = db.transactions.find((t) => t.status === 'success')!;
    const base = { txId: tx.id, merchant: tx.merchant, amount: 500, reason: 'Fixture', status: 'pending' as const, flagged: false };
    const atCut = { ...base, id: 'RF-CUT', requestedTs: db.now - 3 * 86_400_000 };
    const justBefore = { ...base, id: 'RF-OLD', requestedTs: db.now - 3 * 86_400_000 - 1 };
    const withFixture = { ...db, refunds: [...db.refunds, atCut, justBefore] };
    const ids = (q: string) => scopedRefunds(withFixture, request(q).scope).map((r) => r.id);
    const older = ids('Pending refunds older than 3 days'), recent = ids('Pending refunds in the last 3 days');
    expect(recent).toContain('RF-CUT');
    expect(older).not.toContain('RF-CUT');
    expect(older).toContain('RF-OLD');
    expect(recent).not.toContain('RF-OLD');
    expect(older.filter((id) => recent.includes(id))).toEqual([]);
    expect([...older, ...recent].sort()).toEqual(withFixture.refunds.filter((r) => r.status === 'pending').map((r) => r.id).sort());
  });
});

describe('the incident evidence names its cause and dates last night (round 2)', () => {
  const at = (iso: string) => new Date(iso).getTime();
  const renderWith = (db: ReturnType<typeof generateDatabase>, id: string, scope: Scope, intent: IntentId = 'investigate_failures') => {
    const props: WidgetProps = { db, scope, variant: 'full', intent, entities: detectIntent('', undefined, db.now).entities, refine: noop, completeStage: noop, goIntent: noop, widen: noop, openRecord: noop };
    const W = WIDGETS[id];
    return renderToStaticMarkup(<W {...props} />);
  };
  const scopeAt = (q: string, now: number) => { const r = detectIntent(q, undefined, now); return planLayout({ intent: r.intent!, entities: r.entities, ctx: DEFAULT_CONTEXT, learned: emptyLearned(), now }).scope; };
  const rows = (html: string) => [...html.matchAll(/<li class="sev-[^"]*">([\s\S]*?)<\/li>/g)].map((m) => text(m[1]));

  it('the “likely cause” label sits on the Kestrel rollout row only, and on no row when the deploy is unrelated or absent', () => {
    for (const scenario of ['linked', 'unrelated', 'none'] as const) {
      const now = at('2026-12-04T15:30:00');
      const db = generateDatabase(now, 2026, scenario);
      const html = renderWith(db, 'related_events', scopeAt("Investigate today's failed transactions", now));
      const labelled = rows(html).filter((r) => /likely cause/.test(r));
      if (scenario === 'linked') {
        expect(labelled).toHaveLength(1);
        expect(labelled[0]).toMatch(/Kestrel gateway v4\.12 rolled out/);
      } else expect(labelled, scenario).toEqual([]);
    }
  });

  it('just after midnight, a since-midnight view dates the onset and the events of last night', () => {
    const now = at('2026-12-04T01:30:00');
    const db = generateDatabase(now);
    const scope = scopeAt("Investigate today's failed transactions", now);
    expect(scope.timeLabel).toBe('Today');
    const onset = rootCauseOf(db, scope).onset!;
    expect(onset).toBeLessThan(startOfDay(now));
    expect(text(renderWith(db, 'root_cause', scope))).toContain(`Change-point detected at ${timeOf(onset)} yesterday`);
    // Events before midnight carry their date above the time; the payments listed are all today's, times alone.
    const deploy = rows(renderWith(db, 'related_events', scope)).find((r) => /Kestrel gateway v4\.12/.test(r))!;
    const ev = db.events.find((e) => /Kestrel gateway v4\.12/.test(e.title) && e.ts < startOfDay(now) && e.ts > now - 86_400_000)!;
    expect(deploy.startsWith(`${dateOf(ev.ts)} ${timeOf(ev.ts)}`)).toBe(true);
    const failed = applyScope(db.transactions, { ...scope, statuses: ['failed'] });
    expect(failed.length).toBeGreaterThan(0);
    expect(failed.every((t) => t.ts >= startOfDay(now))).toBe(true);
  });
});

describe('scoped actions act on exactly what they show', () => {
  it('a date that could not be read holds the bulk refund until the dates are chosen (B4)', () => {
    store.reset();
    const db = store.get();
    // A merchant with refunds ready to process, at least one older than a week, so a window narrows the batch.
    const m = [...new Set(db.refunds.map((x) => x.merchant))].find((x) => {
      const b = refundBatch(db, { merchants: [x] });
      return b.ready.length > 1 && b.ready.some((y) => y.requestedTs < db.now - 7 * 86_400_000) && b.ready.some((y) => y.requestedTs >= db.now - 7 * 86_400_000);
    });
    if (!m) return; // depends on the second the data is generated; the seeded browser run checks this case too
    const { r, scope } = request(`Show pending refunds for ${m} since Diwali`);
    expect(r.entities.ignored).toEqual([expect.objectContaining({ term: 'since diwali', time: true })]);
    const all = refundBatch(db, scope);
    const before = JSON.stringify(db.refunds);
    const held = render('refund_bulk', scope, 'process_refunds', r.entities);
    // The records can be read; the button names the batch but is disabled, and the scope says the dates are open.
    expect(held).toMatch(new RegExp(`<button class="btn act"[^>]*disabled=""[^>]*>Process ${all.ids.length} refunds</button>`));
    expect(held).toContain(`${m} · dates not chosen`);
    expect(held).toContain('“since diwali” isn&#x27;t a date this console can read');
    for (const label of ['Last 7 days', 'Last 30 days', `All dates for ${m}`]) expect(held).toContain(`>${label}</button>`);
    all.ids.slice(0, 6).forEach((id) => expect(held).toContain(`>${id}<`));
    expect(JSON.stringify(store.get().refunds)).toBe(before);

    // Every date, chosen on purpose: the button acts, and the scope (and so the receipt) says every date.
    const every = { ...r.entities, timeExplicit: true, ignored: undefined };
    const open = render('refund_bulk', scope, 'process_refunds', every);
    expect(open).toMatch(new RegExp(`<button class="btn act"(?![^>]*disabled)[^>]*>Process ${all.ids.length} refunds</button>`));
    expect(open).toContain(`All dates · ${m}`);

    // The last 7 days, chosen instead: only the requests of that week, and the receipt holds exactly those.
    const week = { ...scope, from: db.now - 7 * 86_400_000, to: db.now, timeLabel: 'Last 7 days', live: true, rolling: true };
    const b = refundBatch(db, week);
    // Independently of the widget's selector: the raw rows.
    const expected = db.refunds.filter((x) => x.merchant === m && x.status === 'pending' && !x.flagged && x.requestedTs >= week.from).map((x) => x.id).sort();
    expect([...b.ids].sort()).toEqual(expected);
    expect(b.ids.length).toBeLessThan(all.ids.length);
    const res = api.processRefunds(b.ids, { scopeKey: scopeKey(week), scope: `Last 7 days · ${m}` });
    expect([...res.ids].sort()).toEqual(expected);
    expect(store.get().refunds.filter((x) => x.status === 'pending' && x.merchant === m).map((x) => x.id).sort())
      .toEqual(all.ids.filter((id) => !expected.includes(id)).concat(all.held.map((x) => x.id)).sort());
  });

  it('a merchant-scoped bulk refund previews and processes only that merchant’s refunds', () => {
    store.reset();
    const { r, scope } = request('Process pending refunds for Saffron Kitchen');
    // A merchant name filters the task; it must not drag "process refunds" into a clarification.
    expect(r).toMatchObject({ intent: 'process_refunds', needsClarification: false });
    expect(scope.merchants).toEqual(['Saffron Kitchen']);
    const batch = refundBatch(store.get(), scope);
    expect(batch.ready.every((x) => x.merchant === 'Saffron Kitchen')).toBe(true);
    const othersPending = store.get().refunds.filter((x) => x.merchant !== 'Saffron Kitchen' && x.status === 'pending').map((x) => x.id);
    expect(othersPending.length).toBeGreaterThan(0);

    // The preview shows the same records the button will process: its count and total, the first rows of the
    // table and the rest behind "Show all". (How many refunds one merchant has depends on the moment the data is
    // generated, to the second; a batch over six rows happens about 1 run in 100.)
    const html = render('refund_bulk', scope, 'process_refunds');
    if (batch.ids.length) expect(html).toContain(`Process ${batch.ids.length} refund`);
    if (batch.ids.length) expect(html).toContain(inr(batch.amount));
    batch.ids.slice(0, 6).forEach((id) => expect(html).toContain(`>${id}<`));
    if (batch.ids.length > 6) expect(html).toContain(`Show all (+${batch.ids.length - 6} more)`);
    othersPending.forEach((id) => expect(html).not.toContain(`>${id}<`));

    const at = { scopeKey: scopeKey(scope), scope: 'Saffron Kitchen' };
    const res = api.processRefunds(batch.ids, at);
    expect(res.ids.sort()).toEqual([...batch.ids].sort());
    const after = store.get().refunds;
    // Only the previewed IDs changed; every other merchant's pending refund is untouched.
    othersPending.forEach((id) => expect(after.find((x) => x.id === id)!.status).toBe('pending'));
    batch.ids.forEach((id) => expect(after.find((x) => x.id === id)!.status).toBe('processed'));
    expect(store.get().receipts[0]).toMatchObject({ kind: 'refunds', ids: res.ids, scopeKey: at.scopeKey });
    expect(derivedCompletion('process_refunds', store.get(), scope)).toContain('process');
  });

  it('refunds honour filters through their payment (e.g. method), not just merchant', () => {
    store.reset();
    const db = store.get();
    const upi = scopedRefunds(db, { methods: ['UPI'] });
    expect(upi.every((x) => txById(db).get(x.txId)?.method === 'UPI')).toBe(true);
    expect(upi.length).toBeLessThan(db.refunds.length);
  });

  it('“yesterday’s settlements” shows, reconciles and exports only yesterday’s batches', () => {
    store.reset();
    const { r, scope } = request("Reconcile yesterday's settlements");
    expect(r).toMatchObject({ intent: 'reconcile_settlements', needsClarification: false });
    expect(scope.timeLabel).toBe('Yesterday');
    const m = settlementMismatches(store.get(), scope);
    expect(m.mismatches.map((s) => s.gateway)).toEqual(['Nimbus']);
    expect(m.outside.length).toBeGreaterThan(0); // the older Aurora mismatch is noted, not acted on
    const day = m.mismatches[0].date;
    expect(m.batches.every((s) => s.date === day)).toBe(true);

    const html = render('settlement_mismatches', scope, 'reconcile_settlements');
    expect(html).toContain(m.mismatches[0].id);
    expect(html).toContain('No other mismatches yesterday.');
    expect(html).toContain('outside this period');

    api.reconcileSettlements(m.mismatches.map((s) => s.id), { scopeKey: scopeKey(scope), scope: 'Yesterday' });
    const db = store.get();
    m.outside.forEach((s) => expect(db.settlements.find((x) => x.id === s.id)!.status).toBe('mismatch'));
    expect(settlementMismatches(db, scope).mismatches).toHaveLength(0);

    // Close-out exports exactly the batches in the window.
    const close = render('closeout', scope, 'reconcile_settlements');
    expect(close).toContain(`Export ${m.batches.length} batches`);
    expect(derivedCompletion('reconcile_settlements', db, scope)).not.toContain('close');
    api.closeOut(m.batches.map((s) => s.id), 0, { scopeKey: scopeKey(scope), scope: 'Yesterday' });
    expect(derivedCompletion('reconcile_settlements', store.get(), scope)).toContain('close');
  });
});

describe('metrics never answer for the wrong population', () => {
  it('“Compare UPI vs Card in South” keeps the South filter and only lifts the method', () => {
    store.reset();
    const { r, scope } = request('Compare UPI vs Card in South');
    expect(r).toMatchObject({ intent: 'compare', needsClarification: false });
    expect(r.entities.compare).toEqual({ dim: 'method', values: ['UPI', 'Card'] });
    const db = store.get();
    const south = compareSegments(db, scope, r.entities.compare!);
    const all = compareSegments(db, { ...scope, regions: undefined }, r.entities.compare!);
    const expected = applyScope(db.transactions, { ...scope, methods: ['UPI'] }, { ignoreStatus: true }).length;
    expect(south.rows[0].s.count).toBe(expected);
    expect(south.rows[0].s.count).toBeLessThan(all.rows[0].s.count);
    expect(south.kept).toContain('South');
    const html = render('comparison', scope, 'compare', r.entities);
    expect(html).toContain('leads');
    expect(html).toContain('South region');
  });

  it('a success rate over zero settled payments is “—”, never 100 %', () => {
    expect(summarize([]).successRate).toBeNull();
    const empty: Scope = { from: store.get().now + 86_400_000, to: store.get().now + 2 * 86_400_000 };
    const html = render('kpi_success', empty);
    expect(html).toContain('No settled payments');
    expect(html).not.toContain('100.0%');
  });

  it('empty groups never win a comparison', () => {
    store.reset();
    const db = store.get();
    const c = compareSegments(db, { from: db.now - 3_600_000, to: db.now }, { dim: 'region', values: ['North', 'Atlantis'] });
    expect(c.rows[1].s.successRate).toBeNull();
    expect(c.ranked.map((x) => x.v)).not.toContain('Atlantis');
    expect(c.runner).toBeUndefined();
  });
});

describe('the incident record', () => {
  const confirm = () => {
    const { scope } = request("Investigate today's failed transactions");
    const { top, onset, events } = rootCauseOf(store.get(), scope);
    // As the Confirm button does: the change linked to the segment (if any) becomes the suspect.
    const linked = events.find((e) => e.role === 'likely cause')?.event;
    const inc = api.confirmIncident({ dims: top.dims, label: top.label, gateway: top.dims.gateway ?? 'Kestrel', failRate: top.failRate, baselineRate: top.baselineRate, onset,
      suspect: linked && { title: linked.title, ts: linked.ts } });
    return { scope, inc };
  };

  it('Related events stay lined up with the incident after its failures are retried and it is resolved', () => {
    store.reset();
    const { scope, inc } = confirm();
    api.reroute(inc.gateway, inc.failover);
    api.rollback(inc.gateway);
    api.retryFailed(incidentStatus(store.get())!.recoverable.map((t) => t.id), { incident: true });
    api.notifyMerchants(incidentStatus(store.get())!.merchants, { incident: true });
    api.restoreRouting();
    let t = Date.now();
    for (let i = 0; i < 600 && !store.get().incident!.resolvedAt; i++) store.tick((t += 4000));
    const { scope: now } = request("Investigate today's failed transactions");
    const { events } = rootCauseOf(store.get(), now);
    // The deploy that preceded it is still the likely cause, matched on the incident's own names.
    expect(events.find((e) => e.role === 'likely cause')?.event.title).toMatch(/Kestrel/);
    const html = render('related_events', now, 'investigate_failures');
    expect(html).toContain('likely cause');
    expect(html).not.toContain('No changes or alerts near the failure onset');
    void scope;
  });

  it('a day with no failure spike lists that day’s own events, never later ones as “before onset”', () => {
    store.reset();
    const { scope } = request("Investigate yesterday's failed transactions");
    const db = store.get();
    const rc = rootCauseOf(db, scope);
    if (rc.onset !== undefined) return; // the data put a spike in yesterday: lined up as usual
    expect(rc.events).toEqual([]);
    const html = render('related_events', scope, 'investigate_failures');
    expect(html).toContain('No failure spike yesterday');
    expect(html).not.toMatch(/min (before|after) onset/);
    // Every event of the day is listed by its date and time (titles recur: the same alert fires on several days).
    const stamp = (ts: number) => `<div class="tl-time">${dateOf(ts)}<br/>${timeOf(ts)}</div>`;
    const [dayPart, earlier = ''] = html.split('<h4 class="small muted">Earlier</h4>');
    const day = db.events.filter((e) => e.ts >= scope.from! && e.ts <= scope.to!);
    for (const e of day.slice(0, 6)) expect(dayPart).toContain(stamp(e.ts));
    // Nothing from after yesterday: today's events would show a time without a date.
    expect(html).not.toMatch(/<div class="tl-time">\d\d:\d\d<\/div>/);
    // "Earlier" holds only events from before yesterday.
    for (const m of earlier.matchAll(/<div class="tl-time">([^<]+)<br\/>/g)) expect(m[1]).not.toBe(dateOf(scope.from!));
  });

  it('retrying payments cannot rename the confirmed incident', () => {
    store.reset();
    const { scope, inc } = confirm();
    expect(inc.gateway).toBe('Kestrel');
    const st = incidentStatus(store.get())!;
    expect(st.recoverable.length).toBeGreaterThan(0);
    api.retryFailed(st.recoverable.map((t) => t.id), { incident: true });
    expect(store.get().incident).toMatchObject({ id: inc.id, label: inc.label, gateway: 'Kestrel', failover: inc.failover });
    // Whatever ranks first now, the playbook still names the confirmed target.
    const html = render('resolution', scope, 'investigate_failures');
    expect(html).toContain(inc.label);
    expect(html).toContain(`Reroute Kestrel card traffic → ${inc.failover}`);
  });

  it('rerouting a confirmed incident advances the visible counter, transfers its share and records the action', () => {
    store.reset();
    const { scope, inc } = confirm();
    const playbook = () => render('resolution', scope, 'investigate_failures');
    expect(playbook()).toContain('0 of 5 steps recorded');
    const original = inc.routeBefore;
    expect(original[inc.gateway]).toBeGreaterThan(0);
    api.reroute(inc.gateway, inc.failover);

    expect(playbook()).toContain('1 of 5 steps recorded');
    expect(incidentStatus(store.get())!.steps.reroute).toBe(true);
    const shares = Object.fromEntries(store.get().gateways.map((g) => [g.name, g.routingShare]));
    expect(shares).toEqual({ ...original, [inc.gateway]: 0, [inc.failover]: original[inc.failover] + original[inc.gateway] });
    expect(store.get().incident).toMatchObject({ id: inc.id, actions: [{ kind: 'reroute', detail: `${inc.gateway} → ${inc.failover}` }] });
  });

  it('actions on another gateway do not count, and “resolved” needs every step plus recovery evidence', () => {
    store.reset();
    const { scope, inc } = confirm();
    api.reroute('Aurora', 'Nimbus'); // not the incident's gateway
    expect(incidentStatus(store.get())!.steps.reroute).toBe(false);
    api.restoreRouting();

    api.reroute(inc.gateway, inc.failover);
    api.rollback(inc.gateway);
    api.retryFailed(incidentStatus(store.get())!.recoverable.map((t) => t.id), { incident: true });
    api.notifyMerchants(incidentStatus(store.get())!.merchants, { incident: true });
    api.restoreRouting();
    const st = incidentStatus(store.get())!;
    expect(st.required.every((k) => st.steps[k])).toBe(true);
    // Every step is recorded, but nothing has been observed after the fix yet: not resolved.
    expect(st.evidence.n).toBeLessThan(OBSERVE_MIN);
    expect(store.get().incident!.resolvedAt).toBeUndefined();
    expect(derivedCompletion('investigate_failures', store.get(), scope)).not.toContain('resolve');

    let t = Date.now();
    for (let i = 0; i < 600 && !store.get().incident!.resolvedAt; i++) store.tick((t += 4000));
    const done = incidentStatus(store.get())!;
    expect(store.get().incident!.resolvedAt).toBeDefined();
    expect(done.evidence.n).toBeGreaterThanOrEqual(OBSERVE_MIN);
    expect(done.evidence.rate!).toBeLessThanOrEqual(done.evidence.target);
    expect(derivedCompletion('investigate_failures', store.get(), scope)).toEqual(['root', 'resolve']);
    expect(render('incident_timeline', scope, 'investigate_failures')).toContain('Recovery verified');
  });

  it('a resolved incident keeps its record: later failures never reopen the steps, they are listed separately', () => {
    store.reset();
    const { inc } = confirm();
    api.reroute(inc.gateway, inc.failover);
    api.rollback(inc.gateway);
    api.retryFailed(incidentStatus(store.get())!.recoverable.map((t) => t.id), { incident: true });
    api.notifyMerchants(incidentStatus(store.get())!.merchants, { incident: true });
    api.restoreRouting();
    let t = Date.now();
    for (let i = 0; i < 600 && !store.get().incident!.resolvedAt; i++) store.tick((t += 4000));
    const db = store.get();
    const resolved = db.incident!;
    expect(resolved.resolvedAt).toBeDefined();
    const template = db.transactions[0];
    const late = { ...template, id: 'TX-LATE', ts: resolved.resolvedAt! + 60_000, gateway: resolved.dims.gateway ?? template.gateway, bank: resolved.dims.bank ?? template.bank,
      method: (resolved.dims.method ?? template.method) as typeof template.method, status: 'failed' as const, errorCode: 'ISSUER_TIMEOUT', retried: undefined, retriedAt: undefined };
    const st = incidentStatus({ ...db, transactions: [late, ...db.transactions] })!;
    expect(st.resolved).toBe(true);
    expect(st.required.every((k) => st.steps[k])).toBe(true);
    expect(st.evidence.n).toBe(resolved.verified!.n);
    expect(st.since!.failed.map((x) => x.id)).toEqual(['TX-LATE']);
    expect(st.since!.recoverable.map((x) => x.id)).toEqual(['TX-LATE']);
  });

  it('only transient failures in the confirmed segment are offered for retry, and a retry before the fix can be repeated after it', () => {
    store.reset();
    const { inc } = confirm();
    const st = incidentStatus(store.get())!;
    // (The confirmed segment depends on the hour the data is generated: "Kestrel · Card" or "Meridian Bank · Card".)
    const inSeg = (t: Transaction) => Object.entries(inc.dims).every(([k, v]) => String(t[k as keyof Transaction]) === v);
    expect(st.recoverable.length).toBeGreaterThan(0);
    expect(st.recoverable.every((t) => TRANSIENT.includes(t.errorCode!) && !t.retried && inSeg(t))).toBe(true);
    api.retryFailed(st.recoverable.map((t) => t.id), { incident: true }); // path still broken: ~30 % recover
    const stillFailed = incidentStatus(store.get())!;
    expect(stillFailed.recoverable).toHaveLength(0); // nothing to retry again until the path is fixed
    // ~30 % recover on a broken path, so a small batch can all recover; the rest must be offered again after the fix.
    const left = st.recoverable.filter((t) => txById(store.get()).get(t.id)?.status === 'failed').length;
    api.reroute(inc.gateway, inc.failover);
    const afterFix = incidentStatus(store.get())!;
    expect(afterFix.recoverable.length).toBe(left);
    api.retryFailed(afterFix.recoverable.map((t) => t.id), { incident: true });
    expect(incidentStatus(store.get())!.recoverable).toHaveLength(0);
  });

  it('the simulation module initialises from a saved snapshot (no temporal-dead-zone fallback)', async () => {
    store.reset();
    api.allowCustomer('CUS-TEST');
    const snap = JSON.stringify(toSnapshot(store.get()));
    const mem = new Map([['webmorph.sim.v1', snap]]);
    const g = globalThis as unknown as { localStorage?: Storage };
    g.localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k), clear: () => mem.clear(), key: () => null, length: 0 };
    try {
      const fresh = await import('./data/store?restore' as string) as typeof import('./data/store');
      expect(fresh.store).not.toBe(store); // a separate module instance that booted from the snapshot
      expect(fresh.store.get()).not.toBe(store.get());
      expect(fresh.store.get().simId).toBe(store.get().simId);
      expect(fresh.store.get().allowedCustomers).toContain('CUS-TEST');
    } finally { delete g.localStorage; }
  });
});

describe('the playbook follows the evidence', () => {
  // The same failing payments in all three runs; only what changed before them differs.
  it.each([
    ['linked', 'rollback', /Kestrel gateway v4\.12 rolled out/],
    ['unrelated', 'escalate', /No change linked to .* \(Catalogue search v2\.3 deployed, \d+ min (?:before|after), touches none of it\)/],
    ['none', 'escalate', /No change linked to .* before the failures began, so nothing to roll back/],
  ] as const)('%s change before the failures → %s', (scenario, step, why) => {
    store.reset(scenario);
    const { scope } = request("Investigate today's failed transactions");
    const { top, onset, events, segTx } = rootCauseOf(store.get(), scope);
    // The data runs on the wall clock: at some start times the leading segment is broader ("Card"), but the
    // failures in it are still carried by Kestrel, which is what the playbook acts on.
    const failed = segTx.filter((t) => t.status === 'failed');
    expect(top.dims.gateway ?? 'Kestrel').toBe('Kestrel');
    expect(failed.filter((t) => t.gateway === 'Kestrel').length).toBeGreaterThanOrEqual(0.6 * failed.length);
    const linked = events.find((e) => e.role === 'likely cause')?.event;
    expect(!!linked).toBe(scenario === 'linked');
    // The unrelated deploy still shows on the timeline — as context with no link, never as the suspect.
    const related = render('related_events', scope, 'investigate_failures');
    if (scenario === 'unrelated') expect(related).toMatch(/Catalogue search v2\.3 deployed.*context.*no link to the failing segment/s);

    const inc = api.confirmIncident({ dims: top.dims, label: top.label, gateway: 'Kestrel', failRate: top.failRate, baselineRate: top.baselineRate, onset,
      suspect: linked && { title: linked.title, ts: linked.ts } });
    const st = incidentStatus(store.get())!;
    expect(st.required).toEqual(['reroute', step, 'retry', 'notify', 'restore']);
    const html = render('resolution', scope, 'investigate_failures');
    expect(html).toMatch(why);
    expect(html.includes('Request rollback')).toBe(step === 'rollback');
    expect(html.includes('>Escalate</button>')).toBe(step === 'escalate');

    // Working through the steps it asks for resolves it; a rollback is never needed without a linked change.
    api.reroute(inc.gateway, inc.failover);
    if (step === 'rollback') api.rollback(inc.gateway); else api.escalate(inc.gateway, 'evidence');
    api.retryFailed(incidentStatus(store.get())!.recoverable.map((t) => t.id), { incident: true });
    api.notifyMerchants(incidentStatus(store.get())!.merchants, { incident: true });
    api.restoreRouting();
    let t = Date.now();
    for (let i = 0; i < 600 && !store.get().incident!.resolvedAt; i++) store.tick((t += 4000));
    expect(store.get().incident!.resolvedAt).toBeDefined();
    expect(store.get().incident!.actions.some((a) => a.kind === 'rollback')).toBe(step === 'rollback');
    store.reset();
  });
});

describe('progress belongs to the simulation it was made in', () => {
  it('a saved snapshot rebuilds the same simulation: data, actions, receipts and the incident', () => {
    store.reset();
    const { scope } = request('Process pending refunds');
    api.processRefunds(refundBatch(store.get(), scope).ids, { scopeKey: scopeKey(scope), scope: 'All merchants' });
    const fraud = suspiciousCustomers(store.get(), {})[0];
    api.allowCustomer(fraud.customer);
    for (let i = 0; i < 20; i++) store.tick(Date.now() + i * 4000);
    const before = store.get();
    const back = fromSnapshot(JSON.parse(JSON.stringify(toSnapshot(before))));
    expect(back.simId).toBe(before.simId);
    expect(back.refunds).toEqual(before.refunds);
    expect(back.receipts).toEqual(before.receipts);
    expect(back.allowedCustomers).toEqual([fraud.customer]);
    expect(back.transactions.length).toBe(before.transactions.length);
    expect(derivedCompletion('process_refunds', back, scope)).toContain('process');
  });

  it('a reset is a new simulation: derived checkmarks disappear with the work', () => {
    const { scope } = request('Process pending refunds');
    const id = store.get().simId;
    store.reset();
    expect(store.get().simId).not.toBe(id);
    expect(derivedCompletion('process_refunds', store.get(), scope)).toEqual([]);
  });
});

describe('an action sits at the end of the row it acts on', () => {
  it('Submit ends the evidence chips; preview, mismatch and fraud actions sit beside what they act on', () => {
    store.reset();
    const disputes = request('Review open chargebacks').scope;
    const bench = render('dispute_workbench', disputes, 'manage_disputes');
    // One row: the four documents, then Submit — not a button on a line of its own under them.
    const row = bench.match(/<div class="chips act-row">(.*?)<\/div>/s)?.[1] ?? '';
    expect((row.match(/class="chip[ "]/g) ?? []).length).toBe(4);
    expect(row).toMatch(/aria-label="Submit response for DSP-\d+"[^>]*>Submit response<\/button>$/);

    // The preview's button sits in the summary row it commits to, before the records.
    const refunds = request('Process pending refunds').scope;
    const preview = render('refund_bulk', refunds, 'process_refunds');
    const n = refundBatch(store.get(), refunds).ids.length;
    if (n) expect(preview).toMatch(new RegExp(`<div class="act-row"><dl class="facts">.*?</dl><button class="btn act">Process ${n} refund`, 's'));

    // A mismatch card: facts on the left, the shortfall and its fix on the right, the batch named once.
    const settle = request('Reconcile settlements for the last 7 days').scope;
    const m = settlementMismatches(store.get(), settle);
    const cards = render('settlement_mismatches', settle, 'reconcile_settlements');
    m.mismatches.forEach((s) => expect(cards).toContain(`aria-label="Re-request file and reconcile ${s.id}">Re-request file &amp; reconcile</button>`));

    // Close-out: the tile says why the export waits; the button names the action, not the reason again.
    const close = render('closeout', settle, 'reconcile_settlements');
    if (m.mismatches.length) {
      expect(close).toContain('Not yet');
      expect(close).toContain(`reconcile ${m.mismatches.length} mismatch`);
      expect(close).toMatch(/<button class="btn self-start" disabled="">Export (\d+ batches )?&amp; sign off<\/button>/);
    }

    // Fraud: Block / Allow stand in the card's header; once decided, the header shows the decision instead.
    const fraud = request('Check suspicious card testing activity').scope;
    const who = suspiciousCustomers(store.get(), fraud);
    if (who.length) {
      const html = render('fraud_actions', fraud, 'review_fraud');
      expect(html).toMatch(new RegExp(`<header class="act-row"><strong class="decision-id">${who[0].customer}</strong>.*?aria-label="Block ${who[0].customer}">Block</button>`, 's'));
      api.blockCustomer(who[0].customer);
      const after = render('fraud_actions', fraud, 'review_fraud');
      expect(after).not.toContain(`aria-label="Block ${who[0].customer}"`);
      expect(after).not.toContain('On the denylist');
    }
  });
});

describe('pinned widgets pack without freezing', () => {
  const w = (id: string, kind: PlannedWidget['kind']) => ({ id, title: id, kind, span: 1, variant: 'full', score: 1, reasons: [], pinned: true, primary: false }) as PlannedWidget;
  const kpis = (n: number) => Array.from({ length: n }, (_, i) => w(`k${i}`, 'kpi'));
  it.each([1, 2, 3, 4])('emits every pin exactly once in %i column(s), for 0, 1, 2 and several pins', (cols) => {
    for (const ws of [[], kpis(1), kpis(2), [...kpis(2), w('c', 'chart')], [...kpis(5), w('t', 'table'), w('c', 'chart')], kpis(9)]) {
      const out = packPinned(ws, cols);
      expect(out.map((x) => x.id).sort()).toEqual(ws.map((x) => x.id).sort());
      expect(out.every((x) => x.span >= 1 && x.span <= cols)).toBe(true);
    }
  });

  it('two pinned KPIs taken into phone view plan normally', () => {
    const learned = togglePin(togglePin(emptyLearned(), 'investigate_failures', 'kpi_revenue'), 'investigate_failures', 'kpi_volume');
    const r = detectIntent("Investigate today's failed transactions");
    const p = planLayout({ intent: 'investigate_failures', entities: r.entities, ctx: { ...DEFAULT_CONTEXT, device: 'mobile', width: 390 }, learned, now: Date.now() });
    expect(p.pinned.map((x) => x.id).sort()).toEqual(['kpi_revenue', 'kpi_volume']);
    expect(p.columns).toBe(1);
  });
});

describe('a retried payment keeps every try', () => {
  const html = (id: string) => renderToStaticMarkup(<PaymentView db={store.get()} t={txById(store.get()).get(id)!} open={noop} goIntent={noop} />);
  /** Runs a retry with Math.random fixed: 0 recovers, 0.99 fails again. */
  const retry = (id: string, roll: number) => {
    const spy = vi.spyOn(Math, 'random').mockReturnValue(roll);
    try { api.retryFailed([id]); } finally { spy.mockRestore(); }
  };
  const reopen = () => fromSnapshot(JSON.parse(JSON.stringify(toSnapshot(store.get()))));

  it('a recovered payment reads failed → retried → authorised, at the real times, and counts once in revenue', () => {
    store.reset();
    const db = store.get();
    const byCustomer = new Map<string, Transaction[]>();
    for (const t of db.transactions) byCustomer.set(t.customerId, [...(byCustomer.get(t.customerId) ?? []), t]);
    // A failed card payment on Kestrel by a customer who also made another purchase.
    const t = db.transactions.find((x) => !x.id.startsWith('TXL') && x.status === 'failed' && x.gateway === 'Kestrel' && x.method === 'Card'
      && TRANSIENT.includes(x.errorCode ?? '') && byCustomer.get(x.customerId)!.length > 1)!;
    const other = byCustomer.get(t.customerId)!.find((x) => x.id !== t.id)!;
    const revenue = summarize(db.transactions).revenue, count = db.transactions.length;

    api.reroute('Kestrel', 'Nimbus');
    retry(t.id, 0);
    const after = txById(store.get()).get(t.id)!;
    expect(after.status).toBe('success');
    expect(after.attempts).toEqual([
      { ts: t.ts, status: 'failed', errorCode: t.errorCode, gateway: 'Kestrel', latencyMs: t.latencyMs },
      { ts: after.retriedAt, status: 'success', gateway: 'Nimbus', latencyMs: expect.any(Number) },
    ]);
    expect(after.retriedAt!).toBeGreaterThan(t.ts);
    // Still one payment, at its first time and gateway: the value counts once, and the same customer's other purchase is untouched.
    expect(store.get().transactions.length).toBe(count);
    expect(summarize(store.get().transactions).revenue - revenue).toBe(t.amount);
    expect(after.ts).toBe(t.ts);
    expect(after.gateway).toBe('Kestrel');
    expect(txById(store.get()).get(other.id)).toEqual(other);

    const view = html(t.id);
    expect(view).not.toContain('Payment authorised');
    expect(view).toMatch(new RegExp(`Authorisation failed.*Kestrel → ${t.bank}.*${t.errorCode}.*Retried — authorised.*Nimbus → ${t.bank}`, 's'));

    // Save and reopen: the same tries, in the same order.
    expect(txById(reopen()).get(t.id)!.attempts).toEqual(after.attempts);
    // It left the failed list, and is one click away under "Recovered", with the error it first failed with.
    const failed = render('failed_tx', {}, 'investigate_failures');
    expect(failed).toContain('Recovered 1</button>');
    expect(failed).not.toContain(t.id);
    store.reset();
  });

  it('a live payment retried twice keeps both retries in order, through save and reopen', () => {
    store.reset();
    let now = Date.now();
    let t: Transaction | undefined;
    for (let i = 0; i < 400 && !t; i++) {
      store.tick((now += 4000));
      t = store.get().transactions.find((x) => x.id.startsWith('TXL') && x.status === 'failed');
    }
    expect(t).toBeDefined();
    retry(t!.id, 0.99);
    retry(t!.id, 0);
    const after = txById(store.get()).get(t!.id)!;
    expect(after.attempts!.map((a) => a.status)).toEqual(['failed', 'failed', 'success']);
    expect(after.attempts![1].errorCode).toBe(t!.errorCode);
    const ts = after.attempts!.map((a) => a.ts);
    expect(ts).toEqual([...ts].sort((a, b) => a - b));
    expect(html(t!.id)).toMatch(/Authorisation failed.*Retry 1 — failed again.*Retry 2 — authorised/s);
    expect(txById(reopen()).get(t!.id)!.attempts).toEqual(after.attempts);
    store.reset();
  });

  it('a snapshot saved before tries were kept shows what is known', () => {
    store.reset();
    const base = store.get().transactions.find((x) => !x.id.startsWith('TXL') && x.status === 'failed' && TRANSIENT.includes(x.errorCode ?? ''))!;
    let now = Date.now();
    let live: Transaction | undefined;
    for (let i = 0; i < 400 && !live; i++) {
      store.tick((now += 4000));
      live = store.get().transactions.find((x) => x.id.startsWith('TXL') && x.status === 'failed');
    }
    retry(base.id, 0);
    retry(live!.id, 0);
    // The old format: no tries on patched base payments or on live ones.
    const snap = toSnapshot(store.get());
    const old = { ...snap, patches: snap.patches.map((p) => p.slice(0, 4)), live: snap.live.map((a) => a.slice(0, 14)) } as typeof snap;
    const back = txById(fromSnapshot(JSON.parse(JSON.stringify(old))));
    // A seeded payment: the seed still has its first try; the retry's gateway was never recorded.
    expect(back.get(base.id)!.attempts).toEqual([
      { ts: base.ts, status: 'failed', errorCode: base.errorCode, gateway: base.gateway, latencyMs: base.latencyMs },
      { ts: txById(store.get()).get(base.id)!.retriedAt, status: 'success' },
    ]);
    // A live payment: it failed first (only failed payments are retried), but its error is gone.
    const l = back.get(live!.id)!;
    expect(l.attempts).toBeUndefined();
    expect(attemptsOf(l).map((a) => [a.status, a.errorCode])).toEqual([['failed', undefined], ['success', undefined]]);
    store.restore(old);
    expect(html(live!.id)).toMatch(/Authorisation failed.*error not recorded.*Retried — authorised/s);
    store.reset();
  });
});

describe('the dispute case panel lists only what came before the case', () => {
  const DAY = 86_400_000;
  const db0 = store.get();
  const at = (days: number) => db0.now - days * DAY;
  const dispute = (id: string, merchant: string, openedTs: number, status: Dispute['status'], dueTs = db0.now + 9 * DAY): Dispute =>
    ({ ...db0.disputes[0], id, merchant, openedTs, dueTs, status, evidence: [] });
  // The selected case is the open one due soonest.
  const selected = dispute('DSP-SEL', 'Saffron Kitchen', at(3), 'open', db0.now + 2 * DAY);
  const later = dispute('DSP-LATER', 'Saffron Kitchen', at(1), 'open');
  const sameTime = dispute('DSP-SAME', 'Saffron Kitchen', at(3), 'won');
  const bench = (disputes: Dispute[]) => {
    const props: WidgetProps = { db: { ...db0, disputes }, scope: {}, variant: 'full', intent: 'manage_disputes', entities: detectIntent('', undefined, db0.now).entities, refine: noop, completeStage: noop, goIntent: noop, widen: noop, openRecord: noop };
    const W = WIDGETS.dispute_workbench;
    const html = renderToStaticMarkup(<W {...props} />);
    const panel = html.slice(html.indexOf('id="case-DSP-SEL"'));
    return { panel, history: (panel.match(/class="history-list">(.*?)<\/ul>/)?.[1].match(/DSP-[A-Z0-9]+/g)) ?? [] };
  };

  it('same merchant, opened strictly before the case, newest first; not the case itself, a later case or another merchant', () => {
    const { panel, history } = bench([
      selected, later, sameTime,
      dispute('DSP-OLDEST', 'Saffron Kitchen', at(6), 'won'),
      dispute('DSP-EARLIER', 'Saffron Kitchen', at(4), 'lost'),
      dispute('DSP-OTHER', 'Lumen Books', at(5), 'won'),
    ]);
    expect(panel).toContain('id="case-DSP-SEL"');
    expect(history).toEqual(['DSP-EARLIER', 'DSP-OLDEST']);
    expect(panel.replace(/<[^>]+>/g, '')).toContain('Earlier at Saffron Kitchen · 1 won · 1 lost');
  });

  it('with nothing earlier, it says so', () => {
    const { panel, history } = bench([selected, later, sameTime]);
    expect(history).toEqual([]);
    expect(panel).toContain('No earlier disputes at this merchant.');
  });
});
