import type { PaymentMethod, Region, TxStatus } from '../data/types';
import type { Scope } from '../data/query';
import { BANKS, GATEWAYS, MERCHANTS, startOfDay, todayWindow } from '../data/generate';
import { levenshtein, matchRoot, normalise, tokenize } from './text';
import { AREAS } from './catalog';

export type Urgency = 0 | 1 | 2;
export type CompareDim = 'method' | 'gateway' | 'region' | 'bank';

export interface Entities {
  scope: Scope;
  urgency: Urgency;
  urgencyTerms: string[];
  compare?: { dim: CompareDim; values: string[] };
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

/** Parse a time window. Returns undefined when the text names none. */
export function parseTime(text: string, now: number): { from: number; to: number; label: string; live?: boolean; rolling?: boolean } | undefined {
  const r = parseTimeRaw(text, now);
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

function parseTimeRaw(text: string, now: number): { from: number; to: number; label: string } | undefined {
  // "lastday" / "lastweek" / "pastmonth" / "last-year" read like their spaced forms.
  const t = normalise(text).replace(/\b(last|past|previous|prior|this)[-\s]?(day|week|month|year|quarter|fortnight)(s?)\b/g, '$1 $2$3');
  const sod = startOfDay(now);
  if (/\byesterday\b/.test(t)) return { from: sod - DAY, to: sod - 1, label: 'Yesterday' };
  if (/\b(this morning|since morning)\b/.test(t)) return { from: sod + 6 * HOUR, to: now, label: 'Since 6 AM' };
  if (/\btoday\b|\btonight\b/.test(t)) return todayWindow(now);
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
    return { from: start.getTime(), to: end.getTime() - 1, label: start.toLocaleDateString([], { month: 'long', year: 'numeric' }) };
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
  const since = t.match(/\bsince (\d{1,2})\s*(am|pm)?\b/);
  if (since) {
    let h = parseInt(since[1], 10) % 12;
    if (since[2] === 'pm') h += 12;
    return { from: sod + h * HOUR, to: now, label: `Since ${since[1]}${since[2] ?? ':00'}` };
  }
  return undefined;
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

/** Finds a known name in text; tolerant of case and one typo in names ≥ 5 letters. */
function findNames(t: string, names: readonly string[]): string[] {
  const tokens = t.split(' ');
  return names.filter((name) => {
    const lower = name.toLowerCase();
    if (t.includes(lower)) return true;
    const first = lower.split(' ')[0];
    return tokens.some((tok) => tok === first || (first.length >= 5 && tok.length >= 5 && levenshtein(tok, first) <= 1));
  });
}

export function extractEntities(text: string, now: number): Entities {
  const t = normalise(text);
  const scope: Scope = {};
  const mentions: Entities['mentions'] = [];

  const time = parseTime(text, now);
  if (time) {
    Object.assign(scope, { from: time.from, to: time.to, timeLabel: time.label, live: time.live, rolling: time.rolling });
    mentions.push({ key: 'timeLabel', label: time.label });
  }

  const methods = METHOD_WORDS.filter(([re]) => re.test(t)).map(([, m]) => m);
  if (methods.length) { scope.methods = methods; methods.forEach((m) => mentions.push({ key: 'methods', label: m, value: m })); }

  const ignored: NonNullable<Entities['ignored']> = [];
  let rest = t;
  for (const re of UNSUPPORTED_METHODS) {
    const m = rest.match(re);
    if (!m) continue;
    rest = rest.replace(re, ' '); // "cash on delivery" is reported once, not again as "cash"
    ignored.push({ term: m[0], note: `“${m[0]}” isn't a tracked digital method — showing ${methods.length ? `${methods.join(' and ')} only` : 'all methods'}` });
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
  if (merchants.length) { scope.merchants = merchants; merchants.forEach((m) => mentions.push({ key: 'merchants', label: m, value: m })); }

  const amt = parseAmount(t);
  if (amt.min !== undefined) { scope.minAmount = amt.min; mentions.push({ key: 'minAmount', label: `≥ ₹${amt.min.toLocaleString('en-IN')}` }); }
  if (amt.max !== undefined) { scope.maxAmount = amt.max; mentions.push({ key: 'maxAmount', label: `≤ ₹${amt.max.toLocaleString('en-IN')}` }); }

  const strong = [...text.toLowerCase().matchAll(URGENT_STRONG)].map((m) => m[0]);
  const weak = [...text.toLowerCase().matchAll(URGENT_WEAK)].map((m) => m[0]);
  const urgency: Urgency = strong.length || weak.length >= 2 ? 2 : weak.length ? 1 : 0;
  if (urgency) mentions.push({ key: 'urgency', label: urgency === 2 ? 'Urgent' : 'Time-sensitive' });

  let compare: Entities['compare'];
  const candidates: [CompareDim, string[]][] = [['method', methods], ['gateway', gateways], ['region', regions], ['bank', banks]];
  const best = candidates.find(([, v]) => v.length >= 2);
  if (best) compare = { dim: best[0], values: best[1] };

  const tokens = tokenize(text);
  const areas = AREAS.filter((a) => tokens.some((tok) => a.roots.some((r) => matchRoot(tok, r) > 0))).map((a) => a.id);
  const focus = { areas, terms: [...new Set(tokens.filter((tok) => tok.length >= 4))] };

  return { scope, urgency, urgencyTerms: [...strong, ...weak], compare, mentions, timeExplicit: !!time, ...(ignored.length ? { ignored } : {}), focus };
}

/**
 * A stable fingerprint of what a request filters by (chips, urgency, comparison, topics) — free of
 * timestamps, so "last week" → "last month" or "card" → "upi" is a change, but re-typing the same text is not.
 */
export function entitySignature(e: Entities): string {
  return JSON.stringify([e.mentions.map((m) => `${m.key}:${m.value ?? m.label}`).sort(), e.urgency, e.compare?.values ?? [], e.focus?.areas ?? []]);
}
