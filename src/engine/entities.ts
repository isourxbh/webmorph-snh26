import type { PaymentMethod, Region, TxStatus } from '../data/types';
import { LOCALE } from '../data/query';
import type { Scope } from '../data/query';
import { BANKS, GATEWAYS, MERCHANTS, METHODS, REGIONS, startOfDay, todayWindow } from '../data/generate';
import { levenshtein, matchRoot, normalise, tokenize } from './text';
import { AREAS } from './catalog';
import { repairQuery } from './spell';
import { pairScope, periodPair, periodsIn, type Period } from '../data/periods';

export type Urgency = 0 | 1 | 2;
export type CompareDim = 'method' | 'merchant' | 'gateway' | 'region' | 'bank';

export interface Entities {
  scope: Scope;
  urgency: Urgency;
  urgencyTerms: string[];
  /** `focus`: one value ranked against all the others ("compare Lumen Books with all merchants"). */
  compare?: { dim: CompareDim; values: string[]; focus?: string };
  /**
   * A comparison was asked for but cannot run as typed: the same value twice ("card vs card"), a method this
   * console does not track ("card vs cash"), or only one recognisable name ("saffron kitchen vs acme").
   */
  compareIssue?: { kind: 'duplicate' | 'unsupported' | 'single'; dim: CompareDim; terms: string[]; known: string[] };
  /** Two calendar periods side by side ("today vs yesterday"); the scope's own period then spans both. */
  periods?: [Period, Period];
  /** Human-readable chips ("Today", "Card", "Kestrel"…). */
  mentions: { key: keyof Scope | 'urgency' | 'focus'; label: string; value?: string }[];
  timeExplicit: boolean;
  /** Things the user asked to filter by that WebMorph cannot (e.g. cash): shown, never silently dropped. */
  ignored?: { term: string; note: string }[];
  /** Topic areas and words named in the request; the custom workspace is built from these. */
  focus?: { areas: string[]; terms: string[] };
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

function parseAmount(t: string): { min?: number; max?: number } {
  const unit = (n: string, u?: string) => {
    let v = parseFloat(n.replace(/,/g, ''));
    if (u === 'k') v *= 1e3; else if (u === 'l' || u === 'lakh' || u === 'lac') v *= 1e5; else if (u === 'cr') v *= 1e7;
    return v;
  };
  const out: { min?: number; max?: number } = {};
  const re = /(over|above|more than|greater than|at least|>=?|under|below|less than|<=?)\s*(?:rs\.?|inr|₹)?\s*([\d,]+(?:\.\d+)?)\s*(k|l|lakh|lac|cr)?\b/g;
  for (const m of t.matchAll(re)) {
    const v = unit(m[2], m[3]);
    if (/over|above|more|greater|least|>/.test(m[1])) out.min = v; else out.max = v;
  }
  return out;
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

export function extractEntities(typed: string, now: number): Entities {
  const text = repairQuery(typed).text;
  const t = normalise(text);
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

  const methods = METHOD_WORDS.filter(([re]) => re.test(t)).map(([, m]) => m);
  if (methods.length) { scope.methods = methods; methods.forEach((m) => mentions.push({ key: 'methods', label: m, value: m })); }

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

  const regions = REGION_WORDS.filter(([re]) => re.test(t)).map(([, r]) => r);
  if (regions.length) { scope.regions = regions; regions.forEach((r) => mentions.push({ key: 'regions', label: `${r} region`, value: r })); }

  // Words like "refund" or "settle" must not become a status filter; only explicit status adjectives do.
  const statuses = STATUS_WORDS.filter(([re]) => re.test(t)).map(([, s]) => s);
  if (statuses.length) { scope.statuses = statuses; statuses.forEach((s) => mentions.push({ key: 'statuses', label: s[0].toUpperCase() + s.slice(1), value: s })); }

  const gateways = findNames(t, GATEWAYS);
  if (gateways.length) { scope.gateways = gateways; gateways.forEach((g) => mentions.push({ key: 'gateways', label: `${g} gateway`, value: g })); }

  const banks = findNames(t, BANKS);
  if (banks.length) { scope.banks = banks; banks.forEach((b) => mentions.push({ key: 'banks', label: b, value: b })); }

  const merchants = findNames(t, MERCHANTS);
  for (const [re, m] of ALIAS_RE) if (re.test(t) && !merchants.includes(m)) merchants.push(m);
  merchants.sort((a, b) => MERCHANTS.indexOf(a as typeof MERCHANTS[number]) - MERCHANTS.indexOf(b as typeof MERCHANTS[number]));
  if (merchants.length) { scope.merchants = merchants; merchants.forEach((m) => mentions.push({ key: 'merchants', label: m, value: m })); }

  const amt = parseAmount(t);
  if (amt.min !== undefined) { scope.minAmount = amt.min; mentions.push({ key: 'minAmount', label: `≥ ₹${amt.min.toLocaleString('en-IN')}` }); }
  if (amt.max !== undefined) { scope.maxAmount = amt.max; mentions.push({ key: 'maxAmount', label: `≤ ₹${amt.max.toLocaleString('en-IN')}` }); }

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
  else if (field) compare = field;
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
      if (single && vsAt >= 0) {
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
  return { scope, urgency, urgencyTerms: [...strong, ...weak], compare, ...(compareIssue ? { compareIssue } : {}), ...(periods ? { periods } : {}), mentions, timeExplicit: !!time || !!periods, ...(ignored.length ? { ignored } : {}), focus };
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
  return JSON.stringify([e.mentions.map((m) => `${m.key}:${m.value ?? m.label}`).sort(), e.urgency, e.compare?.values ?? [], e.periods ?? [], e.compareIssue ? [e.compareIssue.kind, ...e.compareIssue.terms] : [], e.focus?.areas ?? []]);
}
