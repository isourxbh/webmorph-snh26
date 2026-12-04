import type { PaymentMethod, Region, TxStatus } from '../data/types';
import { ALL_VALUES, LOCALE, allBut, maxLabel, minLabel, valueLabel } from '../data/query';
import type { FilterKey, Scope } from '../data/query';
import { BANKS, GATEWAYS, MERCHANTS, METHODS, REGIONS, startOfDay, todayWindow } from '../data/generate';
import { levenshtein, matchRoot, normalise, tokenize } from './text';
import { AREAS } from './catalog';
import { repairQuery } from './spell';
import { pairScope, periodPair, periodsIn, type Period } from '../data/periods';
import { MEASURES, type MeasureKey, type Rank } from '../data/measures';

export type Urgency = 0 | 1 | 2;
export type CompareDim = 'method' | 'merchant' | 'gateway' | 'region' | 'bank';

/**
 * A question with one answer, stated first on the page: "top merchant this month" (a ranking by a measure),
 * "how many refunds today" (a count).
 */
export type Question =
  | { kind: 'rank'; dim: CompareDim; rank: Rank }
  | { kind: 'count'; what: 'payments' | 'refunds' | 'disputes'; open?: boolean };

export interface Entities {
  scope: Scope;
  urgency: Urgency;
  urgencyTerms: string[];
  /** `focus`: one value ranked against all the others ("compare Lumen Books with all merchants"). */
  compare?: { dim: CompareDim; values: string[]; focus?: string; rank?: Rank };
  /**
   * A comparison was asked for but cannot run as typed: the same value twice ("card vs card"), a method this
   * console does not track ("card vs cash"), or only one recognisable name ("saffron kitchen vs acme").
   */
  compareIssue?: { kind: 'duplicate' | 'unsupported' | 'single'; dim: CompareDim; terms: string[]; known: string[] };
  /** Two calendar periods side by side ("today vs yesterday"); the scope's own period then spans both. */
  periods?: [Period, Period];
  /** Human-readable chips ("Today", "Card", "Kestrel"…); `not` marks an excluded value ("Not Kestrel gateway"). */
  mentions: { key: keyof Scope | 'urgency' | 'focus'; label: string; value?: string; not?: boolean }[];
  timeExplicit: boolean;
  /** Things the user asked to filter by that WebMorph cannot (e.g. cash): shown, never silently dropped. */
  ignored?: { term: string; note: string }[];
  /** Topic areas and words named in the request; the custom workspace is built from these. */
  focus?: { areas: string[]; terms: string[] };
  question?: Question;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const METHOD_WORDS: [RegExp, PaymentMethod][] = [
  [/\bupi\b/, 'UPI'],
  [/\b(cards?|credit|debit|visa|mastercard|rupay)\b/, 'Card'],
  [/\b(net ?banking|nb)\b/, 'NetBanking'],
  [/\bwallets?\b/, 'Wallet'],
];
const REGION_WORDS: [RegExp, Region][] = [
  [/\bnorth(ern)?\b/, 'North'], [/\bsouth(ern)?\b/, 'South'], [/\beast(ern)?\b/, 'East'], [/\bwest(ern)?\b/, 'West'],
];
const STATUS_WORDS: [RegExp, TxStatus][] = [
  [/\b(fail(?!over)\w*|declin\w*|unsuccessful|errored|bounced)\b/, 'failed'],
  [/\b(pending|stuck|processing)\b/, 'pending'],
  [/\brefunded\b/, 'refunded'],
  [/\b(successful|succeeded|completed)\b/, 'success'],
];
/** Payment methods this console does not track: mentioned → explained, not silently ignored. */
const UNSUPPORTED_METHODS: RegExp[] = [
  /\bcash[- ]on[- ]delivery\b|\bcod\b/, /\bcash\b/, /\bcheques?\b/, /\b(crypto\w*|bitcoin|btc|ethereum)\b/,
  /\b(bnpl|buy now pay later|pay ?later)\b/, /\bdemand drafts?\b/,
];
const URGENT_STRONG = /\b(urgent(ly)?|asap|emergency|critical|p0|sev ?1|immediately|right now)\b/g;
const URGENT_WEAK = /\b(quick(ly)?|fast|now|down|outage|losing|complain\w*|spik\w*|burning)\b|!{1,}/g;

const DAY_NAMES = (n: number) => (n === 1 ? 'day' : 'days');

/**
 * Parse a time window. Returns undefined when the text names none. `day` is set for "today" / "yesterday":
 * the calendar day itself, for data that comes in daily batches (settlements).
 */
export function parseTime(text: string, now: number): { from: number; to: number; label: string; day?: number; live?: boolean; rolling?: boolean } | undefined {
  const r = parseTimeRaw(text, now);
  if (r && 'future' in r) return undefined;
  // Windows that end at "now" keep sliding forward while live data streams in.
  // "Last …" windows roll (both ends move); "Today" / "This …" grow from a fixed start.
  return r && r.to === now ? { ...r, live: true, ...(/^last/i.test(r.label) ? { rolling: true } : {}) } : r;
}

const NUM_WORDS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, ten: 10, twelve: 12, few: 3, couple: 2 };
const UNIT_MS = { min: 60_000, hour: HOUR, day: DAY, week: 7 * DAY, fortnight: 14 * DAY, month: 30 * DAY, quarter: 91 * DAY, year: 365 * DAY } as const;
type Unit = keyof typeof UNIT_MS;
const unitOf = (u: string): Unit =>
  u.startsWith('min') ? 'min' : /^(h|hr|hour)/.test(u) ? 'hour' : /^(d|day)/.test(u) ? 'day' : /^(w|wk|week)/.test(u) ? 'week'
    : u.startsWith('fortnight') ? 'fortnight' : /^(mo|month)/.test(u) ? 'month' : /^(q|quarter)/.test(u) ? 'quarter' : 'year';

/** Rolling-window label: "Last 24h", "Last 7 days", "Last 30 days", "Last 3 months", "Last 12 months"… */
function rollingLabel(n: number, unit: Unit): string {
  switch (unit) {
    case 'min': return `Last ${n} min`;
    case 'hour': return `Last ${n}h`;
    case 'day': return n === 1 ? 'Last 24h' : `Last ${n} ${DAY_NAMES(n)}`;
    case 'week': return n === 1 ? 'Last 7 days' : `Last ${n} weeks`;
    case 'fortnight': return 'Last 14 days';
    case 'month': return n === 1 ? 'Last 30 days' : `Last ${n} months`;
    case 'quarter': return n === 1 ? 'Last 3 months' : `Last ${n * 3} months`;
    case 'year': return n === 1 ? 'Last 12 months' : `Last ${n} years`;
  }
}

/** Day words as people type them: "yesterdays'", "yday", "yesteday", "todays", "tdy"… */
function dayWord(tok: string): 'today' | 'yesterday' | undefined {
  if (/^(yesterdays?|yday|ydays|yest|ystrdy|ystday)$/.test(tok)) return 'yesterday';
  if (/^(todays?|tdy|tday)$/.test(tok)) return 'today';
  if (tok.length >= 7 && tok.startsWith('yes') && levenshtein(tok.replace(/s$/, ''), 'yesterday') <= 2) return 'yesterday';
  if (tok.length >= 4 && tok.length <= 6 && tok.startsWith('to') && levenshtein(tok.replace(/s$/, ''), 'today') <= 1 && tok !== 'total') return 'today';
  return undefined;
}

/** A time the request names that lies in the future ("tomorrow", "next week", "5 Dec" on 4 Dec): no data yet. */
export function futureTime(text: string, now: number): string | undefined {
  const r = parseTimeRaw(text, now);
  return r && 'future' in r ? r.future : undefined;
}

/** A request's time words in one spelling: "lastweek" → "last week", "this weeks'" → "this week", "yday" → "yesterday". */
function timeWords(text: string) {
  return normalise(text)
    .replace(/\b(last|past|previous|prior|this)[-\s]?(day|week|month|year|quarter|fortnight)(s?)\b/g, '$1 $2$3')
    .replace(/\bthis (week|month|year)s\b/g, 'this $1')
    .split(' ').map((tok) => dayWord(tok) ?? tok).join(' ');
}

/** The calendar periods a request names ("this week", "yesterday"), in the order typed. */
export const periodWords = (typed: string): Period[] => periodsIn(timeWords(repairQuery(typed).text));

type TimeHit = { from: number; to: number; label: string; day?: number };

function parseTimeRaw(text: string, now: number): TimeHit | { future: string } | undefined {
  // "lastday" / "lastweek" / "pastmonth" / "last-year" read like their spaced forms; "this weeks'" like "this week".
  const t = timeWords(text);
  const sod = startOfDay(now);
  const ahead = t.match(/\b(tomorrow|tmrw|tmr|day after tomorrow|next (?:day|week|month|year|quarter|fortnight|\d+ (?:days|weeks|months))|coming (?:week|month|days)|upcoming|later today|tonight onwards)\b/);
  if (ahead) return { future: ahead[0] };
  // Calendar dates and weekdays: "1 Dec", "Dec 1st", "1–3 Dec", "from 28 Nov to 2 Dec", "since Monday", "on Tuesday",
  // "2 days ago", "the day before yesterday". Read before the clock-time forms ("since 1 Dec" is not 01:00).
  const dated = parseDates(text, now);
  if (dated) return dated;
  // "Since yesterday"; "today and yesterday" (without "vs": that is two periods side by side) is the same window.
  if (/\bsince yesterday\b/.test(t) || (/\byesterday\b/.test(t) && /\btoday\b/.test(t))) return { from: sod - DAY, to: now, label: 'Since yesterday' };
  if (/\byesterday\b/.test(t)) return { from: sod - DAY, to: sod - 1, label: 'Yesterday', day: sod - DAY };
  // "This morning" before 6 AM is the morning so far: since midnight (never a window that ends before it starts).
  if (/\b(this morning|since morning)\b/.test(t)) return now >= sod + 6 * HOUR ? { from: sod + 6 * HOUR, to: now, label: 'Since 6 AM' } : { from: sod, to: now, label: 'Since midnight' };
  if (/\btoday\b|\btonight\b/.test(t)) return { ...todayWindow(now), day: sod };
  if (/\bthis week\b|\bwtd\b/.test(t)) {
    const d = new Date(sod);
    const back = (d.getDay() + 6) % 7; // Monday start
    return { from: sod - back * DAY, to: now, label: 'This week' };
  }
  if (/\bthis month\b|\bmtd\b|\bmonth to date\b/.test(t)) {
    const d = new Date(now); d.setDate(1); d.setHours(0, 0, 0, 0);
    return { from: d.getTime(), to: now, label: 'This month' };
  }
  if (/\bthis year\b|\bytd\b|\byear to date\b/.test(t)) {
    const d = new Date(now); d.setMonth(0, 1); d.setHours(0, 0, 0, 0);
    return { from: d.getTime(), to: now, label: 'This year' };
  }
  if (/\b(last|previous|prior) calendar month\b/.test(t)) {
    const end = new Date(now); end.setDate(1); end.setHours(0, 0, 0, 0);
    const start = new Date(end); start.setMonth(start.getMonth() - 1);
    return { from: start.getTime(), to: end.getTime() - 1, label: start.toLocaleDateString(LOCALE, { month: 'long', year: 'numeric' }) };
  }
  // "last 3 days", "past week", "previous quarter", "last year", "last couple of hours"…
  const m = t.match(/\b(?:last|past|previous|prior)\s+(?:(\d+|a|an|one|two|three|four|five|six|seven|ten|twelve|few|couple)\s+(?:of\s+)?)?(minute|min|hour|hr|day|week|fortnight|month|quarter|year)s?\b/);
  if (m) {
    const n = m[1] ? (NUM_WORDS[m[1]] ?? parseInt(m[1], 10)) : 1;
    const unit = unitOf(m[2]);
    return { from: now - n * UNIT_MS[unit], to: now, label: rollingLabel(n, unit) };
  }
  // Short forms: "24h", "7d", "2w", "3mo".
  const short = t.match(/\b(\d+)\s?(h|hrs?|d|w|wks?|mo|mos)\b/);
  if (short) {
    const n = parseInt(short[1], 10), unit = unitOf(short[2]);
    return { from: now - n * UNIT_MS[unit], to: now, label: rollingLabel(n, unit) };
  }
  // "since 14", "since 17:30", "since 6 pm": 24-hour unless AM / PM is given; minutes kept; a time later than now
  // means the most recent one (yesterday at that time).
  // Read from the raw text: normalising turns "17:30" into "17 30".
  const since = text.toLowerCase().match(/\bsince\s+(\d{1,2})(?:[:.](\d{2}))?\s*(?:([ap])\.?m\b\.?)?/);
  if (since) {
    let h = parseInt(since[1], 10);
    const min = since[2] ? parseInt(since[2], 10) : 0;
    const ap = since[3] && `${since[3]}m`;
    if (min > 59 || (ap ? h < 1 || h > 12 : h > 23)) return undefined;
    if (ap) h = (h % 12) + (ap === 'pm' ? 12 : 0);
    let from = sod + h * HOUR + min * 60_000;
    const shown = ap ? `${parseInt(since[1], 10)}${since[2] ? `:${since[2]}` : ''} ${ap.toUpperCase()}` : `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
    const yesterday = from > now;
    if (yesterday) from -= DAY;
    return { from, to: now, label: `Since ${shown}${yesterday ? ' yesterday' : ''}` };
  }
  return undefined;
}

const MONTH_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?';
const ORD = '(\\d{1,2})(?:st|nd|rd|th)?';
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const WEEKDAY_RE = '(sunday|monday|tuesday|wednesday|thursday|friday|saturday|(?<=\\b(?:on|since|last|this|from|between|to|till|until|and|before|after)\\s)(?:sun|mon|tues?|wed|thu(?:rs?)?|fri|sat))';
const monthOf = (m: string) => ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(m.slice(0, 3));
const dayLabel = (ts: number) => new Date(ts).toLocaleDateString(LOCALE, { weekday: 'short', day: 'numeric', month: 'short' });
const shortDay = (ts: number) => new Date(ts).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' });

/** Start of the calendar day `d` of month `m` (0-based): this year, or last year when that date is still ahead. */
function calendarDay(d: number, m: number, now: number, year?: number): number | 'future' | undefined {
  if (m < 0 || m > 11 || d < 1 || d > 31) return undefined;
  const at = (y: number) => { const x = new Date(y, m, d); return x.getMonth() === m ? x.getTime() : undefined; };
  const y = year ?? new Date(now).getFullYear();
  const ts = at(y);
  if (ts === undefined) return undefined;
  if (ts <= now) return ts;
  // A date a few weeks ahead was meant as a future date; one far ahead was last year's.
  return year !== undefined || ts - now < 62 * DAY ? 'future' : at(y - 1);
}

/** The most recent `weekday` on or before today (today itself when it is that day; "last Monday" on a Monday is a week ago). */
function weekdayBack(name: string, now: number, last: boolean): number {
  const want = WEEKDAYS.indexOf(name.slice(0, 3));
  const sod = startOfDay(now);
  let back = (new Date(sod).getDay() - want + 7) % 7;
  if (back === 0 && last) back = 7;
  return sod - back * DAY;
}

interface DayAtom { at: number; end: number; day: number | 'future'; word: string }

/** Calendar days named in the text, in order: dates, weekdays, "N days ago", and today / yesterday when paired. */
function dayAtoms(t: string, now: number): DayAtom[] {
  const atoms: DayAtom[] = [];
  const add = (re: RegExp, f: (m: RegExpMatchArray) => number | 'future' | undefined) => {
    for (const m of t.matchAll(re)) {
      const at = m.index!, end = at + m[0].length;
      if (atoms.some((a) => at < a.end && end > a.at)) continue;
      const day = f(m);
      if (day !== undefined) atoms.push({ at, end, day, word: m[0].trim() });
    }
  };
  const sod = startOfDay(now);
  add(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g, (m) => calendarDay(+m[3], +m[2] - 1, now, +m[1]));
  add(new RegExp(`\\b${ORD}\\s*(?:of\\s+)?${MONTH_RE}(?:\\s+(\\d{4}))?\\b`, 'g'), (m) => calendarDay(+m[1], monthOf(m[2]), now, m[3] ? +m[3] : undefined));
  add(new RegExp(`\\b${MONTH_RE}\\s*${ORD}(?:\\s+(\\d{4}))?\\b`, 'g'), (m) => calendarDay(+m[2], monthOf(m[1]), now, m[3] ? +m[3] : undefined));
  add(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?\b/g, (m) => calendarDay(+m[1], +m[2] - 1, now, m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : undefined));
  add(/\b(?:the\s+)?day before yesterday\b/g, () => sod - 2 * DAY);
  add(/\b(\d+|a|one|two|three|four|five|six|seven|ten|twelve|few|couple)\s+(day|week)s?\s+(?:ago|back)\b/g, (m) => sod - (NUM_WORDS[m[1]] ?? parseInt(m[1], 10)) * (m[2] === 'week' ? 7 : 1) * DAY);
  add(new RegExp(`\\b(last\\s+)?${WEEKDAY_RE}\\b`, 'g'), (m) => weekdayBack(m[2], now, !!m[1]));
  if (!atoms.length) return atoms;
  add(/\btoday\b/g, () => sod);
  add(/\byesterday\b/g, () => sod - DAY);
  return atoms.sort((a, b) => a.at - b.at);
}

/** Bare day numbers that share a month with the date next to them: "1-3 Dec", "Dec 1 to 3", "between 28 and 30 Nov". */
const SHARED_MONTH = [
  new RegExp(`\\b${ORD}\\s*(?:-|to|till|until|through|and)\\s*${ORD}\\s*(?:of\\s+)?${MONTH_RE}\\b`, 'g'),
  new RegExp(`\\b${MONTH_RE}\\s*${ORD}\\s*(?:-|to|till|until|through|and)\\s*${ORD}\\b`, 'g'),
];

function parseDates(raw: string, now: number): TimeHit | { future: string } | undefined {
  const t = raw.toLowerCase().replace(/[–—]/g, '-').replace(/[’',!?()]/g, ' ').replace(/\s+/g, ' ').split(' ').map((w) => dayWord(w) ?? w).join(' ');
  const end = (day: number) => Math.min(now, day + DAY - 1);
  const range = (a: number, b: number, word: string): TimeHit | { future: string } => {
    const [from, to] = a <= b ? [a, b] : [b, a];
    if (from > now) return { future: word };
    const label = from === to ? dayLabel(from)
      : new Date(from).getMonth() === new Date(to).getMonth() ? `${new Date(from).getDate()}–${shortDay(to)}` : `${shortDay(from)} – ${shortDay(to)}`;
    return { from, to: end(to), label, ...(from === to ? { day: from } : {}) };
  };
  for (const re of SHARED_MONTH) {
    const m = [...t.matchAll(re)][0];
    if (!m) continue;
    const [d1, d2, mon] = re === SHARED_MONTH[0] ? [+m[1], +m[2], m[3]] : [+m[2], +m[3], m[1]];
    const a = calendarDay(d1, monthOf(mon), now), b = calendarDay(d2, monthOf(mon), now);
    if (a === undefined || b === undefined) continue;
    if (a === 'future' || b === 'future') return a === 'future' ? { future: m[0] } : range(a, now, m[0]);
    return range(a, b, m[0]);
  }
  // "The weekend", "last weekend": Saturday and Sunday (the one under way, or the last one).
  const wk = t.match(/\b(?:(last|past|previous)\s+|this\s+|the\s+)?weekends?\b/);
  if (wk) {
    const sod = startOfDay(now), dow = new Date(sod).getDay();
    let sat = sod - ((dow + 1) % 7) * DAY; // the latest Saturday on or before today
    if (wk[1] && (dow === 6 || dow === 0)) sat -= 7 * DAY;
    return { from: sat, to: Math.min(now, sat + 2 * DAY - 1), label: `Weekend · ${new Date(sat).getDate()}–${shortDay(sat + DAY)}` };
  }
  const atoms = dayAtoms(t, now);
  if (!atoms.length) return undefined;
  const [first, second] = atoms;
  if (first.day === 'future') return { future: first.word };
  const sod = startOfDay(now);
  // Two days joined by "to", "-", "and", "till"…: a range.
  if (second && /^\s*(?:-|to|till|until|through|thru|and)\s*$/.test(t.slice(first.end, second.at))) {
    if (second.day === 'future') return range(first.day, sod, `${first.word} – ${second.word}`);
    return range(first.day, second.day, `${first.word} – ${second.word}`);
  }
  const before = t.slice(Math.max(0, first.at - 12), first.at);
  if (/\b(since|from|after)\s+(?:last\s+)?$/.test(before)) {
    const from = /\bafter\s+$/.test(before) ? first.day + DAY : first.day;
    return from > now ? { future: first.word } : { from, to: now, label: `Since ${dayLabel(first.day)}` };
  }
  if (/\b(until|till|up to|upto|before)\s+$/.test(before)) {
    const to = /\bbefore\s+$/.test(before) ? first.day - 1 : end(first.day);
    return { from: 0, to, label: `Until ${dayLabel(first.day)}` };
  }
  if (first.day === sod) return undefined; // plain "today": the existing reading (Today, or Last 24h after midnight)
  if (first.day === sod - DAY) return undefined; // plain "yesterday"
  return range(first.day, first.day, first.word);
}

type Bounds = Pick<Scope, 'minAmount' | 'maxAmount' | 'minExclusive' | 'maxExclusive'>;
const AMOUNT = '(?:rs\\.?|inr|₹)?\\s*(\\d+(?:\\.\\d+)?)\\s*(k|l|lakhs?|lacs?|cr|crores?)?\\b(?!\\s*(?:days?|hours?|hrs?|h|weeks?|wks?|months?|years?|mins?|minutes?|am|pm|%|pts?|points?)\\b)';
/** Which way a bound points, and whether the amount itself is in: "above" leaves ₹5,000 out, "at least" keeps it. */
const BOUND: [RegExp, 'min' | 'max', boolean][] = [
  [/^(?:no|not) more than$|^at most$|^up ?to$|^max(?:imum)?$|^<=$/, 'max', false],
  [/^(?:no|not) less than$|^at least$|^min(?:imum)?$|^>=$/, 'min', false],
  [/^(?:more|greater|higher|bigger) than$|^over$|^above$|^>$/, 'min', true],
  [/^(?:less|fewer|lower|smaller) than$|^under$|^below$|^<$/, 'max', true],
];
/**
 * Amount bounds as written: "above ₹5,000" (strict), "at least 5k", "up to ₹1,00,000", "between ₹500 and ₹5,000".
 * Digit-grouping commas, Indian or western, are read as one number. A number followed by a time unit ("over 7 days")
 * is a period, not an amount.
 */
function parseAmount(raw: string): Bounds {
  const t = normalise(raw.replace(/(\d),(?=\d)/g, '$1'));
  const value = (n: string, u?: string) => {
    let v = parseFloat(n);
    if (u === 'k') v *= 1e3; else if (u && /^(l|lakh|lac)/.test(u)) v *= 1e5; else if (u && /^cr/.test(u)) v *= 1e7;
    return Math.round(v);
  };
  const out: Bounds = {};
  const between = t.match(new RegExp(`\\bbetween\\s*${AMOUNT}\\s*(?:and|to|-)\\s*${AMOUNT}`));
  if (between) {
    const [a, b] = [value(between[1], between[2]), value(between[3], between[4])].sort((x, y) => x - y);
    return { minAmount: a, maxAmount: b };
  }
  const re = new RegExp(`(?:\\b((?:no|not) more than|(?:no|not) less than|at least|at most|up ?to|(?:more|greater|higher|bigger|less|fewer|lower|smaller) than|over|above|under|below|minimum|maximum|min|max)\\b|(>=|<=|>|<))\\s*${AMOUNT}`, 'g');
  for (const m of t.matchAll(re)) {
    const op = (m[1] ?? m[2]).replace(/\s+/g, ' ');
    const hit = BOUND.find(([r]) => r.test(op));
    if (!hit) continue;
    const v = value(m[3], m[4]);
    if (hit[1] === 'min') { out.minAmount = v; out.minExclusive = hit[2] || undefined; } else { out.maxAmount = v; out.maxExclusive = hit[2] || undefined; }
  }
  for (const k of ['minExclusive', 'maxExclusive'] as const) if (!out[k]) delete out[k];
  return out;
}

// ---------------------------------------------------------------- exclusions

/** Words that start an exclusion ("except Kestrel", "not on UPI", "other than Saffron Kitchen"). */
const EXCLUDING = ['except', 'excluding', 'exclude', 'excl', 'without', 'besides', 'other than', 'apart from', 'but not', 'anything but', 'everything but', 'all but', 'leaving out', 'not'];
/** Words that may lead into the names ("except on Kestrel", "other than in South"). */
const LEADING = new Set(['on', 'via', 'through', 'thru', 'from', 'in', 'at', 'for', 'the', 'any', 'by']);
/** Words that may join the names ("Kestrel and Nimbus", "Kestrel gateway or UPI"); a preposition only after one of these. */
const JOINING = new Set(['and', 'or', 'nor', 'gateway', 'gateways', 'region', 'regions', 'method', 'methods', 'merchant', 'merchants', 'bank', 'banks', 'payments', 'transactions']);
const NAME_WORDS = new Set([
  ...Object.values(ALL_VALUES).flatMap((vs) => vs.flatMap((v) => v.toLowerCase().split(' '))),
  'upi', 'card', 'cards', 'credit', 'debit', 'visa', 'mastercard', 'rupay', 'netbanking', 'net', 'banking', 'nb', 'wallet', 'wallets', 'northern', 'southern', 'eastern', 'western',
  // Outcomes: "payments that are not failed".
  'failed', 'failing', 'declined', 'pending', 'refunded', 'successful', 'succeeded', 'completed',
]);
const nameWord = (tok: string) => NAME_WORDS.has(tok) || (tok.length >= 5 && [...NAME_WORDS].some((w) => w.length >= 5 && levenshtein(tok, w) <= 1));

/**
 * Splits a request into what it includes and what it leaves out: "failed payments today except on Kestrel and
 * Nimbus" → kept "failed payments today", out "kestrel and nimbus". "Not" counts only when names follow it.
 */
export function splitExclusions(t: string): { kept: string; out: string } {
  const toks = t.split(' ');
  const keep: string[] = [], out: string[] = [];
  for (let i = 0; i < toks.length;) {
    const word = EXCLUDING.find((w) => toks.slice(i, i + w.split(' ').length).join(' ') === w);
    if (word) {
      // "except on Kestrel and Nimbus in South": the names, and the words joining them; "in South" applies to all.
      let j = i + word.split(' ').length;
      const span: string[] = [];
      let lead = true;
      while (j < toks.length) {
        const w = toks[j];
        if (nameWord(w)) lead = false;
        else if (/^(?:and|or|nor)$/.test(w)) lead = true;
        else if (!(lead ? LEADING.has(w) : JOINING.has(w))) break;
        span.push(w); j++;
      }
      while (span.length && !nameWord(span[span.length - 1]) && !/^(?:gateways?|regions?|methods?|merchants?|banks?)$/.test(span[span.length - 1])) { span.pop(); j--; }
      if (span.some(nameWord)) { out.push(...span); keep.push(' '); i = j; continue; }
    }
    keep.push(toks[i++]);
  }
  return { kept: keep.join(' ').replace(/\s+/g, ' ').trim(), out: out.join(' ') };
}

/** Words that belong to tasks, not to names: "reconcile the books" must not pick the merchant Lumen Books. */
const NOT_A_NAME = new Set(['books', 'bank', 'banks', 'payments', 'store', 'stores']);

/**
 * Finds known names in text, tolerant of case and of one typo in words of 5+ letters. A name also matches on
 * its own distinctive word ("kitchen" → Saffron Kitchen) when no other name shares that word.
 */
function findNames(t: string, names: readonly string[]): string[] {
  const tokens = t.split(' ');
  const words = names.map((n) => n.toLowerCase().split(' '));
  const shared = (w: string) => words.filter((ws) => ws.includes(w)).length > 1;
  const close = (tok: string, w: string) => tok === w || (w.length >= 5 && tok.length >= 5 && levenshtein(tok, w) <= 1);
  return names.filter((name, i) => {
    const lower = name.toLowerCase();
    if (t.includes(lower)) return true;
    const [first, ...rest] = words[i];
    if (tokens.some((tok) => close(tok, first))) return true;
    return rest.some((w) => w.length >= 5 && !NOT_A_NAME.has(w) && !shared(w) && tokens.some((tok) => close(tok, w) || close(tok, w + 's')));
  });
}

/**
 * What operators call a merchant instead of its name: its trade ("the pharmacy", "the gym", "our bookstore").
 * Each word stands for exactly one merchant here.
 */
export const MERCHANT_ALIASES: Record<string, string[]> = {
  'Saffron Kitchen': ['restaurant', 'restaurants', 'eatery', 'cafe', 'food merchant', 'food store', 'kitchen'],
  'Lumen Books': ['bookstore', 'bookshop', 'book store', 'book shop', 'books store', 'bookseller'],
  'Orbit Electronics': ['electronics', 'electronics store', 'gadget store', 'gadgets'],
  'Peak Fitness': ['gym', 'fitness', 'fitness studio'],
  'Monsoon Travels': ['travel agency', 'travel agent', 'travel merchant', 'travels', 'travel company'],
  'Quill Stationery': ['stationery', 'stationery store', 'stationer'],
  'Verde Grocers': ['grocery', 'groceries', 'grocery store', 'grocer', 'grocers', 'supermarket'],
  'Nova Pharmacy': ['pharmacy', 'chemist', 'drugstore', 'pharma'],
  'Cobalt Gaming': ['gaming', 'games store', 'game store'],
  'Tara Fashion': ['fashion', 'clothing', 'apparel', 'clothes store', 'boutique'],
};
const ALIAS_RE = Object.entries(MERCHANT_ALIASES).map(([m, words]) => [new RegExp(`\\b(${words.join('|')})\\b`), m] as const);

/** How often a name is mentioned (to tell "card vs card" from "card vs upi"). */
const mentionsOf = (t: string, name: string) => t.split(name.toLowerCase()).length - 1;

const METHOD_TOKENS: [RegExp, PaymentMethod | null][] = [
  [/^upi$/, 'UPI'], [/^(cards?|credit|debit|visa|mastercard|rupay)$/, 'Card'], [/^(netbanking|nb)$/, 'NetBanking'], [/^wallets?$/, 'Wallet'],
  [/^(cash|cod|cheques?|checks?|crypto\w*|bitcoin|btc|ethereum|bnpl|paylater)$/, null],
];
/** Payment methods named in order, duplicates kept; null marks a method this console does not track. */
function methodMentions(t: string): { term: string; method: PaymentMethod | null }[] {
  const toks = t.replace(/\bnet banking\b/g, 'netbanking').replace(/\b(credit|debit) cards?\b/g, '$1').replace(/\bpay later\b/g, 'paylater').split(' ');
  const out: { term: string; method: PaymentMethod | null }[] = [];
  for (const tok of toks) {
    const hit = METHOD_TOKENS.find(([re]) => re.test(tok));
    if (hit) out.push({ term: tok, method: hit[1] });
  }
  return out;
}

const ALL_OF: Record<CompareDim, readonly string[]> = { method: METHODS, merchant: MERCHANTS, gateway: GATEWAYS, region: REGIONS, bank: BANKS };
const KEY_OF: Record<CompareDim, FilterKey> = { method: 'methods', merchant: 'merchants', gateway: 'gateways', region: 'regions', bank: 'banks' };
const KIND_WORDS: [RegExp, CompareDim][] = [
  [/\b(merchants|sellers|stores|shops)\b/, 'merchant'], [/\b(gateways|processors|providers|psps|pgs|acquirers|aggregators|payment partners)\b/, 'gateway'],
  [/\b(banks|issuers)\b/, 'bank'], [/\bregions\b/, 'region'], [/\b(methods|payment methods|payment types)\b/, 'method'],
];
const EVERYONE = /\b(all|every|each|other|others|rest|everyone|everybody|peers|field)\b/;
/** "How is X doing?" and its everyday variants: X is the subject, not a filter. */
export const HEALTH = /\b(how (is|are|s|was|were)|doing|performing|performance|health|healthy|status of|status|update on|check on|success rates?|whats? (up|going on|happening) with|what is (up|going on|happening) with)\b/;
/** Nothing but one name (plus a period and filler): "upi", "north region today", "meridian bank last 7 days". Asking
 *  for "card payments" or "upi transactions" is a request to see them, not a question about how the method is doing. */
export function bare(t: string, named: [CompareDim, string[]][]) {
  const words = named.flatMap(([, v]) => v).flatMap((v) => v.toLowerCase().split(' '));
  if (!words.length) return false;
  const rest = t.split(' ').filter((w) => w && !words.includes(w) && !/^(the|a|an|my|our|methods?|banks?|regions?|today|yesterday|this|last|past|week|weeks|month|months|days?|hours?|\d+|now|please|show|me|for|of|on|in|via|through|by|all|upis?|cards?|net|banking|nb|wallets?)$/.test(w));
  return rest.length === 0;
}

function fieldCompare(t: string, named: [CompareDim, string[]][]): Entities['compare'] {
  const kind = KIND_WORDS.find(([re]) => re.test(t))?.[1];
  const one = named.filter(([, v]) => v.length === 1);
  // The kind is the plural that was typed ("all merchants"), else the kind of the one name given ("X vs the rest").
  const dim = kind ?? (EVERYONE.test(t) && one.length === 1 ? one[0][0] : undefined);
  if (!dim) return undefined;
  const focus = named.find(([d, v]) => d === dim && v.length === 1)?.[1][0];
  return { dim, values: focus ? [focus, ...ALL_OF[dim].filter((v) => v !== focus)] : [...ALL_OF[dim]], ...(focus ? { focus } : {}) };
}

// ---- questions with one answer: "top merchant this month", "which gateway fails most", "how many refunds today" ----

const DIM_NOUN: [string, CompareDim][] = [
  ['merchants?|sellers?|stores?|shops?', 'merchant'], ['gateways?|processors?|providers?|psps?|pgs?|acquirers?', 'gateway'],
  ['banks?|issuers?', 'bank'], ['regions?', 'region'], ['methods?|payment types?|payment modes?|payment options?', 'method'],
];
const NOUN = DIM_NOUN.map(([re]) => re).join('|');
/** Superlatives by what they ask for: an amount (top / bottom), quality (best / worst), speed or traffic. */
const SUPER: [string, 'high' | 'low' | 'good' | 'bad' | 'fast' | 'slow' | 'busy' | 'quiet'][] = [
  ['best|strongest|healthiest|most reliable', 'good'], ['worst|weakest|poorest|least reliable|underperforming|struggling', 'bad'],
  ['fastest|quickest', 'fast'], ['slowest', 'slow'], ['busiest', 'busy'], ['quietest', 'quiet'],
  ['top|biggest|largest|highest|most|leading|greatest|maximum|number one|no 1', 'high'], ['bottom|smallest|lowest|least|fewest|minimum', 'low'],
];
const SUPER_RE = SUPER.map(([re]) => re).join('|');
/** Words that may sit between a superlative and its noun: "top 3 merchants", "best performing card gateway". */
const BETWEEN = '(?:\\d+|one|two|three|four|five|ten|performing|selling|earning|grossing|failing|rated|card|upi|wallet|netbanking|payment|north|south|east|west)';
const RANK_RES = [
  new RegExp(`\\b(${SUPER_RE})\\b(?:\\s+${BETWEEN}){0,2}\\s+(${NOUN})\\b`),
  new RegExp(`\\b(?:which|what)\\s+(${NOUN})\\b.*?\\b(${SUPER_RE})\\b`),
  new RegExp(`\\b(${NOUN})\\s+(?:with|having|that has|that have)\\s+(?:the\\s+)?(${SUPER_RE})\\b`),
];
/** What a ranking ranks by, most specific first: failures before success rate, both before revenue. */
const MEASURE_WORDS: [RegExp, MeasureKey][] = [
  [/\b(fail(?!over)\w*|declin\w*|errors?|unsuccessful)\b/, 'failures'],
  [/\b(success(?:ful)?(?: rates?)?|approval(?: rates?)?|conversion|reliab\w*|uptime|perform\w*|health\w*)\b/, 'success'],
  [/\b(latency|speed|response times?|fast\w*|slow\w*|quick\w*)\b/, 'latency'],
  [/\b(revenue|sales|sell\w*|gmv|earn\w*|income|money|turnover)\b/, 'revenue'],
  [/\b(?:(?:most|fewest|least|more|number of|count of|by)\s+(?:payments?|transactions?|txns?|orders?)|busiest|quietest|traffic)\b/, 'payments'],
];
const NUMBER: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, ten: 10 };

/** The measure the words name ("by success rate" wins over any other word), if any. */
export function measureIn(t: string): MeasureKey | undefined {
  const by = t.match(/\b(?:by|on|for|in terms of)\s+(?:the\s+)?((?:\w+\s*){1,3})/g);
  for (const phrase of by ?? []) { const m = MEASURE_WORDS.find(([re]) => re.test(phrase))?.[1]; if (m) return m; }
  return MEASURE_WORDS.find(([re]) => re.test(t))?.[1];
}

/** "rank the gateways by latency": a ranking with no superlative puts the highest value first. */
export function rankOf(t: string): Rank | undefined {
  const m = measureIn(t);
  return m ? { by: m } : undefined;
}

function questionOf(t: string): Question | undefined {
  // "Fastest growing", "most improved": a trend over time, not a ranking this console can make honestly. "Most
  // refunds" or "most disputes" ranks records it cannot split this way: the task's own view answers instead.
  const unrankable = /\b(grow\w*|shrink\w*|improv\w*|refund\w*|disput\w*|chargebacks?|settle\w*|fraud\w*|risk\w*|suspicious)\b/.test(t);
  for (const re of unrankable ? [] : RANK_RES) {
    const hit = t.match(re);
    if (!hit) continue;
    const [a, b] = re === RANK_RES[0] ? [hit[1], hit[2]] : [hit[2], hit[1]];
    const sup = SUPER.find(([w]) => new RegExp(`^(?:${w})$`).test(a))![1];
    const dim = DIM_NOUN.find(([w]) => new RegExp(`^(?:${w})$`).test(b))![1];
    const said = measureIn(t);
    const by: MeasureKey = sup === 'fast' || sup === 'slow' ? 'latency' : sup === 'busy' || sup === 'quiet' ? 'payments'
      : said ?? (sup === 'good' || sup === 'bad' ? 'success' : 'revenue');
    const good = MEASURES[by].good;
    const low = sup === 'low' || sup === 'fast' || sup === 'quiet' || (sup === 'good' && good === 'low') || (sup === 'bad' && good === 'high');
    const nHit = t.match(new RegExp(`\\b(?:(?:${SUPER_RE})\\s+(\\d+|${Object.keys(NUMBER).join('|')})|(\\d+|${Object.keys(NUMBER).join('|')})\\s+(?:${SUPER_RE}))\\b`));
    const nWord = nHit?.[1] ?? nHit?.[2];
    const n = nWord ? NUMBER[nWord] ?? Number(nWord) : undefined;
    return { kind: 'rank', dim, rank: { by, ...(low ? { low: true } : {}), ...(n && n > 1 ? { n } : {}) } };
  }
  const count = t.match(/\b(?:how many|number of|count of|total number of)\b(.*)/);
  if (count) {
    const rest = count[1];
    if (/\b(disput\w*|chargebacks?|cbs?)\b/.test(rest)) return { kind: 'count', what: 'disputes', ...(/\bopen\b/.test(t) ? { open: true } : {}) };
    if (/\brefunds?\b/.test(rest)) return { kind: 'count', what: 'refunds', ...(/\bpending\b/.test(t) ? { open: true } : {}) };
    if (/\b(payments?|transactions?|txns?|orders?|fail\w*|declin\w*|pending|refunded|successful)\b/.test(rest)) return { kind: 'count', what: 'payments' };
  }
  return undefined;
}

export function extractEntities(typed: string, now: number): Entities {
  const text = repairQuery(typed).text;
  const full = normalise(text);
  // Names after "except" / "not on" / "other than" are left out, never filtered to; everything else reads as usual.
  const { kept: t, out: tOut } = splitExclusions(full);
  const scope: Scope = {};
  const mentions: Entities['mentions'] = [];

  // "Today vs yesterday", "week over week": two periods side by side; the view's own period spans both.
  const periods = periodPair(timeWords(text));
  const time = parseTime(text, now);
  if (periods) {
    const w = pairScope(periods, now);
    Object.assign(scope, w);
    mentions.push({ key: 'timeLabel', label: w.timeLabel! });
  } else if (time) {
    Object.assign(scope, { from: time.from, to: time.to, timeLabel: time.label, live: time.live, rolling: time.rolling, ...(time.day !== undefined ? { day: time.day } : {}) });
    mentions.push({ key: 'timeLabel', label: time.label });
  }

  const namesIn = (x: string): Record<FilterKey, string[]> => {
    const merchants = x ? findNames(x, MERCHANTS) : [];
    if (x) for (const [re, m] of ALIAS_RE) if (re.test(x) && !merchants.includes(m)) merchants.push(m);
    merchants.sort((a, b) => MERCHANTS.indexOf(a as typeof MERCHANTS[number]) - MERCHANTS.indexOf(b as typeof MERCHANTS[number]));
    return {
      methods: METHOD_WORDS.filter(([re]) => re.test(x)).map(([, m]) => m), regions: REGION_WORDS.filter(([re]) => re.test(x)).map(([, r]) => r),
      gateways: x ? findNames(x, GATEWAYS) : [], banks: x ? findNames(x, BANKS) : [], merchants,
    };
  };
  const named = namesIn(t);
  const outNames = namesIn(tOut);
  /** A filter's chips; an exclusion ("except Kestrel") filters to every other value and says "Not Kestrel gateway". */
  const setList = (k: FilterKey, label: (v: string) => string) => {
    const out = outNames[k].filter((v) => !named[k].includes(v));
    if (named[k].length) {
      (scope as Record<string, unknown>)[k] = named[k].filter((v) => !out.includes(v));
      named[k].forEach((v) => mentions.push({ key: k, label: label(v), value: v }));
    } else if (out.length && out.length < ALL_VALUES[k].length) {
      (scope as Record<string, unknown>)[k] = allBut(k, out);
      scope.exclude = { ...scope.exclude, [k]: out };
      out.forEach((v) => mentions.push({ key: k, label: `Not ${valueLabel(k, v)}`, value: v, not: true }));
    }
  };
  const methods = named.methods;
  setList('methods', (m) => m);

  const compareAsked = /\b(vs|versus|v|compare\w*|against|between)\b/.test(t);
  const ignored: NonNullable<Entities['ignored']> = [];
  let rest = t;
  for (const re of UNSUPPORTED_METHODS) {
    const m = rest.match(re);
    if (!m) continue;
    rest = rest.replace(re, ' '); // "cash on delivery" is reported once, not again as "cash"
    ignored.push({ term: m[0], note: compareAsked
      ? `“${m[0]}” isn't a payment method this console tracks (UPI, Card, NetBanking, Wallet)`
      : `“${m[0]}” isn't a tracked digital method — showing ${methods.length ? `${methods.join(' and ')} only` : 'all methods'}` });
  }

  const regions = named.regions;
  setList('regions', (r) => `${r} region`);

  // Words like "refund" or "settle" must not become a status filter; only explicit status adjectives do.
  // An outcome left out ("not failed") keeps every other outcome, each named.
  const statusesIn = (x: string) => STATUS_WORDS.filter(([re]) => re.test(x)).map(([, s]) => s);
  const outStatuses = tOut ? statusesIn(tOut) : [];
  const said = statusesIn(t);
  const statuses = said.length ? said : outStatuses.length ? (['success', 'failed', 'pending', 'refunded'] as TxStatus[]).filter((x) => !outStatuses.includes(x)) : [];
  if (statuses.length) { scope.statuses = statuses; statuses.forEach((s) => mentions.push({ key: 'statuses', label: s[0].toUpperCase() + s.slice(1), value: s })); }

  const gateways = named.gateways;
  setList('gateways', (g) => `${g} gateway`);

  const banks = named.banks;
  setList('banks', (b) => b);

  const merchants = named.merchants;
  setList('merchants', (m) => m);

  // Amounts as typed: "above ₹5,000" keeps its meaning (strictly above), and bounds that contradict each other are
  // kept as typed (the header says no payment can meet them) rather than dropped or swapped.
  Object.assign(scope, parseAmount(text));
  if (scope.minAmount !== undefined) mentions.push({ key: 'minAmount', label: minLabel(scope) });
  if (scope.maxAmount !== undefined) mentions.push({ key: 'maxAmount', label: maxLabel(scope) });

  const strong = [...text.toLowerCase().matchAll(URGENT_STRONG)].map((m) => m[0]);
  const weak = [...text.toLowerCase().matchAll(URGENT_WEAK)].map((m) => m[0]);
  const urgency: Urgency = strong.length || weak.length >= 2 ? 2 : weak.length ? 1 : 0;
  if (urgency) mentions.push({ key: 'urgency', label: urgency === 2 ? 'Urgent' : 'Time-sensitive' });

  // Comparisons: two or more distinct values of one dimension. Prefer the dimension whose names sit around "vs".
  let compare: Entities['compare'];
  let compareIssue: Entities['compareIssue'];
  const candidates: [CompareDim, string[]][] = [['method', methods], ['merchant', merchants], ['gateway', gateways], ['region', regions], ['bank', banks]];
  const many = candidates.filter(([, v]) => v.length >= 2);
  const vsAt = t.search(/\b(vs|versus|v|against)\b/);
  const around = (vals: string[]) => vsAt >= 0 && vals.some((v) => t.lastIndexOf(v.toLowerCase(), vsAt) >= 0) && vals.some((v) => t.indexOf(v.toLowerCase(), vsAt) > vsAt);
  const best = many.find(([, v]) => around(v)) ?? many[0];
  // Values in the order they were typed: "Lumen Books vs Saffron Kitchen" shows Lumen Books first.
  const at = (v: string) => {
    const lower = v.toLowerCase();
    const re = METHOD_WORDS.find(([, m]) => m === v)?.[0];
    const i = re ? t.search(re) : t.indexOf(lower);
    return i >= 0 ? i : Math.min(...lower.split(' ').map((w) => (t.indexOf(w) < 0 ? Infinity : t.indexOf(w))));
  };
  // "Compare Lumen Books with all merchants", "Kestrel vs the other gateways", "rank the merchants": one value (or
  // none) against every value of its kind, the named one first.
  const field = !best && (compareAsked || /\b(rank\w*|stack up|league)\b/.test(t)) ? fieldCompare(t, candidates) : undefined;
  if (best) compare = { dim: best[0], values: [...best[1]].sort((a, b) => at(a) - at(b)) };
  else if (field) {
    // "Compare the gateways except Kestrel": the ones left.
    const out = scope.exclude?.[KEY_OF[field.dim]] ?? [];
    const values = field.values.filter((v) => !out.includes(v));
    if (values.length >= 2) compare = { ...field, values };
  }
  else if (!compareAsked && !merchants.length && !gateways.length && (HEALTH.test(t) || bare(t, candidates))) {
    // "How is UPI doing?", "Meridian Bank success rate", or just "upi": one method, bank or region is the subject,
    // so it is read against the rest of its kind ("UPI ranks 2nd of 4 methods"). "How are the regions (or my
    // merchants) doing?" ranks them all. One merchant or gateway has a view of its own (merchant / gateway health).
    const one = candidates.filter(([, v]) => v.length === 1);
    const kind = KIND_WORDS.find(([re]) => re.test(t))?.[1];
    if (one.length === 1) compare = { dim: one[0][0], values: [one[0][1][0], ...ALL_OF[one[0][0]].filter((v) => v !== one[0][1][0])], focus: one[0][1][0] };
    else if (!one.length && kind && kind !== 'gateway' && HEALTH.test(t)) compare = { dim: kind, values: [...ALL_OF[kind]] };
  }
  else if (compareAsked) {
    const said = methodMentions(t);
    const known = [...new Set(said.map((m) => m.method).filter((m): m is PaymentMethod => !!m))];
    const untracked = said.filter((m) => !m.method).map((m) => m.term);
    if (said.length >= 2 && untracked.length) compareIssue = { kind: 'unsupported', dim: 'method', terms: [...new Set(untracked)], known };
    else if (said.length >= 2) compareIssue = { kind: 'duplicate', dim: 'method', terms: known, known };
    else {
      // One recognised name on one side of "vs": the same name twice, or an unknown second name.
      const single = candidates.find(([, v]) => v.length === 1);
      // A name of one kind on each side of "vs" ("Kestrel vs Meridian Bank": a gateway and a bank) is not a
      // comparison of peers: no issue here, and the conversation asks which comparison is meant.
      const sides = candidates.filter(([, v]) => v.length === 1).map(([, v]) => at(v[0]));
      const twoKinds = sides.some((i) => i < vsAt) && sides.some((i) => i > vsAt) && !candidates.some(([, v]) => v.length === 1 && mentionsOf(t, v[0].toLowerCase()) >= 2);
      if (single && vsAt >= 0 && !twoKinds) {
        const name = single[1][0];
        compareIssue = { kind: mentionsOf(t, name.toLowerCase()) >= 2 || (single[0] === 'method' && said.length >= 2) ? 'duplicate' : 'single', dim: single[0], terms: [name], known: [name] };
      }
    }
  }

  const tokens = tokenize(text);
  const areas = AREAS.filter((a) => tokens.some((tok) => a.roots.some((r) => matchRoot(tok, r) > 0))).map((a) => a.id);
  const focus = { areas, terms: [...new Set(tokens.filter((tok) => tok.length >= 4))] };

  // A period comparison is the comparison: the names around it are its filters ("Saffron Kitchen's card success rate").
  if (periods) { compare = undefined; compareIssue = undefined; }

  // "Top merchant this month", "which gateway fails most", "is Kestrel the best gateway?": a ranking of one kind by
  // a measure. The names of that kind typed are the field ("best of UPI and card"); one name is ranked against all.
  // "Rank the gateways by latency" ranks by the measure named. Nothing about the future is answered from the past.
  const question = periods || compareIssue || /\b(will|going to|tomorrow|next)\b/.test(t) ? undefined : questionOf(t);
  if (question?.kind === 'rank' && (!compare || compare.dim === question.dim)) {
    const k = KEY_OF[question.dim];
    const out = scope.exclude?.[k] ?? [];
    const said = named[k].filter((v) => !out.includes(v));
    if (compare) compare = { ...compare, rank: question.rank };
    else if (said.length >= 2) compare = { dim: question.dim, values: said, rank: question.rank };
    else if (said.length === 1) compare = { dim: question.dim, values: [said[0], ...ALL_OF[question.dim].filter((v) => v !== said[0])], focus: said[0], rank: question.rank };
    else compare = { dim: question.dim, values: ALL_OF[question.dim].filter((v) => !out.includes(v)), rank: question.rank };
  } else if (compare && !compare.rank && field) {
    const rank = rankOf(t);
    if (rank) compare = { ...compare, rank };
  }
  const asked = question?.kind === 'rank' && compare?.rank !== question.rank ? undefined : question;
  return { scope, urgency, urgencyTerms: [...strong, ...weak], compare, ...(compareIssue ? { compareIssue } : {}), ...(periods ? { periods } : {}), mentions, timeExplicit: !!time || !!periods, ...(ignored.length ? { ignored } : {}), focus, ...(asked ? { question: asked } : {}) };
}

/**
 * Filters the page shows that a newer (possibly half-typed) request no longer has — "Yesterday" while the user
 * is mid-way through retyping it. Live morph never applies such an edit; Enter does.
 */
export function droppedMentions(current: Entities, next: Entities): string[] {
  return current.mentions.filter((m) => !next.mentions.some((n) => n.key === m.key)).map((m) => m.label);
}

/**
 * A stable fingerprint of what a request filters by (chips, urgency, comparison, topics) — free of
 * timestamps, so "last week" → "last month" or "card" → "upi" is a change, but re-typing the same text is not.
 */
export function entitySignature(e: Entities): string {
  return JSON.stringify([e.mentions.map((m) => `${m.not ? '!' : ''}${m.key}:${m.value ?? m.label}`).sort(), e.urgency, e.compare?.values ?? [], e.periods ?? [], e.compareIssue ? [e.compareIssue.kind, ...e.compareIssue.terms] : [], e.focus?.areas ?? [], e.compare?.rank ?? null, e.question?.kind ?? null]);
}
