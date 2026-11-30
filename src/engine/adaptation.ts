import type { IntentId } from './intents';
import { META } from './catalog';
import { tokenize } from './text';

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
  interactions: { w: string; i: IntentId; ts: number }[];
  ratings: { i: IntentId; v: 1 | -1; ts: number; reason?: string }[];
}

export const emptyLearned = (): Learned => ({
  vocab: {}, widgetWeights: {}, pinned: {}, hidden: {}, supportCap: {}, interactions: [], ratings: [],
});

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** The user told us what they meant: strengthen query words → chosen intent. */
export function learnCorrection(l: Learned, query: string, intent: IntentId, wrongIntent?: IntentId | null): Learned {
  const vocab = { ...l.vocab };
  for (const tok of new Set(tokenize(query))) {
    if (tok.length < 3 || /^\d+$/.test(tok)) continue;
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

/** Recency-weighted usage of a widget while pursuing an intent (half-life 3 days). */
export function usageScore(l: Learned, intent: IntentId, widget: string, now = Date.now()): number {
  const halfLife = 3 * 24 * 3_600_000;
  let s = 0;
  for (const x of l.interactions) if (x.w === widget && x.i === intent) s += Math.pow(0.5, (now - x.ts) / halfLife);
  return s;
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
