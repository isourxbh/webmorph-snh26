import type { PaymentMethod, Region, TxStatus } from '../data/types';
import type { Scope } from '../data/query';
import { BANKS, GATEWAYS, MERCHANTS, METHODS, REGIONS, startOfDay, todayWindow } from '../data/generate';
import { levenshtein, matchRoot, normalise, tokenize } from './text';
import { AREAS } from './catalog';
import { repairQuery } from './spell';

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

function parseTimeRaw(text: string, now: number): { from: number; to: number; label: string; day?: number } | undefined {
  // "lastday" / "lastweek" / "pastmonth" / "last-year" read like their spaced forms; "this weeks'" like "this week".
  const t = normalise(text)
    .replace(/\b(last|past|previous|prior|this)[-\s]?(day|week|month|year|quarter|fortnight)(s?)\b/g, '$1 $2$3')
    .replace(/\bthis (week|month|year)s\b/g, 'this $1')
    .split(' ').map((tok) => dayWord(tok) ?? tok).join(' ');
  const sod = startOfDay(now);
  if (/\bsince yesterday\b/.test(t)) return { from: sod - DAY, to: now, label: 'Since yesterday' };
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
  [/\b(merchants|sellers|stores|shops)\b/, 'merchant'], [/\b(gateways|processors|providers)\b/, 'gateway'],
  [/\b(banks|issuers)\b/, 'bank'], [/\bregions\b/, 'region'], [/\b(methods|payment methods|payment types)\b/, 'method'],
];
const EVERYONE = /\b(all|every|each|other|others|rest|everyone|everybody|peers|field)\b/;
/** "How is X doing?" and its everyday variants: X is the subject, not a filter. */
export const HEALTH = /\b(how (is|are|s|was|were)|doing|performing|performance|health|healthy|status of|update on|check on|success rates?)\b/;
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

  const time = parseTime(text, now);
  if (time) {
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

  return { scope, urgency, urgencyTerms: [...strong, ...weak], compare, ...(compareIssue ? { compareIssue } : {}), mentions, timeExplicit: !!time, ...(ignored.length ? { ignored } : {}), focus };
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
  return JSON.stringify([e.mentions.map((m) => `${m.key}:${m.value ?? m.label}`).sort(), e.urgency, e.compare?.values ?? [], e.compareIssue ? [e.compareIssue.kind, ...e.compareIssue.terms] : [], e.focus?.areas ?? []]);
}
