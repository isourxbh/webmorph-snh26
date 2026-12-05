import type { Scope } from '../data/query';
import { startOfDay, todayWindow } from '../data/generate';
import { AREA_BY_ID, CATALOG, DASHBOARD_WIDGETS, META, SUBSUMES, SUMMARY_WIDGETS, type WidgetKind } from './catalog';
import { INTENTS, PAIR_STAGES, PERIOD_STAGES, type IntentId } from './intents';
import type { Entities, Urgency } from './entities';
import { LARGE_TEXT_SCALE, type Density, type UIContext } from './context';
import type { Learned } from './adaptation';
import { FIGURE_WIDGETS, MEASURES, countFigure } from '../data/measures';

export type Variant = 'full' | 'compact' | 'text';

export interface PlannedWidget {
  id: string;
  title: string;
  kind: WidgetKind;
  span: number;
  variant: Variant;
  score: number;
  reasons: { label: string; delta: number }[];
  pinned: boolean;
  primary: boolean;
  /** Paired side by side with a neighbouring chart: takes half of the row. */
  half?: boolean;
  /** KPI cards that share a row evenly (e.g. three cards in a four-column row): fraction of the row. */
  share?: number;
  /** A subtitle of this plan's own, in place of the catalog's ("Highest first" on a ranking). */
  sub?: string;
  /** Only for widgets in the Hidden tray: who hid it, and why. */
  hiddenBy?: 'user' | 'auto';
  hiddenWhy?: string;
}

export interface PlannedStage {
  id: string;
  label: string;
  hint: string;
  actionable: boolean;
  widgets: PlannedWidget[];
}

export interface LayoutPlan {
  intent: IntentId;
  label: string;
  verb: string;
  icon: string;
  mode: 'dashboard' | 'workflow' | 'custom';
  stages: PlannedStage[];
  supporting: PlannedWidget[];
  /** Widgets you pinned or brought back for this task: placed in the main canvas, never stacked in the rail. */
  pinned: PlannedWidget[];
  tray: PlannedWidget[];
  columns: number;
  /** Visual scale: charts and gauges are drawn this much larger than their base size (Large text). */
  scale: number;
  density: Density;
  urgency: Urgency;
  navigation: 'none' | 'stepper-top' | 'stepper-bottom';
  oneStageAtATime: boolean;
  scope: Scope;
  headline: string;
  decisions: string[];
}

export interface PlanInput {
  intent: IntentId;
  entities: Entities;
  ctx: UIContext;
  learned: Learned;
  now: number;
}

const GROUP_WIDGETS = new Set(['impact_summary', 'merchant_profile', ...SUMMARY_WIDGETS]);

const ENTITY_TAGS = (e: Entities): string[] => {
  const s = e.scope, tags: string[] = [];
  if (s.methods?.length) tags.push('methods');
  if (s.regions?.length) tags.push('regions');
  if (s.merchants?.length) tags.push('merchants');
  if (s.gateways?.length) tags.push('gateway');
  if (s.statuses?.includes('failed')) tags.push('failures');
  if (e.compare) tags.push('compare');
  return tags;
};

/** Resolve the data window: explicit time from the request, else the task's sensible default. */
export function resolveScope(intent: IntentId, e: Entities, now: number): { scope: Scope; defaulted: boolean } {
  const scope = { ...e.scope };
  delete scope.timeDefault;
  if (scope.live) {
    if (scope.rolling && scope.from !== undefined && scope.to !== undefined) scope.from = now - (scope.to - scope.from);
    scope.to = now;
  }
  // Settlement batches are daily: "today" means today's batches even just after midnight.
  // Any other named day ("Tue, 1 Dec") keeps its own label.
  if (scope.day !== undefined && intent === 'reconcile_settlements') {
    const sod = startOfDay(now);
    scope.timeLabel = scope.day >= sod ? 'Today' : scope.day >= sod - 86_400_000 ? 'Yesterday' : scope.timeLabel;
  }
  const def = INTENTS[intent].defaultWindow;
  if (!e.timeExplicit && def) {
    if (def === 'today') { const w = todayWindow(now); Object.assign(scope, { from: w.from, to: w.to, timeLabel: w.label, live: true }); }
    else Object.assign(scope, { from: now - def * 3_600_000, to: now, timeLabel: def === 168 ? 'Last 7 days' : `Last ${def}h`, live: true });
    return { scope: { ...scope, timeDefault: true }, defaulted: true };
  }
  return { scope, defaulted: false };
}

function columnsFor(ctx: UIContext, mode: LayoutPlan['mode']): number {
  let c = ctx.device === 'mobile' ? 1 : ctx.device === 'tablet' ? 2 : mode === 'workflow' ? 3 : 4;
  if (ctx.a11y.largeText) c = Math.max(1, c - 1);
  return c;
}

function spanFor(kind: WidgetKind, id: string, primary: boolean, cols: number, alone: boolean): number {
  if (cols === 1) return 1;
  if (GROUP_WIDGETS.has(id) || alone) return cols;
  switch (kind) {
    case 'kpi': return 1;
    case 'table': return primary || cols <= 3 ? cols : 2;
    case 'analysis': case 'action': return primary ? cols : Math.min(2, cols);
    default: return Math.min(2, cols);
  }
}

function variantFor(kind: WidgetKind, ctx: UIContext): Variant {
  if (ctx.a11y.screenReader && (kind === 'chart' || kind === 'status')) return 'text';
  if (ctx.device === 'mobile' && kind !== 'kpi') return 'compact';
  return 'full';
}

/** Explainable relevance score for a widget given the full situation. */
export function scoreWidget(id: string, intent: IntentId, e: Entities, ctx: UIContext, learned: Learned, urgency: Urgency) {
  const m = META[id];
  const reasons: PlannedWidget['reasons'] = [];
  const add = (label: string, delta: number) => { if (delta) reasons.push({ label, delta: Math.round(delta * 10) / 10 }); };
  add('baseline importance', m.base * 10);
  if (!m.dashboard) add('task-specific widget', -6);
  const itags = INTENTS[intent].tags;
  const overlap = m.tags.filter((t) => itags.includes(t)).length;
  add(`matches task topics (${overlap})`, Math.min(18, overlap * 6));
  const etags = ENTITY_TAGS(e).filter((t) => m.tags.includes(t));
  add(`matches what you mentioned (${etags.join(', ')})`, etags.length * 5);
  const fb = learned.widgetWeights[intent]?.[id] ?? 0;
  add(fb > 0 ? 'you rated this helpful' : 'you rated this unhelpful', fb * 6);
  if (urgency && m.kind === 'action') add('urgent: actions first', 8 * urgency);
  if (urgency && m.tags.includes('trend')) add('urgent: trends de-emphasised', -4 * urgency);
  if (ctx.device === 'mobile' && (m.kind === 'chart' || m.kind === 'table')) add('small screen: heavy widget', m.kind === 'chart' ? -3 : -2);
  if (ctx.a11y.screenReader && m.kind === 'chart') add('screen-reader mode: visual chart', -3);
  const pinned = (learned.pinned[intent] ?? []).includes(id);
  if (pinned) add('pinned by you', 100);
  return { score: reasons.reduce((a, r) => a + r.delta, 0), reasons, pinned };
}

/** Urgent steps: a single number takes one column; grouped metrics (four KPIs in a strip) and everything else the row. */
const plan1 = (w: PlannedWidget, cols: number) => (w.kind === 'kpi' && !GROUP_WIDGETS.has(w.id) ? 1 : cols);
/** Under urgency a step keeps its key widget plus its first chart / status / timeline — never a long table. */
const urgentKeep = (ws: PlannedWidget[]) => [ws[0], ws.slice(1).find((w) => w.kind === 'chart' || w.kind === 'status' || w.kind === 'timeline' || w.kind === 'analysis')].filter((w): w is PlannedWidget => !!w);

/** Charts that read well at half width. */
const PAIRABLE = new Set(['method_mix', 'region_breakdown', 'error_codes', 'top_merchants', 'volume_trend', 'failure_trend', 'revenue_breakdown',
  'merchant_profile', 'merchant_activity', 'resolution', 'incident_timeline', 'related_events', 'gateway_status', 'settlement_mismatches', 'alerts_feed',
  'refund_trend', 'mismatch_trend']);

/**
 * Bento pairing: consecutive full-width charts in a stage sit side by side instead of stacking
 * into wide, mostly empty rows. In an odd run the lead chart keeps the full row.
 */
export function pairCharts(ws: PlannedWidget[], cols: number, wide = cols >= 3): { widgets: PlannedWidget[]; pairs: number } {
  if (!wide) return { widgets: ws, pairs: 0 };
  const out = ws.map((w) => ({ ...w }));
  let pairs = 0;
  for (let i = 0; i < out.length;) {
    let j = i;
    while (j < out.length && out[j].span === cols && PAIRABLE.has(out[j].id) && out[j].variant !== 'text') j++;
    if (j - i >= 2) {
      for (let k = (j - i) % 2 ? i + 1 : i; k + 1 < j; k += 2) { out[k].half = out[k + 1].half = true; pairs++; }
      i = j;
    } else i++;
  }
  return { widgets: out, pairs };
}

const auto = (w: PlannedWidget, why: string): PlannedWidget => ({ ...w, hiddenBy: 'auto', hiddenWhy: why });
const byUser = (w: PlannedWidget): PlannedWidget => ({ ...w, hiddenBy: 'user', hiddenWhy: 'You hid this for this task' });

/**
 * Packs widgets into rows with no gaps. A single-number KPI is never stretched across a row:
 * KPI-only rows share the row evenly, a lone KPI lets the next card join its row, and any
 * leftover space goes to the last non-KPI card in the row.
 */
export function fillRows(ws: PlannedWidget[], cols: number): PlannedWidget[] {
  const out = ws.map((w) => ({ ...w, span: Math.min(w.span, cols), share: undefined as number | undefined }));
  const rows: PlannedWidget[][] = [];
  let row: PlannedWidget[] = [], used = 0;
  for (const w of out) {
    if (row.length && used + w.span > cols) {
      const left = cols - used;
      if (row.length === 1 && row[0].kind === 'kpi' && w.kind !== 'kpi' && left >= 2) w.span = left;
      else { rows.push(row); row = []; used = 0; }
    }
    row.push(w);
    used += w.span;
  }
  if (row.length) rows.push(row);
  // One column (phones): consecutive single-number KPIs pair up, two to a row.
  if (cols === 1) {
    for (let i = 0; i + 1 < out.length; i++) {
      const a = out[i], b = out[i + 1];
      if (a.kind === 'kpi' && b.kind === 'kpi' && !GROUP_WIDGETS.has(a.id) && !GROUP_WIDGETS.has(b.id) && !a.share) { a.share = b.share = 0.5; i++; }
    }
    return out;
  }
  for (const r of rows) {
    const left = cols - r.reduce((x, w) => x + w.span, 0);
    if (left <= 0) continue;
    if (r.every((w) => w.kind === 'kpi')) { if (r.length > 1) r.forEach((w) => { w.share = 1 / r.length; }); }
    else [...r].reverse().find((w) => w.kind !== 'kpi')!.span += left;
  }
  return out;
}

/**
 * Lists of the same records, which never sit on one screen twice: the merchant picker and Top merchants both list
 * every merchant by net revenue; Latest activity (all merchants) and Recent transactions both list the newest payments.
 */
export function listOf(id: string, scope: Scope): string | undefined {
  if (id === 'top_merchants' || (id === 'merchant_profile' && !scope.merchants?.length)) return 'merchants';
  if (id === 'recent_tx' || (id === 'merchant_activity' && !scope.merchants?.length)) return 'payments';
  return undefined;
}

/**
 * The answer card leads when the request asked a question, unless the first widgets already show the answer as a
 * figure ("how many open disputes": the Open disputes figure, marked as the answer, not repeated in a card).
 */
function answerCard(entities: Entities, scope: Scope, first: string[]): boolean {
  if (!entities.question) return false;
  const figure = countFigure(entities.question, scope);
  return !(figure && FIGURE_WIDGETS[figure].some((id) => first.includes(id)));
}

export function planLayout({ intent, entities, ctx, learned, now }: PlanInput): LayoutPlan {
  // Two periods side by side have their own steps; the hour-by-hour chart needs two periods of the same kind.
  const pair = intent === 'compare' ? entities.periods : undefined;
  // One pair of segments ("is Kestrel healthier than Aurora?", the worst and the best) is explained by their gap,
  // not by both together.
  const cmp = intent === 'compare' && !entities.compareIssue ? entities.compare : undefined;
  const onePair = !!cmp && (cmp.rank?.ends || (cmp.values.length === 2 && !cmp.focus));
  const def = pair ? { ...INTENTS[intent], verb: 'Comparing periods', stages: PERIOD_STAGES.map((st) => ({ ...st, widgets: st.widgets.filter((w) => w !== 'period_trend' || pair[0].unit === pair[1].unit) })) }
    // Its drivers split a success-rate gap: a pair set against each other on volume or latency has no such step.
    : onePair ? { ...INTENTS[intent], stages: (cmp!.rank?.by ?? 'success') === 'success' ? PAIR_STAGES : PAIR_STAGES.slice(0, 1) } : INTENTS[intent];
  const mode: LayoutPlan['mode'] = intent === 'custom_view' ? 'custom' : def.stages.length ? 'workflow' : 'dashboard';
  const stepView = mode === 'workflow' && (ctx.device === 'mobile' || (ctx.stepView ?? 'step') === 'step');
  const urgency: Urgency = ctx.urgencyOverride ?? entities.urgency;
  const cols = columnsFor(ctx, mode);
  const hidden = new Set(learned.hidden[intent] ?? []);
  const decisions: string[] = [];
  const { scope, defaulted } = resolveScope(intent, entities, now);

  // A comparison that ranks by a measure is named by it: "Merchants by net revenue · Highest first".
  const rank = intent === 'compare' && !entities.compareIssue && !entities.periods ? entities.compare?.rank : undefined;
  const ranking = rank && { title: `${entities.compare!.dim[0].toUpperCase()}${entities.compare!.dim.slice(1)}s by ${MEASURES[rank.by].label}`, sub: rank.low ? 'Lowest first' : 'Highest first' };
  // Its trend follows the same measure ("Payment volume over time").
  const trendTitle = rank && rank.by !== 'success' && { title: `${MEASURES[rank.by].label[0].toUpperCase()}${MEASURES[rank.by].label.slice(1)} over time` };
  const make = (id: string, primary: boolean, alone: boolean): PlannedWidget => {
    const m = META[id];
    const s = scoreWidget(id, intent, entities, ctx, learned, urgency);
    return { id, title: m.title, kind: m.kind, span: spanFor(m.kind, id, primary, cols, alone), variant: variantFor(m.kind, ctx), primary, ...s, ...(id === 'comparison' && ranking ? ranking : {}), ...(id === 'compare_trend' && trendTitle ? trendTitle : {}) };
  };

  const early = scope.timeLabel === 'Last 24h' && now - startOfDay(now) < 6 * 3_600_000 ? ' (before 6 AM “today” includes last night)' : '';
  if (scope.timeLabel) decisions.push(defaulted ? `${scope.timeLabel} — the usual period for this task${early}` : `${scope.timeLabel}, as you asked${early}`);
  const named = entities.mentions.filter((m) => m.key !== 'timeLabel' && m.key !== 'urgency' && m.key !== 'focus').map((m) => m.label);
  if (named.length) decisions.push(`Only ${named.join(', ')}`);

  let stages: PlannedStage[] = [];
  let supporting: PlannedWidget[] = [];
  let pinned: PlannedWidget[] = [];
  const tray: PlannedWidget[] = [];

  if (mode === 'custom') {
    stages = planCustom(entities, cols, hidden, make, tray, decisions);
  } else if (mode === 'dashboard') {
    const ids = DASHBOARD_WIDGETS.filter((id) => !hidden.has(id));
    const scored = ids.map((id) => make(id, false, false));
    const lead = answerCard(entities, scope, ids) ? [{ ...make('answer', true, true), reasons: [{ label: 'answers your question', delta: 50 }] }] : [];
    // Pinned first, KPI strip next, then everything else by learned relevance.
    scored.sort((a, b) => Number(b.pinned) - Number(a.pinned) || Number(b.kind === 'kpi') - Number(a.kind === 'kpi') || b.score - a.score);
    if (urgency === 2) {
      const keep = scored.filter((w) => w.kind === 'kpi' || w.kind === 'status' || META[w.id].tags.includes('health') || ['alerts_feed', 'gateway_status', 'failure_trend'].includes(w.id));
      scored.filter((w) => !keep.includes(w)).forEach((w) => tray.push(auto(w, 'Trimmed: urgent request shows health-critical widgets only')));
      stages = [{ id: 'all', label: 'Now', hint: '', actionable: false, widgets: fillRows([...lead, ...keep], cols) }];
      decisions.push(`Urgent: only the ${keep.length} health widgets`);
    } else {
      stages = [{ id: 'all', label: 'Dashboard', hint: '', actionable: false, widgets: fillRows([...lead, ...scored], cols) }];
      decisions.push(`The standard ${scored.length}-widget dashboard, ordered by your feedback`);
    }
  } else {
    // A widget that would only repeat the view is left out: the "mix" of the single method or region you filtered
    // to, or the breakdown the comparison itself is already split by (its table shows every value).
    const cmp = intent === 'compare' && !entities.compareIssue ? entities.compare : undefined;
    const SPLITS: Record<string, string> = { method: 'method_mix', region: 'region_breakdown', gateway: 'gateway_status', merchant: 'top_merchants' };
    const redundant = (id: string): string | undefined => {
      if (id === 'method_mix' && scope.methods?.length === 1) return `Only ${scope.methods[0]} payments in this view`;
      if (id === 'region_breakdown' && scope.regions?.length === 1) return `Only the ${scope.regions[0]} region in this view`;
      if (cmp && SPLITS[cmp.dim] === id && (cmp.dim !== 'merchant' || cmp.focus || cmp.values.length > 2)) return `The comparison already shows every ${cmp.dim}`;
      return undefined;
    };
    // "Card vs Card" / "Card vs Cash": nothing to explain yet, so no Drivers step until a valid pair is chosen.
    const waiting = intent === 'compare' && !!entities.compareIssue;
    if (waiting) {
      def.stages.filter((st) => st.id === 'drivers').flatMap((st) => st.widgets).forEach((id) => tray.push(auto(make(id, false, false), 'Shown once two valid values are compared')));
      decisions.push('Drivers wait for a valid comparison');
    }
    stages = def.stages.filter((st) => !(waiting && st.id === 'drivers')).map((st) => {
      let visible = st.widgets.filter((id) => !hidden.has(id) || st.widgets.length === 1);
      st.widgets.filter((id) => !visible.includes(id)).forEach((id) => tray.push(byUser(make(id, false, false))));
      const repeats = visible.filter((id) => redundant(id));
      if (repeats.length && repeats.length < visible.length) {
        repeats.forEach((id) => tray.push(auto(make(id, false, false), redundant(id)!)));
        visible = visible.filter((id) => !repeats.includes(id));
      }
      // Keep authored order, but strong feedback can reorder within a stage.
      const ordered = visible
        .map((id, i) => ({ id, k: 100 - i * 5 + (learned.widgetWeights[intent]?.[id] ?? 0) * 6 }))
        .sort((a, b) => b.k - a.k)
        .map((x) => x.id);
      return {
        id: st.id, label: st.label, hint: st.hint, actionable: !!st.actionable,
        widgets: fillRows(ordered.map((id, i) => {
          const w = make(id, i === 0, ordered.length === 1);
          return { ...w, score: w.score + 40, reasons: [{ label: `required by step “${st.label}”`, delta: 40 }, ...w.reasons] };
        }), cols),
      };
    });
    decisions.push(`${stages.length} steps: ${stages.map((s) => s.label).join(' → ')}`);
    if (stages.length && answerCard(entities, scope, stages[0].widgets.map((w) => w.id))) {
      const a = make('answer', true, true);
      stages[0] = { ...stages[0], widgets: fillRows([{ ...a, score: a.score + 50, reasons: [{ label: 'answers your question', delta: 50 }, ...a.reasons] }, ...stages[0].widgets], cols) };
      decisions.push('The answer first, the evidence under it');
    }

    if (urgency === 2) {
      const act = stages.filter((s) => s.actionable);
      const rest = stages.filter((s) => !s.actionable).map((s) => {
        const keep = urgentKeep(s.widgets);
        s.widgets.filter((w) => !keep.includes(w)).forEach((w) => tray.push(auto(w, 'Urgent: each step keeps its two most useful widgets')));
        return { ...s, widgets: fillRows(keep.map((w) => ({ ...w, span: plan1(w, cols) })), cols) };
      });
      stages = [...act.map((s) => ({ ...s, label: `Act now · ${s.label}` })), ...rest];
      decisions.push('Urgent: the action step comes first; other steps keep their two most useful widgets');
    }

    // Single KPIs a summary strip already shows are skipped, unless you pinned or brought them back.
    const pinnedIds = new Set(learned.pinned[intent] ?? []);
    // A widget also covers the single figures it already shows. Gateway health, narrowed to one gateway, shows that
    // gateway's latency and success, which is all the latency / success tiles would say.
    const figure = countFigure(entities.question, scope);
    const covers = (id: string) => [...(SUBSUMES[id] ?? []), ...(id === 'gateway_status' && scope.gateways?.length === 1 ? ['kpi_latency', 'kpi_success'] : []),
      ...(id === 'answer' && figure ? FIGURE_WIDGETS[figure] : [])];
    const inStages = new Set(stages.flatMap((s) => s.widgets.flatMap((w) => [w.id, ...covers(w.id).filter((id) => !pinnedIds.has(id))])));
    // A list the steps already show (the same records, the same order) is not offered again beside them.
    const listed = new Map(stages.flatMap((st) => st.widgets.map((w) => [listOf(w.id, scope), w.title] as const)).filter(([k]) => !!k));
    const sameList = (id: string) => { const k = listOf(id, scope); return k && listed.has(k) ? `${listed.get(k)} already lists these ${k}` : undefined; };
    const candidates = CATALOG.filter((w) => w.id !== 'answer' && !inStages.has(w.id) && !tray.some((t) => t.id === w.id) && !def.stages.some((s) => s.widgets.includes(w.id)))
      .filter((w) => {
        const why = !pinnedIds.has(w.id) && (redundant(w.id) || sameList(w.id));
        if (why) tray.push(auto(make(w.id, false, false), why));
        return !why;
      })
      .map((w) => make(w.id, false, false))
      .filter((w) => !hidden.has(w.id))
      .sort((a, b) => b.score - a.score);
    const deviceCap = ctx.device === 'desktop' ? 5 : ctx.device === 'tablet' ? 3 : 0;
    let cap = learned.supportCap[intent] ?? deviceCap;
    // (Step view no longer caps the rail at three: each step fills the screen, and the canvas trims the rail to
    // the cards that fit beside it, the rest one click away.)
    if (ctx.device === 'mobile') cap = 0;
    if (ctx.a11y.largeText) cap = Math.max(0, cap - 1);
    if (urgency === 2) cap = 0; else if (urgency === 1) cap = Math.min(cap, 2);
    pinned = packPinned(candidates.filter((w) => w.pinned).map((w) => ({ ...w, variant: variantFor(w.kind, ctx) })), cols);
    supporting = candidates.filter((w) => !w.pinned && w.score > 8).slice(0, cap);
    const why = cap === 0
      ? (ctx.device === 'mobile' ? 'No side panel on a small screen' : urgency === 2 ? 'Side panel removed for an urgent request' : 'Side panel turned off by your feedback')
      : `Not needed by any step; ranked below the ${supporting.length} supporting widgets`;
    candidates.filter((w) => !supporting.includes(w) && !w.pinned).forEach((w) => tray.push(auto(w, why)));
    if (pinned.length) decisions.push(`Your ${pinned.length} pinned widget${pinned.length > 1 ? 's sit' : ' sits'} under the step`);
    stages.flatMap((st) => st.widgets.flatMap((w) => covers(w.id)))
      .filter((id) => META[id] && !pinnedIds.has(id) && !tray.some((t) => t.id === id) && !stages.some((st) => st.widgets.some((w) => w.id === id)))
      .forEach((id) => tray.push(auto(make(id, false, false), 'Already part of a widget in this step')));
    decisions.push(supporting.length
      ? `${supporting.length} side widgets; ${tray.length} more in Hidden`
      : `No side widgets (${ctx.device === 'mobile' ? 'phone' : urgency ? 'urgent' : 'your preference'}); ${tray.length} in Hidden`);
  }
  for (const id of hidden) if (!tray.some((t) => t.id === id) && META[id]) tray.push(byUser(make(id, false, false)));

  // Bento pairing for workflow stages on wide layouts.
  if (mode === 'workflow') {
    let pairs = 0;
    // Whether the screen is wide enough to pair comes from the device, not from Large text's column count: with
    // Large text a desktop still pairs charts, so they keep their height instead of stacking.
    const wide = columnsFor({ ...ctx, a11y: { ...ctx.a11y, largeText: false } }, mode) >= 3;
    stages = stages.map((st) => { const r = pairCharts(st.widgets, cols, wide); pairs += r.pairs; return { ...st, widgets: r.widgets }; });
    if (pairs) decisions.push(`${pairs === 1 ? 'One pair' : `${pairs} pairs`} of widgets side by side`);
  }

  let density: Density = def.density;
  if (urgency === 2 || ctx.a11y.largeText) density = 'spacious';
  else if (ctx.device === 'mobile' && density === 'compact') density = 'comfortable';
  if (ctx.densityOverride) density = ctx.densityOverride;
  if (density !== def.density) decisions.push(`${density[0].toUpperCase() + density.slice(1)} density${ctx.densityOverride ? ' (your choice)' : urgency === 2 ? ' (urgent)' : ctx.a11y.largeText ? ' (large text)' : ' (touch)'}`);

  const navigation: LayoutPlan['navigation'] = mode !== 'workflow' ? 'none' : ctx.device === 'mobile' ? 'stepper-bottom' : 'stepper-top';
  const oneStageAtATime = stepView;
  if (oneStageAtATime) decisions.push(ctx.device === 'mobile' ? 'Phone: one step at a time, navigation at the bottom' : 'One step at a time (All steps shows everything)');
  if (ctx.a11y.screenReader) decisions.push('Screen reader: charts shown as tables');
  if (ctx.a11y.largeText) decisions.push(`Large text: ${cols} column${cols > 1 ? 's' : ''}, charts and gauges ${Math.round((LARGE_TEXT_SCALE - 1) * 100)}% larger`);
  const pinnedCount = (learned.pinned[intent] ?? []).length;
  if (pinnedCount || hidden.size) decisions.push(`Your preferences: ${pinnedCount} pinned, ${hidden.size} hidden`);

  const headline = [def.verb, scope.timeLabel, mode === 'workflow' ? `${stages.length} steps` : `${stages[0].widgets.length} widgets`]
    .filter(Boolean).join(' · ');

  return {
    intent, label: def.label, verb: def.verb, icon: def.icon, mode, stages, supporting, pinned, tray,
    columns: cols, scale: ctx.a11y.largeText ? LARGE_TEXT_SCALE : 1, density, urgency, navigation, oneStageAtATime, scope, headline, decisions,
  };
}

/**
 * Custom workspace: scores every widget in the catalog against the topics and words in the request
 * (plus the usual entity/feedback terms), keeps the 4–8 best and packs them into a bento grid.
 */
function planCustom(entities: Entities, cols: number, hidden: Set<string>, make: (id: string, primary: boolean, alone: boolean) => PlannedWidget,
  tray: PlannedWidget[], decisions: string[]): PlannedStage[] {
  const focus = entities.focus ?? { areas: [], terms: [] };
  const areas = focus.areas.map((id) => AREA_BY_ID[id]).filter(Boolean);
  const asked = new Map<string, { label: string; primary: boolean }>();
  areas.forEach((a) => a.widgets.forEach((id, i) => { if (!asked.has(id)) asked.set(id, { label: a.label, primary: i === 0 }); }));
  const families = new Set(areas.map((a) => a.family));

  const pool = CATALOG.filter((m) => (m.dashboard || asked.has(m.id)) && !SUMMARY_WIDGETS.has(m.id) && !hidden.has(m.id));
  const scored = pool.map((m) => {
    const w = make(m.id, false, false);
    const extra: PlannedWidget['reasons'] = [];
    const a = asked.get(m.id);
    if (a) extra.push({ label: `you asked for “${a.label.toLowerCase()}”`, delta: a.primary ? 30 : 18 });
    const words = m.title.toLowerCase().split(/[^a-z]+/).filter((x) => x.length >= 4);
    const hits = focus.terms.filter((t) => words.some((x) => x.startsWith(t) || t.startsWith(x))).length;
    if (hits) extra.push({ label: `title matches your words (${hits})`, delta: hits * 6 });
    const related = m.tags.filter((t) => families.has(t)).length;
    if (related && !a) extra.push({ label: 'related to what you asked', delta: related * 3 });
    return { ...w, score: w.score + extra.reduce((x, r) => x + r.delta, 0), reasons: [...extra, ...w.reasons] };
  }).sort((x, y) => y.score - x.score);

  const pick: PlannedWidget[] = [];
  for (const w of scored) if (asked.get(w.id)?.primary) pick.push(w);
  for (const w of scored) if (!pick.includes(w) && asked.has(w.id) && pick.length < 8) pick.push(w);
  for (const w of scored) if (!pick.includes(w) && pick.length < 4) pick.push(w);

  const kpis = pick.filter((w) => w.kind === 'kpi');
  const others = pick.filter((w) => w.kind !== 'kpi')
    .sort((x, y) => Number(!!asked.get(y.id)?.primary) - Number(!!asked.get(x.id)?.primary) || y.score - x.score);
  const ordered = [...kpis, ...others].map((w) => ({ ...w, span: w.kind === 'kpi' ? 1 : Math.min(2, cols) }));
  scored.filter((w) => !pick.includes(w)).forEach((w) => tray.push(auto(w, 'Not part of the workspace you asked for')));

  decisions.push(areas.length ? `Your custom workspace: ${areas.map((a) => a.label).join(', ')}` : 'Your custom workspace: the closest matches');
  decisions.push(`The ${pick.length} best of ${CATALOG.length} widgets for your words and filters`);
  return [{ id: 'custom', label: 'Workspace', hint: '', actionable: false, widgets: fillRows(ordered, cols) }];
}

/**
 * Packs widgets you brought back: KPIs share rows (up to four, never leaving one alone), a lone KPI
 * sits beside the first other card instead of stretching, and the rest pair up in halves (an odd one
 * out takes the full row). One column has nothing to pack: every pin is emitted once, full width.
 */
export function packPinned(ws: PlannedWidget[], cols: number): PlannedWidget[] {
  const kpis = ws.filter((w) => w.kind === 'kpi'), rest = ws.filter((w) => w.kind !== 'kpi');
  if (cols <= 1) return [...kpis, ...rest].map((w) => ({ ...w, span: 1, half: false, share: undefined }));
  const out: PlannedWidget[] = [];
  const per = 4;
  let i = 0;
  while (kpis.length - i >= 2) {
    const left = kpis.length - i;
    // Five left → 3 + 2 (never a lone KPI); otherwise up to four per row. Always ≥ 2, so the loop advances.
    const n = left === per + 1 ? per - 1 : Math.min(per, left);
    const chunk = kpis.slice(i, i + n);
    chunk.forEach((w) => out.push({ ...w, span: 1, half: false, share: 1 / chunk.length }));
    i += n;
  }
  if (i < kpis.length) {
    out.push({ ...kpis[i], span: 1, half: false, share: undefined });
    const partner = rest.shift();
    if (partner) out.push({ ...partner, span: Math.max(1, cols - 1), half: false });
  }
  rest.forEach((w, j) => out.push({ ...w, span: cols, half: cols >= 3 && !(rest.length % 2 === 1 && j === rest.length - 1), share: undefined }));
  return out;
}
