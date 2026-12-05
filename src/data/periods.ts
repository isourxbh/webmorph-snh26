import { startOfDay } from './generate';
import { LOCALE, applyScope, dateOf, hasOutcome, summarize, timeOf, type Scope, type Summary } from './query';
import type { CompareDim } from './scoped';
import type { Database, Transaction } from './types';

/**
 * Two calendar periods side by side ("today vs yesterday", "this week vs last week").
 *
 * Like for like: when one period is still running, the other is counted only up to the same point in it, so
 * "today vs yesterday" at 14:32 compares 00:00–14:32 with 00:00–14:32, never a half day with a whole one.
 * Every figure is over payments with an outcome (went through or failed); pending ones are listed but not counted.
 * When either side has no such payments there is no difference to report.
 */

export type PeriodUnit = 'day' | 'week' | 'month' | 'quarter' | 'year';
/** The calendar day / week / month / quarter / year that contains now (offset 0), the one before (-1), and so on. */
export interface Period { unit: PeriodUnit; offset: number }

/** Start of the period: local midnight; weeks start on Monday. */
export function periodStart({ unit, offset }: Period, now: number): number {
  const d = new Date(startOfDay(now));
  if (unit === 'day') d.setDate(d.getDate() + offset);
  else if (unit === 'week') d.setDate(d.getDate() - ((d.getDay() + 6) % 7) + 7 * offset);
  else if (unit === 'month') { d.setDate(1); d.setMonth(d.getMonth() + offset); }
  else if (unit === 'quarter') { d.setDate(1); d.setMonth(Math.floor(d.getMonth() / 3) * 3 + 3 * offset); }
  else { d.setMonth(0, 1); d.setFullYear(d.getFullYear() + offset); }
  return d.getTime();
}

const NAMES: Record<PeriodUnit, [string, string]> = {
  day: ['Today', 'Yesterday'], week: ['This week', 'Last week'], month: ['This month', 'Last month'],
  quarter: ['This quarter', 'Last quarter'], year: ['This year', 'Last year'],
};

export function periodLabel(p: Period, now: number): string {
  if (p.offset === 0 || p.offset === -1) return NAMES[p.unit][-p.offset];
  const s = new Date(periodStart(p, now));
  switch (p.unit) {
    case 'day': return s.toLocaleDateString(LOCALE, { weekday: 'short', day: 'numeric', month: 'short' });
    case 'week': return `Week of ${dateOf(s.getTime())}`;
    case 'month': return s.toLocaleDateString(LOCALE, { month: 'long', year: 'numeric' });
    case 'quarter': return `Q${Math.floor(s.getMonth() / 3) + 1} ${s.getFullYear()}`;
    case 'year': return String(s.getFullYear());
  }
}

/** "Today vs yesterday", "This week vs last week". */
export const pairLabel = (pair: [Period, Period], now: number) => `${periodLabel(pair[0], now)} vs ${lower(periodLabel(pair[1], now))}`;
export const lower = (s: string) => (/^(Today|Yesterday|This|Last|Week of)/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);

/**
 * A period label inside a sentence: "this month", "in the last 7 days", "on Wed 3 Dec", "since yesterday", "in 2025",
 * "across all time", "more than 2 days ago". Empty without a label: the caller says "across all data" or nothing.
 */
export function inPeriod(label?: string): string {
  if (!label) return '';
  const first = (s: string) => s[0].toLowerCase() + s.slice(1);
  if (/^all time$/i.test(label)) return 'across all time';
  if (/^older than /i.test(label)) return `more than ${label.slice(11)} ago`;
  if (/^last \d/i.test(label)) return `in the ${first(label)}`;
  if (/^week of /i.test(label)) return `in the ${first(label)}`;
  if (/^weekend · /i.test(label)) return `on the weekend of ${label.slice(10)}`;
  if (/^(since|until|today|yesterday|this|last)\b/i.test(label)) return first(label);
  if (/^([a-z]{3},? )?\d{1,2}(–\d{1,2})? [a-z]{3}/i.test(label)) return `on ${label}`; // "Wed, 2 Dec", "1–3 Dec"
  if (/ – /.test(label)) return `from ${label.replace(' – ', ' to ')}`; // "Jan – Mar 2026"
  return `in ${label}`;
}

/** Words for a period, as people type them. */
const WORDS: [RegExp, Period][] = [
  [/\b(?:the\s+)?day before yesterday\b/, { unit: 'day', offset: -2 }],
  [/\btoday\b|\btonight\b/, { unit: 'day', offset: 0 }], [/\byesterday\b/, { unit: 'day', offset: -1 }],
  ...(['week', 'month', 'quarter', 'year'] as const).flatMap((u): [RegExp, Period][] => [
    [new RegExp(`\\bthis ${u}\\b`), { unit: u, offset: 0 }],
    [new RegExp(`\\b(?:last|previous|prior) ${u}\\b`), { unit: u, offset: -1 }],
  ]),
];
const OVER: [RegExp, PeriodUnit][] = [
  [/\b(?:day over day|dod)\b/, 'day'], [/\b(?:week over week|wow)\b/, 'week'], [/\b(?:month over month|mom)\b/, 'month'],
  [/\b(?:quarter over quarter|qoq)\b/, 'quarter'], [/\b(?:year over year|yoy)\b/, 'year'],
];
const COMPARING = /\b(?:vs|versus|v|against|compar\w*|than)\b/;

/** Every calendar period a (normalised) request names, in the order typed. */
export function periodsIn(t: string): Period[] {
  const hits: { at: number; end: number; p: Period }[] = [];
  for (const [re, p] of WORDS) {
    for (const m of t.matchAll(new RegExp(re.source, 'g'))) {
      const at = m.index ?? 0, end = at + m[0].length;
      if (!hits.some((h) => at < h.end && end > h.at)) hits.push({ at, end, p });
    }
  }
  return hits.sort((a, b) => a.at - b.at).map((h) => h.p);
}

/**
 * Two periods to compare: "today vs yesterday", "this week compared with last week", "week over week".
 * Two periods without a comparison word ("refunds today and yesterday") are one window, not a comparison.
 */
export function periodPair(t: string): [Period, Period] | undefined {
  const over = OVER.find(([re]) => re.test(t));
  if (over) return [{ unit: over[1], offset: 0 }, { unit: over[1], offset: -1 }];
  if (!COMPARING.test(t)) return undefined;
  const ps = periodsIn(t).filter((p, i, all) => all.findIndex((q) => q.unit === p.unit && q.offset === p.offset) === i);
  return ps.length >= 2 ? [ps[0], ps[1]] : undefined;
}

/** The period before this one ("this week" → "last week"): what one named period is compared with. */
export const before = (p: Period): Period => ({ unit: p.unit, offset: p.offset - 1 });
export const samePeriod = (a: Period, b: Period) => a.unit === b.unit && a.offset === b.offset;

export interface PeriodWindow {
  period: Period; label: string; from: number; to: number;
  /** Still running: ends now. */
  current: boolean;
  /** Counted only up to the point the running period has reached. */
  cut: boolean;
}

/** Both windows, the finished one cut to the point the running one has reached when they are the same kind of period. */
export function periodWindows(pair: [Period, Period], now: number): [PeriodWindow, PeriodWindow] {
  const raw = pair.map((p) => {
    const from = periodStart(p, now), end = periodStart({ ...p, offset: p.offset + 1 }, now) - 1;
    return { period: p, label: periodLabel(p, now), from, to: Math.min(end, now), current: end >= now && from <= now, cut: false };
  }) as [PeriodWindow, PeriodWindow];
  const run = raw.find((w) => w.current);
  if (run && pair[0].unit === pair[1].unit) {
    const elapsed = now - run.from;
    for (const w of raw) if (w !== run && w.from + elapsed < w.to) { w.to = w.from + elapsed; w.cut = true; }
  }
  return raw;
}

/** The union of both windows: the view's period, for everything that is not the comparison itself. */
export function pairScope(pair: [Period, Period], now: number): Pick<Scope, 'from' | 'to' | 'timeLabel' | 'live'> {
  const [a, b] = periodWindows(pair, now);
  return { from: Math.min(a.from, b.from), to: Math.max(a.to, b.to), timeLabel: pairLabel(pair, now), ...(a.current || b.current ? { live: true } : {}) };
}

/** "Fri 4 Dec, 00:00–14:32", or "Mon 30 Nov 00:00 – Fri 4 Dec 14:32" across days. */
export function rangeText(from: number, to: number): string {
  const day = (ts: number) => new Date(ts).toLocaleDateString(LOCALE, { weekday: 'short', day: 'numeric', month: 'short' });
  return startOfDay(from) === startOfDay(to) ? `${day(from)}, ${timeOf(from)}–${timeOf(to)}` : `${day(from)} ${timeOf(from)} – ${day(to)} ${timeOf(to)}`;
}

export interface PeriodSide extends PeriodWindow { tx: Transaction[]; s: Summary; range: string }

export interface PeriodComparison {
  a: PeriodSide; b: PeriodSide;
  /** a − b in percentage points of success rate; null when either side has no settled payments. */
  diff: number | null;
  /** 95% margin of the difference, in points. */
  ci: number | null;
  /** The earliest payment on record, when a window starts before it. */
  dataFrom?: number;
}

/** A scope's filters without its period (the comparison brings its own two). */
export const filtersOnly = (s: Scope): Scope => ({ ...s, from: undefined, to: undefined, timeLabel: undefined, live: undefined, rolling: undefined, day: undefined });

export function comparePeriods(db: Database, scope: Scope, pair: [Period, Period]): PeriodComparison {
  const base = filtersOnly(scope);
  const [a, b] = periodWindows(pair, db.now).map((w): PeriodSide => {
    const tx = applyScope(db.transactions, { ...base, from: w.from, to: w.to }, { ignoreStatus: true });
    return { ...w, tx, s: summarize(tx), range: rangeText(w.from, w.to) };
  });
  const p1 = a.s.successRate, p2 = b.s.successRate;
  const diff = p1 === null || p2 === null ? null : (p1 - p2) * 100;
  const ci = p1 === null || p2 === null ? null : 1.96 * Math.sqrt((p1 * (1 - p1)) / a.s.settled + (p2 * (1 - p2)) / b.s.settled) * 100;
  const first = db.transactions[db.transactions.length - 1]?.ts ?? db.now;
  return { a, b, diff, ci, ...(Math.min(a.from, b.from) < first ? { dataFrom: first } : {}) };
}

export interface Driver {
  value: string;
  a: { failed: number; settled: number }; b: { failed: number; settled: number };
  /** Points of the overall success-rate change that come from this value: the values of one split add up to the change. */
  effect: number;
}

/** Two sets of payments side by side: two periods, or two segments of one period ("Kestrel vs Aurora"). */
export interface Sides { a: { tx: Transaction[]; s: Summary }; b: { tx: Transaction[]; s: Summary } }

/**
 * Where the change comes from, split by one dimension. A value's effect is its failures' share of all settled
 * payments in one side minus the same in the other (sign flipped, so it reads as success-rate points); summed
 * over the values, that is exactly the difference in the success rate. Split by error code, only failures carry a
 * code, so a row's `settled` is its failed payments.
 */
export function periodDrivers(c: Sides, dim: CompareDim | 'errorCode'): Driver[] {
  const count = (tx: Transaction[]) => {
    const m = new Map<string, { failed: number; settled: number }>();
    for (const t of tx) {
      if (!hasOutcome(t) || (dim === 'errorCode' && t.status !== 'failed')) continue;
      const k = dim === 'errorCode' ? t.errorCode ?? 'Unknown' : String(t[dim]);
      const v = m.get(k) ?? { failed: 0, settled: 0 };
      v.settled++;
      if (t.status === 'failed') v.failed++;
      m.set(k, v);
    }
    return m;
  };
  const A = count(c.a.tx), B = count(c.b.tx);
  const SA = c.a.s.settled, SB = c.b.s.settled;
  if (!SA || !SB) return [];
  const zero = { failed: 0, settled: 0 };
  return [...new Set([...A.keys(), ...B.keys()])].map((value) => {
    const a = A.get(value) ?? zero, b = B.get(value) ?? zero;
    return { value, a, b, effect: -(a.failed / SA - b.failed / SB) * 100 };
  }).sort((x, y) => Math.abs(y.effect) - Math.abs(x.effect));
}
