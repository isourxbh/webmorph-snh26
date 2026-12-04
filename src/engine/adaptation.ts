import type { IntentId } from './intents';
import { META } from './catalog';
import { tokenize } from './text';
import { BANKS, GATEWAYS, MERCHANTS, METHODS, REGIONS } from '../data/generate';

/**
 * Everything WebMorph learns from the user. Pure functions return a new object;
 * persistence (localStorage) is kept separate so the logic is unit-testable.
 */
export interface Learned {
  /** token → intent → learned weight (from clarifications / corrections). */
  vocab: Record<string, Partial<Record<IntentId, number>>>;
  /** intent → widget → weight in [-3, 3] (from 👍 / 👎 on widgets). */
  widgetWeights: Partial<Record<IntentId, Record<string, number>>>;
  pinned: Partial<Record<IntentId, string[]>>;
  hidden: Partial<Record<IntentId, string[]>>;
  /** How many supporting widgets the user tolerates per intent (lowered by "too cluttered"). */
  supportCap: Partial<Record<IntentId, number>>;
  /**
   * Passive interaction history. Used ONLY to suggest an intent (implicitIntent); it never
   * changes widget scores or layout order — only explicit controls (👍 👎 📌 ✕, Bring back) do.
   */
  interactions: { w: string; i: IntentId; ts: number }[];
  ratings: { i: IntentId; v: 1 | -1; ts: number; reason?: string }[];
}

export const emptyLearned = (): Learned => ({
  vocab: {}, widgetWeights: {}, pinned: {}, hidden: {}, supportCap: {}, interactions: [], ratings: [],
});

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/**
 * Words that never name a task: periods ("month", "yesterday"), question and ranking words ("which", "top", "most"),
 * filler, amounts, and the names of methods, regions, merchants, gateways and banks (filters, not tasks).
 */
const NOT_TASK = new Set([
  'today', 'yesterday', 'tomorrow', 'tonight', 'now', 'current', 'currently', 'recent', 'recently', 'latest', 'last', 'past', 'previous', 'next',
  'since', 'until', 'till', 'ago', 'during', 'hour', 'hours', 'day', 'days', 'week', 'weeks', 'weekly', 'month', 'months', 'monthly', 'year', 'years',
  'yearly', 'quarter', 'quarters', 'fortnight', 'morning', 'afternoon', 'evening', 'night', 'weekend', 'ytd', 'mtd', 'wtd', 'yday', 'min', 'mins', 'minute', 'minutes',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'january', 'february', 'march', 'april', 'may', 'june', 'july',
  'august', 'september', 'october', 'november', 'december',
  'which', 'what', 'who', 'whose', 'where', 'when', 'how', 'many', 'much', 'number', 'count', 'total', 'top', 'bottom', 'best', 'worst', 'most', 'least',
  'fewest', 'highest', 'lowest', 'biggest', 'largest', 'smallest', 'leading', 'strongest', 'weakest', 'fastest', 'slowest', 'busiest', 'quietest',
  'the', 'all', 'any', 'only', 'just', 'some', 'every', 'each', 'one', 'two', 'three', 'give', 'get', 'list', 'find', 'view', 'tell', 'about', 'there',
  'has', 'have', 'had', 'was', 'were', 'did', 'does', 'will', 'would', 'should', 'could', 'been', 'being', 'than', 'then', 'them', 'they', 'those', 'these',
  'into', 'over', 'under', 'above', 'below', 'between', 'more', 'less', 'very', 'really', 'also', 'still', 'again', 'okay', 'thanks', 'hey', 'hello',
  'rupees', 'inr', 'lakh', 'lakhs', 'crore', 'crores', 'except', 'excluding', 'without', 'not', 'other', 'others',
  'upi', 'card', 'cards', 'credit', 'debit', 'visa', 'mastercard', 'rupay', 'netbanking', 'net', 'banking', 'wallet', 'wallets',
  'north', 'south', 'east', 'west', 'northern', 'southern', 'eastern', 'western',
  ...[...MERCHANTS, ...GATEWAYS, ...BANKS, ...METHODS, ...REGIONS].flatMap((n) => tokenize(n)),
]);
/** A word that may name a task: worth learning from a pick, and worth reading back from what was learned. */
export const taskWord = (tok: string) => tok.length >= 3 && !/\d/.test(tok) && !NOT_TASK.has(tok);

/** The user told us what they meant: strengthen the query's task words → chosen intent. */
export function learnCorrection(l: Learned, query: string, intent: IntentId, wrongIntent?: IntentId | null): Learned {
  const vocab = { ...l.vocab };
  for (const tok of new Set(tokenize(query))) {
    if (!taskWord(tok)) continue;
    const entry = { ...(vocab[tok] ?? {}) };
    entry[intent] = clamp((entry[intent] ?? 0) + 1.5, 0, 5);
    if (wrongIntent && wrongIntent !== intent) entry[wrongIntent] = clamp((entry[wrongIntent] ?? 0) - 0.5, -2, 5);
    vocab[tok] = entry;
  }
  return { ...l, vocab };
}

export function recordInteraction(l: Learned, widget: string, intent: IntentId, ts = Date.now()): Learned {
  return { ...l, interactions: [...l.interactions, { w: widget, i: intent, ts }].slice(-300) };
}

export function rateWidget(l: Learned, intent: IntentId, widget: string, delta: number): Learned {
  const cur = l.widgetWeights[intent] ?? {};
  return { ...l, widgetWeights: { ...l.widgetWeights, [intent]: { ...cur, [widget]: clamp((cur[widget] ?? 0) + delta, -3, 3) } } };
}

function toggleIn(map: Partial<Record<IntentId, string[]>>, intent: IntentId, widget: string, on?: boolean) {
  const list = map[intent] ?? [];
  const has = list.includes(widget);
  const want = on ?? !has;
  return { ...map, [intent]: want ? [...new Set([...list, widget])] : list.filter((w) => w !== widget) };
}

export function togglePin(l: Learned, intent: IntentId, widget: string): Learned {
  const pinned = toggleIn(l.pinned, intent, widget);
  return { ...l, pinned, hidden: toggleIn(l.hidden, intent, widget, false) };
}

export function setHidden(l: Learned, intent: IntentId, widget: string, hidden: boolean): Learned {
  return { ...l, hidden: toggleIn(l.hidden, intent, widget, hidden), pinned: hidden ? toggleIn(l.pinned, intent, widget, false) : l.pinned };
}

/** Whole-layout feedback. "Too cluttered" lowers the supporting-widget budget for that task. */
export function rateLayout(l: Learned, intent: IntentId, v: 1 | -1, reason?: 'cluttered' | 'missing' | 'wrong-task', defaultCap = 4): Learned {
  let supportCap = l.supportCap;
  const cap = l.supportCap[intent] ?? defaultCap;
  if (reason === 'cluttered') supportCap = { ...supportCap, [intent]: Math.max(0, cap - 2) };
  if (reason === 'missing') supportCap = { ...supportCap, [intent]: Math.min(8, cap + 2) };
  return { ...l, supportCap, ratings: [...l.ratings, { i: intent, v, ts: Date.now(), reason }].slice(-100) };
}

/**
 * Implicit intent: infers what the user is doing from *what they touch*, not what they type.
 * Uses each widget's `signals` (e.g. clicking Error codes → investigate failures).
 */
export function implicitIntent(l: Learned, since: number, exclude?: IntentId): { intent: IntentId; score: number; evidence: string[] } | undefined {
  const scores = new Map<IntentId, { score: number; evidence: Set<string> }>();
  for (const x of l.interactions) {
    if (x.ts < since) continue;
    const sig = META[x.w]?.signals ?? {};
    for (const [intent, w] of Object.entries(sig) as [IntentId, number][]) {
      if (intent === exclude) continue;
      const cur = scores.get(intent) ?? { score: 0, evidence: new Set<string>() };
      cur.score += w;
      cur.evidence.add(META[x.w].title);
      scores.set(intent, cur);
    }
  }
  const best = [...scores.entries()].sort((a, b) => b[1].score - a[1].score)[0];
  if (!best || best[1].score < 3 || best[1].evidence.size < 2) return undefined;
  return { intent: best[0], score: best[1].score, evidence: [...best[1].evidence] };
}

// ---------------- persistence ----------------
const KEY = 'webmorph.learned.v1';

export function loadLearned(): Learned {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(KEY) : null;
    return raw ? { ...emptyLearned(), ...JSON.parse(raw) } : emptyLearned();
  } catch {
    return emptyLearned();
  }
}

export function saveLearned(l: Learned) {
  try { localStorage.setItem(KEY, JSON.stringify(l)); } catch { /* storage full or disabled */ }
}
