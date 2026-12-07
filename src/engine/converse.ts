import { BANKS, GATEWAYS, HISTORY_DAYS, MERCHANTS, METHODS, REGIONS, historyStart } from '../data/generate';
import { LOCALE, amountWords, dateOf, maxLabel, minLabel, valueLabel } from '../data/query';
import type { FilterKey, Scope } from '../data/query';
import { AREA_BY_ID } from './catalog';
import { detectIntent, type IntentResult } from './detect';
import { HEALTH, extractEntities, futureTime, measureIn, namedMeasure, parseTime, periodWords, type CompareDim, type Entities } from './entities';
import { MEASURES } from '../data/measures';
import { before, pairScope, periodLabel, periodStart, samePeriod, type Period } from '../data/periods';
import { INTENTS, type IntentId } from './intents';
import { resolveScope } from './planner';
import { knownWord, repairQuery } from './spell';
import { levenshtein, matchRoot, normalise } from './text';
import type { Learned } from './adaptation';

/**
 * The command bar as a conversation. Every request is read against the view on screen:
 *  - a follow-up ("what about yesterday?", "only for Meridian Bank", "without Kestrel", "and UPI too") changes
 *    only what it names and keeps the rest of the investigation;
 *  - a request with a task of its own ("show open chargebacks") starts fresh;
 *  - when two readings are both plausible, it asks one focused question (with the two readings as answers);
 *  - when the data cannot answer (a metric, split or period it doesn't have, a name it doesn't know, the future),
 *    it says exactly what is missing and offers the closest requests that work, instead of unrelated metrics.
 * The page below stays as it was until a request is applied.
 */

/** What the page shows now: the context a follow-up builds on. */
export interface View { intent: IntentId; entities: Entities; query: string; result?: IntentResult | null }

/** One answer to a question (or a way forward from a request that can't run): applied as is when picked. */
export interface Choice { label: string; query: string; intent: IntentId; entities: Entities }

export type Turn =
  /** `answer`: the text answered the question on screen, as picking that choice would. */
  | { kind: 'apply'; result: IntentResult & { intent: IntentId }; answer?: Choice }
  /** Not sure which task: the task picker (and the answer is learned). */
  | { kind: 'clarify'; result: IntentResult }
  /** Two (or a few) readings are plausible: one focused question. */
  | { kind: 'ask'; question: string; note?: string; choices: Choice[]; result: IntentResult }
  /** The data can't answer this as asked: what's missing, and what can be shown instead. */
  | { kind: 'unsupported'; message: string; note?: string; choices: Choice[]; result: IntentResult };

type ListKey = 'methods' | 'regions' | 'statuses' | 'refundStates' | 'gateways' | 'banks' | 'merchants';
const LIST_KEYS: ListKey[] = ['methods', 'regions', 'statuses', 'refundStates', 'gateways', 'banks', 'merchants'];
const KEY_OF: Record<CompareDim, ListKey> = { method: 'methods', merchant: 'merchants', gateway: 'gateways', region: 'regions', bank: 'banks' };
const DIM_OF: Partial<Record<ListKey, CompareDim>> = { methods: 'method', merchants: 'merchant', gateways: 'gateway', regions: 'region', banks: 'bank' };
const ALL: Record<ListKey, readonly string[]> = { methods: METHODS, regions: REGIONS, statuses: ['success', 'failed', 'pending', 'refunded'], refundStates: ['processed', 'rejected'], gateways: GATEWAYS, banks: BANKS, merchants: MERCHANTS };
const KIND_LABEL: Record<CompareDim, [string, string]> = { method: ['payment method', 'payment methods'], merchant: ['merchant', 'merchants'], gateway: ['gateway', 'gateways'], region: ['region', 'regions'], bank: ['bank', 'banks'] };

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
/** A value as its chip reads ("Nimbus gateway", "North region", "Failed"). */
const labelOf = (k: ListKey, v: string) => (k === 'gateways' ? `${v} gateway` : k === 'regions' ? `${v} region` : k === 'statuses' || k === 'refundStates' ? cap(v) : v);

/** Chips for a scope, in the order a request's own chips come: period, methods, regions, statuses, gateways, banks, merchants, amounts, urgency. */
export function mentionsFor(e: Entities): Entities['mentions'] {
  const s = e.scope;
  const out: Entities['mentions'] = [];
  if (e.timeExplicit && s.timeLabel) out.push({ key: 'timeLabel', label: s.timeLabel });
  // An exclusion shows what was left out ("Not Kestrel gateway"), never the list of everything else.
  const list = (k: FilterKey) => s.exclude?.[k]?.length
    ? s.exclude[k]!.forEach((v) => out.push({ key: k, label: `Not ${valueLabel(k, v)}`, value: v, not: true }))
    : (s[k] as string[] | undefined)?.forEach((v) => out.push({ key: k, label: valueLabel(k, v), value: v }));
  list('methods');
  list('regions');
  s.statuses?.forEach((x) => out.push({ key: 'statuses', label: cap(x), value: x }));
  s.refundStates?.forEach((x) => out.push({ key: 'refundStates', label: cap(x), value: x }));
  list('gateways');
  list('banks');
  list('merchants');
  if (s.minAmount !== undefined) out.push({ key: 'minAmount', label: minLabel(s) });
  if (s.maxAmount !== undefined) out.push({ key: 'maxAmount', label: maxLabel(s) });
  if (e.urgency) out.push({ key: 'urgency', label: e.urgency === 2 ? 'Urgent' : 'Time-sensitive' });
  e.focus?.areas.forEach((id) => AREA_BY_ID[id] && e.mentions.some((m) => m.key === 'focus' && m.value === id) && out.push({ key: 'focus', label: AREA_BY_ID[id].label, value: id }));
  return out;
}

/** Entities with a scope / comparison changed, chips rebuilt to match. */
function edit(e: Entities, patch: Partial<Scope>, more: Partial<Entities> = {}): Entities {
  const scope = { ...e.scope, ...patch };
  // A list set or cleared here is no longer an exclusion; a bound set or cleared here drops its old strictness.
  const touched = Object.keys(patch).filter((k) => e.scope.exclude && k in e.scope.exclude);
  if (touched.length) {
    const ex = { ...scope.exclude };
    touched.forEach((k) => delete ex[k as FilterKey]);
    scope.exclude = Object.keys(ex).length ? ex : undefined;
  }
  if ('minAmount' in patch && !('minExclusive' in patch)) delete scope.minExclusive;
  if ('maxAmount' in patch && !('maxExclusive' in patch)) delete scope.maxExclusive;
  for (const k of Object.keys(scope) as (keyof Scope)[]) if (scope[k] === undefined || (Array.isArray(scope[k]) && !(scope[k] as unknown[]).length)) delete scope[k];
  const next: Entities = { ...e, scope, ...more };
  return { ...next, mentions: mentionsFor(next) };
}

/** The window a view shows, named (its own period, or the task's default). */
const periodOf = (v: View, now: number) => v.entities.scope.timeLabel ?? resolveScope(v.intent, v.entities, now).scope.timeLabel ?? 'all dates';

const choice = (label: string, query: string, intent: IntentId, entities: Entities): Choice => ({ label, query, intent, entities });
/** A request as typed, resolved on its own (for choices that restate a whole request). */
function fresh(query: string, now: number, label = query): Choice | undefined {
  const r = detectIntent(query, undefined, now);
  return r.intent && !r.needsClarification ? choice(label, query, r.intent, r.entities) : undefined;
}
function withPeriod(e: Entities, words: string, now: number): Entities {
  const t = parseTime(words, now);
  if (!t) return e;
  const time: Partial<Scope> = { from: t.from, to: t.to, timeLabel: t.label, live: t.live, rolling: t.rolling, day: t.day };
  return edit(e, time, { timeExplicit: true });
}
const without = (e: Entities, keys: (keyof Scope)[]) => edit(e, Object.fromEntries(keys.map((k) => [k, undefined])) as Partial<Scope>);

// ---------------------------------------------------------------- follow-ups

/** Clearly continuing the conversation: may carry the view over into another task ("what about refunds?"). */
const STRONG = /^(?:(?:and|so|ok|okay|now|then|but|also|plus|right)\s+)*(?:what|how)\s+about\b|^(?:and|also|plus|same|now|then|ok|okay)\b|\b(?:instead|as well|too|the same|same thing|same for|same but|same again)\b/;
/** Refining the view: only ever changes filters of the task on screen. */
const WEAK = /^(?:but\s+)?(?:only|just|except|excluding|exclude|without|not|for|on|in|via|through|from|since|over|during|at|with|by|between|before|after|until|till|drop|remove|add|include|narrow|filter|switch|change|make it|limit|keep|ignore|skip|leave out)\b/;
/** Values to take away from the view ("without Kestrel", "except UPI and wallet"). */
const REMOVAL = /\b(?:without|except|excluding|exclude|minus|drop|remove|leave out|other than|apart from|but not|not|ignore|skip)\s+(.+?)(?=$|[,;]|\b(?:but|only|just)\b)/g;
/** Values to add to what the view has ("UPI too", "also Nimbus", "add wallet"). */
const ADDING = /\b(?:also|too|as well|plus|add|include|including|along with)\b/;
/** A filter dropped: "all banks", "any gateway", "every method", "any time". */
const WIDEN: [RegExp, (keyof Scope)[]][] = [
  [/\b(?:all|any|every|each|across)\s+(?:the\s+)?(?:payment\s+)?methods?\b/, ['methods']], [/\b(?:all|any|every|each|across)\s+(?:the\s+)?gateways?\b/, ['gateways']],
  [/\b(?:all|any|every|each|across)\s+(?:the\s+)?banks?\b/, ['banks']], [/\b(?:all|any|every|each|across)\s+(?:the\s+)?merchants?\b/, ['merchants']],
  [/\b(?:all|any|every|each|across)\s+(?:the\s+)?regions?\b/, ['regions']], [/\b(?:all|any|every)\s+(?:payment\s+)?(?:status(?:es)?|outcomes?)\b/, ['statuses']],
  [/\b(?:any ?time|all ?time|all dates|every date|whole period|full period|all days)\b/, ['from', 'to', 'timeLabel', 'live', 'rolling', 'day']],
  [/\b(?:any|all) amounts?\b/, ['minAmount', 'maxAmount']],
];
/** Nothing but a filter dropped: "any gateway", "ok, all banks again". */
const WIDEN_ONLY = /^(?:(?:ok|okay|and|now|then|so|but|right|actually)\s+)*(?:for\s+|across\s+|on\s+|in\s+)?(?:all|any|every|each|across)\s+(?:the\s+)?(?:payment\s+)?(?:gateways?|banks?|methods?|merchants?|regions?|amounts?|status(?:es)?|outcomes?)(?:\s+(?:please|instead|again|too))*$/;
/** "The day before", "the previous week", "the day after": the view's window, moved. */
const SHIFT = /\b(?:the\s+)?(day|week)\s+(before|after)(?:\s+that)?\b|\bprevious\s+(day|week)\b/;
const SHOW = /^(?:please\s+)?(?:show|list|display|give|open|view|see|find|get|pull|bring|load|start|go to)\b/;
/** A measure on its own: "by success rate", "rank them by latency", "and what about by failures". */
const BY_MEASURE = /^(?:(?:and|now|then|ok|okay|so|but|instead|what about|how about)\s+)*(?:(?:rank|sort|order)(?:ed)?\s+(?:it\s+|them\s+|these\s+)?)?(?:by|on)\s+\S/;
/** Openings of a request in its own right: a task verb or a question. */
const ASKING = /^(?:please\s+)?(?:investigate|reconcile|analy[sz]e|process|review|check|handle|debug|monitor|track|explain|compare|rank|why|what|which|who|when|where|is|are|was|were|any|can|could|did|do|does|how)\b/;

interface Delta { removed: Partial<Record<ListKey, string[]>>; widen: (keyof Scope)[]; shift?: { unit: 'day' | 'week'; dir: -1 | 1 }; adding: boolean; areasOut: string[] }

function readDelta(n: string, now: number): Delta {
  const removed: Delta['removed'] = {};
  const areasOut: string[] = [];
  for (const m of n.matchAll(REMOVAL)) {
    const e = extractEntities(m[1], now);
    for (const k of LIST_KEYS) if (e.scope[k]?.length) removed[k] = [...(removed[k] ?? []), ...(e.scope[k] as string[])];
    areasOut.push(...(e.focus?.areas ?? []));
  }
  const widen = WIDEN.filter(([re]) => re.test(n)).flatMap(([, keys]) => keys);
  const s = n.match(SHIFT);
  const shift = s ? { unit: (s[1] ?? s[3]) as 'day' | 'week', dir: (s[2] === 'after' ? 1 : -1) as -1 | 1 } : undefined;
  return { removed, widen, shift, adding: ADDING.test(n), areasOut };
}

const hasScope = (e: Entities) => e.timeExplicit || LIST_KEYS.some((k) => e.scope[k]?.length) || e.scope.minAmount !== undefined || e.scope.maxAmount !== undefined || !!e.compare;
const hasDelta = (e: Entities, d: Delta) => hasScope(e) || !!e.urgency || Object.keys(d.removed).length > 0 || d.widen.length > 0 || !!d.shift || d.areasOut.length > 0;

/** Is this request a follow-up to the view, and may it change the task? */
function followUpKind(n: string, r: IntentResult, prev: View | null, d: Delta): 'refine' | 'switch' | 'fragment' | null {
  if (!prev || !prev.query.trim()) return null;
  const strong = STRONG.test(n), weak = WEAK.test(n);
  const delta = hasDelta(r.entities, d);
  // "Any gateway", "all banks": a filter dropped from this view, not a request for the gateway (or bank) page.
  if (d.widen.length && WIDEN_ONLY.test(n)) return 'refine';
  // "By success rate", "rank them by latency", "what about by failures?" during a comparison: what it ranks by.
  if (prev.intent === 'compare' && prev.entities.compare && !prev.entities.periods && BY_MEASURE.test(n) && measureIn(n)) return 'refine';
  const other = r.task && r.task.intent !== prev.intent ? r.task.intent : undefined;
  // In a custom workspace, naming a topic with "also" / "add" / "without" changes its topics, not the task.
  if (other && prev.intent === 'custom_view' && (ADDING.test(n) || d.areasOut.length) && (r.entities.focus?.areas.length || d.areasOut.length)) return 'refine';
  if (r.entities.question && r.intent !== prev.intent) return null;
  if (other) return strong && (delta || !!r.task) ? 'switch' : null;
  // "How is X doing?" asks its own question, unless it is "how about X".
  if (HEALTH.test(n) && !strong && !/\b(?:what|how)\s+about\b/.test(n)) return null;
  if (!delta) return null;
  if (strong || weak) return 'refine';
  // A bare fragment ("yesterday?", "Meridian Bank", "UPI only", "card vs upi" during a comparison) refines the view;
  // a sentence that opens with a command or a question ("show…", "investigate…", "why…") is a new request.
  const short = n.split(' ').filter(Boolean).length <= 6;
  // The same task restated ("URGENT: card payments failing on Kestrel!") starts fresh; only a bare comparison
  // ("card vs upi") during a comparison reorders it in place.
  if (r.entities.urgency || r.entities.question || r.entities.periods || ASKING.test(n)) return null;
  if (r.task) return short && !SHOW.test(n) && r.task.intent === 'compare' && prev.intent === 'compare' ? 'fragment' : null;
  // Even weak evidence for another task should get its own reading or clarification.
  if (r.weakTask && r.weakTask !== prev.intent) return null;
  return short && !SHOW.test(n) && !unknownWords(n).length ? 'fragment' : null;
}

/** The view, changed by a follow-up: what it names is replaced (or added / removed), everything else is kept. */
function merge(prev: View, r: IntentResult, d: Delta, kind: 'refine' | 'switch' | 'fragment', now: number): { intent: IntentId; entities: Entities; changed: string[]; kept: string[] } {
  const p = prev.entities, n = r.entities;
  const scope: Scope = { ...p.scope };
  const changed: string[] = [];
  const keptKeys = new Set<string>();
  let intent: IntentId = kind === 'switch' && r.intent ? r.intent : prev.intent;
  if (kind === 'switch' && r.task && r.intent === 'overview') intent = r.task.intent;
  let compare = p.compare;
  let timeExplicit = p.timeExplicit;
  // An exclusion in the follow-up ("except Kestrel") takes values away; it names none to filter to.
  const outOf = (k: ListKey) => [...new Set([...(d.removed[k] ?? []), ...(DIM_OF[k] ? n.scope.exclude?.[k as FilterKey] ?? [] : [])])];
  const named = (k: ListKey) => (DIM_OF[k] && n.scope.exclude?.[k as FilterKey] ? [] : (n.scope[k] as string[] | undefined) ?? []).filter((v) => !outOf(k).includes(v));
  const exclude: Partial<Record<FilterKey, string[]>> = { ...p.scope.exclude };

  // Lists: replaced by what is named, added to ("too", "also"), or taken away from ("without").
  for (const k of LIST_KEYS) {
    const before = (scope[k] as string[] | undefined) ?? [];
    let after = before;
    if (d.widen.includes(k)) after = [];
    const rem = outOf(k);
    // "Without Kestrel" on a Kestrel-only view means every other gateway, not no filter at all.
    // Taken from every value (no filter, an exclusion, or the only value named): an exclusion, named by what is out.
    let fromAll = false;
    if (rem.length) {
      fromAll = !after.length || !!p.scope.exclude?.[k as FilterKey];
      after = (after.length ? after : [...ALL[k]]).filter((v) => !rem.includes(v));
      if (!after.length) { after = ALL[k].filter((v) => !rem.includes(v)); fromAll = true; }
    }
    const said = named(k);
    // A value of the dimension being compared joins (or replaces) the comparison instead of filtering it.
    const dim = DIM_OF[k];
    if (said.length && compare && dim === compare.dim && intent === 'compare') {
      if (compare.focus) compare = { dim, values: [said[0], ...ALL[k].filter((v) => v !== said[0])], focus: said[0] };
      else if (said.length >= 2 && !d.adding) compare = { dim, values: n.compare?.dim === dim ? n.compare.values : said };
      else compare = { dim, values: [...new Set(d.adding || /^(?:and|what about|how about)\b/.test(normalise(r.query)) ? [...compare.values, ...said] : said)] };
      after = compare.focus ? [compare.focus] : compare.values;
    } else if (said.length) after = d.adding ? [...new Set([...after, ...said])] : said;
    if (compare && dim === compare.dim && rem.length) {
      const values = compare.values.filter((v) => !rem.includes(v));
      compare = values.length >= 2 ? { ...compare, values } : values.length === 1 ? { dim: compare.dim, values: [values[0], ...ALL[k].filter((v) => v !== values[0])], focus: values[0] } : undefined;
    }
    const same = after.length === before.length && after.every((v) => before.includes(v));
    if (!same) {
      const L = (vs: string[]) => vs.map((v) => labelOf(k, v)).join(', ');
      if (rem.length && !said.length) changed.push(`without ${L(rem)}`);
      else if (!before.length) changed.push(L(after));
      else if (!after.length) changed.push(`every ${k === 'statuses' ? 'status' : k === 'refundStates' ? 'refund status' : KIND_LABEL[DIM_OF[k]!][0]}`);
      else if (after.length > before.length && before.every((v) => after.includes(v))) changed.push(`${L(after.filter((v) => !before.includes(v)))} added`);
      else changed.push(`${L(after)} instead of ${L(before)}`);
      (scope as Record<string, unknown>)[k] = after.length ? after : undefined;
      if (DIM_OF[k]) {
        if (fromAll && !said.length && after.length && !(compare && dim === compare.dim)) exclude[k as FilterKey] = ALL[k].filter((v) => !after.includes(v));
        else delete exclude[k as FilterKey];
      }
    } else if (before.length) keptKeys.add(k);
  }
  // A new task does not inherit the old one's status filter ("failed" belongs to the investigation, not to refunds).
  if (kind === 'switch' && !n.scope.statuses?.length && scope.statuses?.length) { delete scope.statuses; keptKeys.delete('statuses'); }
  if (kind === 'switch' && !n.scope.refundStates?.length && scope.refundStates?.length) { delete scope.refundStates; keptKeys.delete('refundStates'); }

  // The period: replaced when one is named, moved by "the day before", dropped by "any time".
  // Two periods side by side ("today vs yesterday") stay side by side: one period named on its own during the
  // comparison ("what about this week?") is compared with the one before it, unless it is "only" that period.
  const was = periodOf(prev, now);
  const t = n.scope;
  let periods = p.periods;
  const TIME = ['from', 'to', 'timeLabel', 'live', 'rolling', 'day'] as const;
  const setPair = (pair: [Period, Period]) => {
    for (const k of TIME) delete scope[k];
    Object.assign(scope, pairScope(pair, now));
    periods = pair;
    timeExplicit = true;
  };
  const one = periods && !n.periods && n.timeExplicit && !/\b(?:only|just)\b/.test(normalise(r.query)) ? periodWords(r.query) : [];
  if (n.periods || one.length === 1) {
    setPair(n.periods ?? [one[0], before(one[0])]);
    if (scope.timeLabel !== was) changed.push(`${scope.timeLabel} instead of ${was}`); else keptKeys.add('timeLabel');
  } else if (d.shift && periods && periods[0].unit === d.shift.unit && periods[1].unit === d.shift.unit) {
    const moved = periods.map((x) => ({ ...x, offset: x.offset + d.shift!.dir })) as [Period, Period];
    if (moved.every((x) => x.offset <= 0)) { setPair(moved); changed.push(`${scope.timeLabel} instead of ${was}`); }
  } else if (n.timeExplicit && t.from !== undefined) {
    periods = undefined;
    for (const k of ['from', 'to', 'timeLabel', 'live', 'rolling', 'day'] as const) delete scope[k];
    Object.assign(scope, { from: t.from, to: t.to, timeLabel: t.timeLabel, ...(t.live ? { live: true } : {}), ...(t.rolling ? { rolling: true } : {}), ...(t.day !== undefined ? { day: t.day } : {}) });
    timeExplicit = true;
    if (t.timeLabel !== was) changed.push(`${t.timeLabel} instead of ${was}`); else keptKeys.add('timeLabel');
  } else if (d.shift) {
    const cur = resolveScope(prev.intent, prev.entities, now).scope;
    const step = (d.shift.unit === 'day' ? 1 : 7) * 86_400_000 * d.shift.dir;
    const from = (cur.day ?? cur.from ?? now) + step;
    const to = Math.min(now, (cur.day !== undefined ? cur.day + 86_400_000 - 1 : cur.to ?? now) + step);
    if (from < now) {
      periods = undefined;
      for (const k of ['from', 'to', 'timeLabel', 'live', 'rolling', 'day'] as const) delete scope[k];
      const label = d.shift.unit === 'day' || cur.day !== undefined
        ? new Date(from).toLocaleDateString(LOCALE, { weekday: 'short', day: 'numeric', month: 'short' })
        : `${new Date(from).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' })} – ${new Date(to).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' })}`;
      Object.assign(scope, { from, to, timeLabel: label, ...(cur.day !== undefined || d.shift.unit === 'day' ? { day: from } : {}) });
      timeExplicit = true;
      changed.push(`${label} instead of ${was}`);
    }
  } else if (d.widen.includes('timeLabel')) {
    periods = undefined;
    for (const k of ['from', 'to', 'timeLabel', 'live', 'rolling', 'day'] as const) delete scope[k];
    timeExplicit = true;
    changed.push(`every date instead of ${was}`);
  } else if (p.timeExplicit && p.scope.timeLabel) keptKeys.add('timeLabel');

  // Amounts keep their meaning: "above" stays strictly above, "at least" keeps the amount itself.
  for (const k of ['minAmount', 'maxAmount'] as const) {
    const strict = k === 'minAmount' ? 'minExclusive' : 'maxExclusive';
    if (n.scope[k] !== undefined) {
      const differs = scope[k] !== n.scope[k] || !!scope[strict] !== !!n.scope[strict];
      scope[k] = n.scope[k];
      if (n.scope[strict]) scope[strict] = true; else delete scope[strict];
      if (differs) changed.push(amountWords(scope, k));
    } else if (d.widen.includes(k) && scope[k] !== undefined) {
      changed.push(`removed ${amountWords(scope, k)}`);
      delete scope[k]; delete scope[strict];
    }
  }

  // Two periods named: a comparison of them, whatever the view was.
  if (n.periods && intent !== 'compare') intent = 'compare';

  // Comparisons: a new one replaces the old (keeping the period and other filters); one value left compares it with the rest.
  if (n.compare && n.compare.values.length >= 2 && (n.compare.dim !== compare?.dim || !compare || kind === 'switch')) {
    compare = n.compare;
    delete exclude[KEY_OF[n.compare.dim] as FilterKey];
    (scope as Record<string, unknown>)[KEY_OF[n.compare.dim]] = n.compare.focus ? [n.compare.focus] : undefined;
    if (!n.compare.focus) delete scope[KEY_OF[n.compare.dim]];
    if (intent !== 'compare' && kind !== 'refine') intent = 'compare';
    changed.push(n.compare.focus ? `${n.compare.focus} against every ${KIND_LABEL[n.compare.dim][0]}` : `${n.compare.values.join(' vs ')}`);
  }
  // A comparison of segments, or another task, replaces a comparison of periods: the view keeps the first period.
  if (periods && ((n.compare && n.compare.values.length >= 2 && !n.periods) || intent !== 'compare')) {
    const [a] = periods;
    const from = periodStart(a, now), to = Math.min(now, periodStart({ ...a, offset: a.offset + 1 }, now) - 1);
    for (const k of TIME) delete scope[k];
    Object.assign(scope, { from, to, timeLabel: periodLabel(a, now), ...(to === now ? { live: true } : {}), ...(a.unit === 'day' ? { day: from } : {}) });
    changed.push(`${scope.timeLabel} instead of ${was}`);
    periods = undefined;
  }
  // A ranking keeps what it ranks by through follow-ups ("this year", "only South", "just these two"); a new
  // ranking question ("best merchant") or a measure ("by success rate") changes it.
  const pr = p.compare?.rank;
  if (compare && pr && !compare.rank && p.compare!.dim === compare.dim) compare = { ...compare, rank: pr };
  if (compare && n.compare?.rank && n.compare.dim === compare.dim && compare !== n.compare) compare = { ...compare, rank: n.compare.rank };
  else if (compare && !n.compare?.rank && (compare.rank || kind === 'refine')) {
    // A comparison with no ranking of its own ranks by success rate, best first.
    const by = measureIn(normalise(r.query));
    const { low: wasLow, ...wasRank } = compare.rank ?? { by: 'success' as const };
    if (by && by !== wasRank.by) {
      // Highest first, unless the view was the bottom of a good measure ("worst gateway"): then the bad end again.
      const worst = !!wasLow && MEASURES[wasRank.by].good === 'high';
      compare = { ...compare, rank: { ...wasRank, by, ...(worst && MEASURES[by].good === 'high' ? { low: true } : {}) } };
      changed.push(`ranked by ${MEASURES[by].label}`);
    }
  }
  if (intent !== 'compare') compare = undefined;
  else if (compare && !n.compare) {
    // Filters of the compared dimension don't apply to a comparison of it.
    if (!compare.focus && scope[KEY_OF[compare.dim]]) (scope as Record<string, unknown>)[KEY_OF[compare.dim]] = compare.values;
  }

  // Custom workspace topics: "also refunds", "without latency".
  let focus = p.focus;
  let focusMentions = p.mentions.filter((m) => m.key === 'focus');
  if (prev.intent === 'custom_view') {
    const add = d.adding ? (n.focus?.areas ?? []).filter((a) => AREA_BY_ID[a] && !d.areasOut.includes(a)) : [];
    const areas = [...new Set([...(focus?.areas ?? []).filter((a) => !d.areasOut.includes(a)), ...add])];
    const gone = (focus?.areas ?? []).filter((a) => !areas.includes(a));
    const added = areas.filter((a) => !(focus?.areas ?? []).includes(a));
    if (gone.length || added.length) {
      focus = { areas, terms: focus?.terms ?? [] };
      focusMentions = areas.map((a) => ({ key: 'focus' as const, label: AREA_BY_ID[a].label, value: a }));
      if (added.length) changed.push(`${added.map((a) => AREA_BY_ID[a].label).join(', ')} added`);
      if (gone.length) changed.push(`without ${gone.map((a) => AREA_BY_ID[a].label).join(', ')}`);
    }
  }

  const urgency = n.urgency || p.urgency;
  if (intent !== prev.intent) changed.unshift(`${INTENTS[intent].label} instead of ${INTENTS[prev.intent].label}`);
  for (const k of Object.keys(exclude) as FilterKey[]) if (!scope[k]?.length) delete exclude[k];
  if (Object.keys(exclude).length) scope.exclude = exclude; else delete scope.exclude;
  // The question on screen stays asked while the task does ("top merchant" → "this year"); a new one replaces it.
  let question = n.question ?? (intent === prev.intent ? p.question : undefined);
  if (question?.kind === 'rank') question = compare?.rank && compare.dim === question.dim ? { ...question, rank: compare.rank } : undefined;
  // "UPI vs card" within two periods follows the filter it splits: "only UPI" leaves nothing to split.
  const splitOf = periods ? n.split ?? p.split : undefined;
  const splitValues = splitOf ? (scope[KEY_OF[splitOf.dim]] as string[] | undefined) ?? [] : [];
  const split = splitOf && splitValues.length >= 2 ? { dim: splitOf.dim, values: splitValues } : undefined;
  const base: Entities = { ...p, scope, compare, periods, split, timeExplicit, urgency, focus, compareIssue: undefined, ignored: n.ignored ?? p.ignored, mentions: focusMentions, question };
  if (!base.ignored) delete base.ignored;
  if (!base.split) delete base.split;
  if (!base.question) delete base.question;
  if (!base.periods) delete base.periods;
  const entities = { ...base, mentions: [...mentionsFor({ ...base, mentions: [] }), ...focusMentions] };
  const kept = entities.mentions.filter((m) => m.key === 'timeLabel' ? keptKeys.has('timeLabel') : m.key === 'focus' ? false : keptKeys.has(m.key)).map((m) => m.label);
  if (!p.timeExplicit && !n.timeExplicit && !d.shift && !d.widen.includes('timeLabel') && intent === prev.intent) kept.unshift(was);
  return { intent, entities, changed, kept };
}

// ---------------------------------------------------------------- what the data can't answer

const FORECAST = /\b(forecasts?|predict\w*|projections?|projected)\b/;
const GAPS: { re: RegExp; say: (w: string) => string; note?: string; try: string[] }[] = [
  { re: /\b(churn\w*|retention|retained|cohorts?|sign ?ups?|registrations?|ltv|lifetime value|cac|nps|csat)\b/, say: (w) => `“${w}” isn't tracked — this console has payments, not customer accounts or surveys.`, try: ['How is Saffron Kitchen doing?', 'Show revenue trends for last week'] },
  { re: /\b(conversion rates?|conversions?|abandon\w*|carts?|checkout sessions?|sessions?|site visits?|visits?|clicks?)\b/, say: (w) => `“${w}” isn't tracked — there's no checkout or site data here.`, note: 'The closest measure is payment success rate.', try: ['Compare UPI vs card success rate', "Investigate today's failed transactions"] },
  { re: /\b(profits?|margins?|costs?|fees?|mdr|commissions?|tax(?:es)?|gst)\b/, say: (w) => `“${w}” isn't in this data — payments carry amounts, not fees, costs or tax.`, try: ['Show revenue trends for last week', "Reconcile yesterday's settlements"] },
  { re: /\binventory\b/, say: () => '“Inventory” isn\'t tracked — this console has payments only.', try: ['Show revenue trends for last week'] },
];
const SPLITS: { re: RegExp; what: string; instead: CompareDim }[] = [
  { re: /\b(cit(?:y|ies)|towns?|pin ?codes?|zip ?codes?|countr(?:y|ies))\b/, what: 'city or country', instead: 'region' },
  { re: /\b(?:by|per|each|every|which|across)\s+states?\b/, what: 'state', instead: 'region' },
  { re: /\b(devices?|browsers?|android|ios|iphone|operating systems?|app versions?)\b/, what: 'device or browser', instead: 'method' },
  { re: /\b(products?|skus?|categor(?:y|ies)|items?)\b/, what: 'product or category', instead: 'merchant' },
  { re: /\b(campaigns?|channels?|promo\w*|coupons?|discounts?|offers?|(?:festive|flash|big|seasonal) sales?|sale events?)\b/, what: 'campaign, promotion or channel', instead: 'method' },
  { re: /\b(card networks?|(?:by|per|each)\s+networks?|bins?|(?:visa|mastercard|master card|rupay|amex|american express|diners)\b.*\b(?:vs|versus|against|compared?|and|or)\b.*\b(?:visa|mastercard|master card|rupay|amex|american express|diners))\b/, what: 'card network', instead: 'method' },
  { re: /\b(age|gender|age groups?)\b/, what: 'customer age or gender', instead: 'region' },
];
const CURRENCY = /\b(usd|eur|gbp|dollars?|euros?|pounds?|foreign currenc\w*|currenc(?:y|ies)|forex)\b/;

/** Words this console doesn't know, sitting where a name would ("refunds for Acme", "how is Acme doing", "Acme vs Saffron"). */
function unknownNames(n: string, r: IntentResult): { name: string; kind?: CompareDim }[] {
  const words = n.split(' ').filter(Boolean);
  const unknown = (w: string) => w.length >= 3 && !/\d/.test(w) && !knownWord(w) && !Object.values(INTENTS).some((d) => Object.keys(d.keywords).some((root) => root.length >= 4 && matchRoot(w, root) === 1));
  // Where a name goes: "refunds for X", "payments at X", "via X", "how is X doing", "X vs Y". Ordinary words
  // elsewhere ("not going through", "about to expire") are never taken for names.
  const SLOT = /^(for|at|from|on|via|through|vs|versus|than|against|merchant|gateway|seller|store|shop|client|partner)$/;
  const SKIP = /^(the|a|an|my|our)$/;
  const out: { name: string; kind?: CompareDim }[] = [];
  for (let i = 0; i < words.length; i++) {
    if (!unknown(words[i])) continue;
    let j = i;
    while (j + 1 < words.length && j - i < 2 && unknown(words[j + 1])) j++;
    let k = i - 1;
    while (k >= 0 && SKIP.test(words[k])) k--;
    const after = words[j + 1] ?? '';
    const howIs = k >= 1 && /^(is|are|s)$/.test(words[k]) && words[k - 1] === 'how' || (k >= 0 && words[k] === 'how');
    const slot = (k >= 0 && SLOT.test(words[k])) || howIs || /^(doing|performing|vs|versus|bank|gateway|merchant|store)$/.test(after);
    if (slot) {
      const near = `${words[Math.max(0, i - 2)]} ${words[i - 1] ?? ''} ${after}`;
      const kind: CompareDim | undefined = /^bank$/.test(after) ? 'bank' : /\bgateway\b/.test(near) ? 'gateway' : /\b(merchant|seller|store|shop|client)\b/.test(near) || r.intent === 'merchant_health' ? 'merchant' : undefined;
      const name = words.slice(i, j + 1).map(cap).join(' ') + (kind === 'bank' ? ' Bank' : '');
      out.push({ name, kind });
    }
    i = j;
  }
  return out;
}

/** Names close to an unknown one ("Saffon" → Saffron Kitchen), of its kind if known. */
function closeNames(name: string, kind?: CompareDim): { name: string; key: ListKey }[] {
  const w = name.toLowerCase().split(' ')[0];
  const pools: ListKey[] = kind ? [KEY_OF[kind]] : ['merchants', 'gateways', 'banks'];
  return pools.flatMap((key) => ALL[key].filter((v) => v.toLowerCase().split(/[\s-]+/).some((p) => p.length >= 4 && (levenshtein(p, w) <= 2 || p.startsWith(w.slice(0, 4))))).map((v) => ({ name: v, key })));
}

/** The task a request would run without the part that can't be answered. */
function baseOf(r: IntentResult, prev: View | null, followUp: boolean): { intent: IntentId; entities: Entities } {
  if (followUp && prev) return { intent: prev.intent, entities: prev.entities };
  const intent = (r.task && r.task.intent !== 'compare' ? r.task.intent : undefined) ?? r.ranked.find((x) => x.intent !== 'compare' && x.intent !== 'custom_view')?.intent ?? 'overview';
  return { intent: r.intent && r.intent !== 'compare' && !r.needsClarification ? r.intent : intent, entities: { ...r.entities, compare: undefined, compareIssue: undefined, question: r.entities.question?.kind === 'rank' ? undefined : r.entities.question } };
}

function gaps(text: string, n: string, r: IntentResult, prev: View | null, now: number): Turn | undefined {
  if (r.entities.filterConflict) {
    return { kind: 'unsupported', result: r, message: r.entities.filterConflict, choices: [] };
  }
  if (r.entities.question?.kind === 'rank') {
    const { unkept } = namedMeasure(n);
    if (unkept) return {
      kind: 'unsupported', result: r, choices: [],
      message: `Ranking by “${unkept}” is unavailable. Try net revenue, payment volume, success rate or latency.`,
    };
  }
  const followUp = !!prev?.query.trim() && (STRONG.test(n) || WEAK.test(n)) && !r.task;
  const base = baseOf(r, prev, followUp);
  const label = INTENTS[base.intent].label;
  const as = (e: Entities, l: string) => choice(l, l, base.intent, e);

  const ahead = futureTime(text, now);
  if (ahead || FORECAST.test(n)) {
    const f = n.match(FORECAST)?.[0];
    return {
      kind: 'unsupported', result: r,
      message: f ? 'Forecasts aren\'t available — WebMorph shows payments that have already happened.' : `There's no data for “${ahead}” yet — payments are recorded up to now.`,
      choices: [as(withPeriod(base.entities, 'today', now), `${label} · today`), as(withPeriod(base.entities, 'last 7 days', now), `${label} · last 7 days`)],
    };
  }
  // A window that ends before the first payment on record ("Q1 2026", "until 1 Nov"): nothing to show, said once.
  const past = parseTime(text, now);
  if (past && past.to < historyStart(now)) {
    return {
      kind: 'unsupported', result: r,
      message: `There's no data for “${past.label}” — payments are on record from ${dateOf(historyStart(now))}.`,
      choices: [as(withPeriod(base.entities, 'all time', now), `${label} · all ${HISTORY_DAYS + 1} days`), as(withPeriod(base.entities, 'last 7 days', now), `${label} · last 7 days`)],
    };
  }
  for (const g of GAPS) {
    const m = n.match(g.re);
    if (m) return { kind: 'unsupported', result: r, message: g.say(m[0]), note: g.note, choices: g.try.map((q) => fresh(q, now)).filter((c): c is Choice => !!c) };
  }
  const cur = n.match(CURRENCY);
  if (cur) {
    return {
      kind: 'unsupported', result: r, message: `Every amount here is in rupees (₹) — there's no ${cur[0].toUpperCase().replace(/S$/, '')} data.`,
      choices: [as(base.entities, `${label} in ₹`)],
    };
  }
  for (const s of SPLITS) {
    const m = n.match(s.re);
    if (!m) continue;
    const kinds = KIND_LABEL[s.instead][1];
    const all = { dim: s.instead, values: [...ALL[KEY_OF[s.instead]]] };
    return {
      kind: 'unsupported', result: r,
      message: `Payments aren't split by ${s.what} here — only by method, region, merchant, gateway or bank.`,
      ...(s.what === 'card network' ? { note: 'Visa, Mastercard and RuPay all count as Card.' } : {}),
      choices: s.what === 'card network'
        ? [choice('Card against the other methods', 'How is card doing?', 'compare', edit(base.entities, { methods: ['Card'] }, { compare: { dim: 'method', values: ['Card', ...METHODS.filter((m) => m !== 'Card')], focus: 'Card' } })),
          choice(`Compare ${kinds}`, `Compare all ${kinds}`, 'compare', edit(without(base.entities, ['methods']), {}, { compare: all }))]
        : [
          choice(`Compare ${kinds}`, `Compare all ${kinds}`, 'compare', edit(without(base.entities, [KEY_OF[s.instead]]), {}, { compare: all })),
          ...(base.intent !== 'overview' && base.intent !== 'compare' ? [as(base.entities, `${label}, not split`)] : []),
        ],
    };
  }
  // Names this console doesn't know: never silently dropped (that would show every merchant's data instead).
  const names = unknownNames(n, r);
  if (names.length && (r.task || hasScope(r.entities) || r.intent === 'merchant_health' || r.intent === 'compare' || HEALTH.test(n))) {
    const { name, kind } = names[0];
    const close = closeNames(name, kind);
    const what = kind ? `${KIND_LABEL[kind][0]}` : 'merchant, gateway or bank';
    const health = HEALTH.test(n) && !r.task;
    const pickKey: ListKey = kind ? KEY_OF[kind] : 'merchants';
    const pool = close.length ? close : ALL[pickKey].map((v) => ({ name: v, key: pickKey }));
    const intentFor = (key: ListKey): IntentId => (health || base.intent === 'merchant_health') && key === 'merchants' ? 'merchant_health'
      : health && key === 'gateways' ? 'gateway_health' : base.intent === 'merchant_health' && key !== 'merchants' ? 'overview' : base.intent;
    const choices = pool.slice(0, 10).map(({ name: v, key }) => {
      const intent = intentFor(key);
      const e = edit(base.entities, { [key]: [v] }, intent === 'compare' ? {} : { compare: undefined });
      return choice(v, n.replace(new RegExp(`\\b${name.toLowerCase().replace(/ bank$/, '')}\\b(?: bank)?`), v), intent, e);
    });
    if (!health && base.intent !== 'merchant_health') choices.push(as(base.entities, `${label} · every ${KIND_LABEL[kind ?? 'merchant'][0]}`));
    return {
      kind: 'unsupported', result: r,
      message: `There's no ${what} called “${name}” in this console.`,
      // The names are the choices below: never listed twice.
      ...(close.length === 1 ? { note: `Did you mean ${close[0].name}?` } : {}),
      choices,
    };
  }
  return undefined;
}

// ---------------------------------------------------------------- questions

function questions(n: string, r: IntentResult, now: number): Turn | undefined {
  void now;
  const e = r.entities;
  const s = e.scope;
  // "Compare the payment apps": gateways or methods?
  if (r.intent === 'compare' && !e.compare && !e.compareIssue && !e.periods) {
    const one = (dim: CompareDim): Choice => {
      const values = [...ALL[KEY_OF[dim]]];
      return choice(`${cap(KIND_LABEL[dim][1])} (${values.slice(0, 4).join(', ')}${values.length > 4 ? '…' : ''})`, `Compare all ${KIND_LABEL[dim][1]}`, 'compare',
        edit(without(e, [KEY_OF[dim]]), {}, { compare: { dim, values } }));
    };
    // Two different kinds named once each ("Kestrel and Meridian Bank"): each against the rest of its kind.
    const single = (['method', 'merchant', 'gateway', 'region', 'bank'] as CompareDim[]).filter((d) => (s[KEY_OF[d]] as string[] | undefined)?.length === 1);
    if (single.length >= 2) {
      const [a, b] = single.map((d) => ({ d, v: (s[KEY_OF[d]] as string[])[0] }));
      const focus = ({ d, v }: { d: CompareDim; v: string }) => choice(`${v} against the other ${KIND_LABEL[d][1]}`, `Compare ${v} with all ${KIND_LABEL[d][1]}`, 'compare',
        edit(without(e, single.map((x) => KEY_OF[x])), { [KEY_OF[d]]: [v] }, { compare: { dim: d, values: [v, ...ALL[KEY_OF[d]].filter((x) => x !== v)], focus: v } }));
      // Or where they meet: the first one against the rest of its kind, on the second's payments only.
      const both = choice(`${a.v} against the other ${KIND_LABEL[a.d][1]}, ${b.v} only`, `Compare ${a.v} with all ${KIND_LABEL[a.d][1]} for ${b.v}`, 'compare',
        edit(without(e, single.map((x) => KEY_OF[x])), { [KEY_OF[a.d]]: [a.v], [KEY_OF[b.d]]: [b.v] }, { compare: { dim: a.d, values: [a.v, ...ALL[KEY_OF[a.d]].filter((x) => x !== a.v)], focus: a.v } }));
      return {
        kind: 'ask', result: r,
        question: `${a.v} is a ${KIND_LABEL[a.d][0]} and ${b.v} is a ${KIND_LABEL[b.d][0]}, so they can't be ranked against each other. Which comparison do you want?`,
        choices: [focus(a), focus(b), both],
      };
    }
    if (/\bapps?\b/.test(n)) {
      return { kind: 'ask', result: r, question: 'By “payment apps”, do you mean the gateways or the payment methods?', note: 'UPI apps such as GPay or PhonePe aren\'t tracked separately.', choices: [one('gateway'), one('method')] };
    }
    return { kind: 'ask', result: r, question: 'Compare which?', choices: (['method', 'gateway', 'merchant', 'bank', 'region'] as CompareDim[]).map(one) };
  }
  return undefined;
}

/** The view on screen as a noun, for questions about it. */
const VIEW_NOUN: Record<IntentId, string> = {
  overview: 'the overview', investigate_failures: 'the failure investigation', reconcile_settlements: 'the reconciliation', analyze_revenue: 'the revenue analysis',
  manage_disputes: 'the disputes', process_refunds: 'the refunds', review_fraud: 'the fraud review', merchant_health: 'the merchant review',
  gateway_health: 'the gateway check', compare: 'the comparison', custom_view: 'this workspace',
};

// ---------------------------------------------------------------- the turn

/** The calendar period a view shows, when it is one ("Today", "This week"): what "compare with yesterday" compares. */
function calendarOf(v: View, now: number): Period | undefined {
  if (v.entities.periods) return v.entities.periods[0];
  const label = periodOf(v, now);
  for (const unit of ['day', 'week', 'month', 'quarter', 'year'] as const) {
    for (const offset of [0, -1]) if (periodLabel({ unit, offset }, now) === label) return { unit, offset };
  }
  return undefined;
}

/** Words around an answer that don't pick one ("the gateways, please", "I mean methods"). */
const ANSWER_FILLER = new Set(['the', 'a', 'an', 'i', 'mean', 'meant', 'please', 'one', 'ones', 'option', 'compare', 'all', 'of', 'them', 'those', 'these', 'yes', 'ok', 'okay', 'just', 'only', 'go', 'with', 'for', 'and', 'other', 'against']);
const ORDINAL: Record<string, number> = { first: 0, '1': 0, '1st': 0, second: 1, '2': 1, '2nd': 1, third: 2, '3': 2, '3rd': 2 };
/**
 * Typed instead of clicked: the choice of the question on screen that the text names ("Gateways", "payment
 * methods", "the first one"), if exactly one does. Anything else (a new request) is read as usual.
 */
export function answerOf(text: string, asked: Extract<Turn, { kind: 'ask' }>): Choice | undefined {
  const words = normalise(repairQuery(text).text).split(' ').filter((w) => w && !ANSWER_FILLER.has(w));
  if (!words.length || words.length > 4) return undefined;
  if (words.length === 1 && words[0] in ORDINAL) return asked.choices[ORDINAL[words[0]]];
  const stem = (w: string) => w.replace(/(?:es|s)$/, '');
  const scored = asked.choices.map((c) => {
    const label = normalise(c.label.replace(/\(.*?\)/g, ' ')).split(' ').filter((w) => w && !ANSWER_FILLER.has(w));
    const hit = (w: string) => label.some((l) => l === w || stem(l) === stem(w) || (w.length >= 5 && levenshtein(w, l) <= 1));
    return { c, all: words.every(hit), share: words.filter(hit).length / Math.max(1, label.length) };
  }).filter((x) => x.all).sort((a, b) => b.share - a.share);
  return scored.length && !(scored[1] && scored[1].share === scored[0].share) ? scored[0].c : undefined;
}

export function converse(text: string, prev: View | null, learned?: Learned, now = Date.now(), asked?: Extract<Turn, { kind: 'ask' }>): Turn {
  // The answer to the question on screen, typed: the same as picking it.
  const answer = asked && answerOf(text, asked);
  if (answer) return { kind: 'apply', answer, result: { ...asked.result, intent: answer.intent, entities: answer.entities, needsClarification: false, clarifyReason: undefined } };
  // The preview runs again when live morph updates the view. Reuse the interpretation that produced
  // that exact view, so Enter neither loses the original change nor applies a relative period twice.
  if (!asked && prev?.result && prev.query.trim() === text.trim() && prev.result.entities === prev.entities && prev.result.intent === prev.intent) {
    return { kind: 'apply', result: { ...prev.result, intent: prev.intent } };
  }
  // On a refund view a state said alone ("only rejected", "what about processed?") is the refunds' state.
  const refundState = /^(?:(?:only|just|and|what about|how about)\s+)*(processed|approved|completed|rejected|denied|declined|refused)\b(?= *(?:[?.!]*$|(?:ones?|today|yesterday|this|last|for|since|on|from)\b))/i;
  const query = prev?.intent === 'process_refunds' && !/\brefund/i.test(text)
    ? text.trim().replace(refundState, '$& refunds') : text;
  let r = detectIntent(query, learned, now);
  if (query !== text) r = { ...r, query: text };
  const n = normalise(repairQuery(text).text);
  let compareWithView = false;
  // "Compare with yesterday" on a view of today: the view's period and the one named, side by side.
  if (prev && !r.entities.periods && !r.entities.compare && /\b(?:compar\w*|vs|versus|against|than)\b/.test(n)) {
    const said = periodWords(text), mine = calendarOf(prev, now);
    if (said.length === 1 && mine && !samePeriod(said[0], mine)) {
      compareWithView = true;
      const pair: [Period, Period] = [mine, said[0]];
      const w = pairScope(pair, now);
      const entities = edit(r.entities, { from: w.from, to: w.to, timeLabel: w.timeLabel, live: w.live, rolling: undefined, day: undefined }, { periods: pair, timeExplicit: true, compare: undefined, compareIssue: undefined });
      r = { ...r, intent: 'compare', entities, task: undefined, needsClarification: false, clarifyReason: undefined };
    }
  }
  const d = readDelta(n, now);
  const kind = compareWithView && prev?.query.trim() ? 'fragment' : followUpKind(n, r, prev, d);

  const gap = gaps(text, n, r, kind ? prev : null, now);
  if (gap) return gap;

  if (kind && prev) {
    const m = merge(prev, r, d, kind, now);
    const result: IntentResult & { intent: IntentId } = {
      ...r, intent: m.intent, entities: m.entities, needsClarification: false, clarifyReason: undefined,
      confidence: kind === 'fragment' ? 0.8 : kind === 'refine' ? 0.9 : Math.max(0.8, r.confidence),
      followUp: { of: prev.query, changed: m.changed, kept: m.kept },
    };
    // A bare name could narrow the view or open that name's own page: ask, with both as answers.
    const s = r.entities.scope;
    const only = (k: ListKey) => LIST_KEYS.every((x) => x === k ? (s[x] as string[] | undefined)?.length === 1 : !s[x]?.length) && !r.entities.timeExplicit;
    const own = only('merchants') && prev.intent !== 'merchant_health' ? { key: 'merchants' as const, intent: 'merchant_health' as const, what: 'its merchant health' }
      : only('gateways') && prev.intent !== 'gateway_health' ? { key: 'gateways' as const, intent: 'gateway_health' as const, what: 'its gateway health' } : undefined;
    if (kind === 'fragment' && own && prev.intent !== 'overview') {
      const v = (s[own.key] as string[])[0];
      const page = edit(extractEntities(v, now), {});
      return {
        kind: 'ask', result: r,
        question: `${v}: narrow ${VIEW_NOUN[prev.intent]} to it, or open ${own.what}?`,
        choices: [choice(`Narrow to ${v}`, text, m.intent, m.entities), choice(`${INTENTS[own.intent].label}: ${v}`, own.intent === 'merchant_health' ? `How is ${v} doing?` : `Is ${v} healthy?`, own.intent, page)],
      };
    }
    return { kind: 'apply', result };
  }

  const q = questions(n, r, now);
  if (q) return q;
  // Not sure which task (or no task words at all): the task picker, which also learns the words for next time.
  // The card names any words this console doesn't know (see unknownWords).
  if (r.needsClarification || !r.intent) {
    return { kind: 'clarify', result: r };
  }
  return { kind: 'apply', result: r as IntentResult & { intent: IntentId } };
}

/**
 * Time words that are also the start of a word that means something else: "this mon…" is on its way to "this month",
 * "for dec…" to "for declined", "ever…" to "every". Typed with a space or Enter after them, they count.
 */
const ON_THE_WAY = new Set(['mon', 'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec', 'ever']);

/**
 * Is the last word finished? Live morph waits for a complete word ("yes" is not yet "yesterday", "mer" not yet
 * "Meridian", "mon" not yet "month"), so the page never jumps to a half-typed reading.
 */
export function lastWordDone(text: string) {
  if (/[\s?.!,]$/.test(text)) return true;
  const w = normalise(text).split(' ').pop() ?? '';
  return w.length >= 2 && !ON_THE_WAY.has(w) && (knownWord(w) || /\d/.test(w));
}

/** What live morph may apply while you type: an understood request on a finished word, never a question or a gap. */
export function liveApplicable(text: string, turn: Turn | null): (IntentResult & { intent: IntentId }) | null {
  return turn?.kind === 'apply' && turn.result.confidence >= 0.62 && lastWordDone(text) ? turn.result : null;
}

/** Words of a request this console doesn't know at all ("leaky bucket"): named back when it has to ask. */
export function unknownWords(text: string): string[] {
  return normalise(repairQuery(text).text).split(' ').filter((w) => w.length >= 3 && !/\d/.test(w) && !knownWord(w));
}

/** For "Why this layout?" and the command bar: a follow-up, in one line. */
export function followUpLine(f: NonNullable<IntentResult['followUp']>): string {
  if (!f.changed.length) return '';
  return `${cap(f.changed.join('; '))}${f.kept.length ? ` · kept ${f.kept.join(', ')}` : ''}`;
}

