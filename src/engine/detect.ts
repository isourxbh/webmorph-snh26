import { INTENTS, INTENT_LIST, type IntentId } from './intents';
import { AREA_BY_ID } from './catalog';
import { extractEntities, type Entities } from './entities';
import { matchRoot, normalise, tokenize } from './text';
import type { Learned } from './adaptation';

export interface RankedIntent {
  intent: IntentId;
  score: number;
  /** Which words/signals contributed — shown in the "Why this layout?" panel. */
  evidence: { term: string; weight: number; fuzzy?: boolean }[];
}

export interface IntentResult {
  query: string;
  intent: IntentId | null;
  confidence: number;
  ranked: RankedIntent[];
  entities: Entities;
  /** True when we should ask instead of guessing. */
  needsClarification: boolean;
  /** Why we are asking, in plain words (shown on the clarification card). */
  clarifyReason?: string;
}

/** Below this confidence WebMorph asks instead of morphing. */
export const CLARIFY_BELOW = 0.55;
/** A guess resting only on typo-matches this weak is never trusted on its own. */
const WEAK_FUZZY = 2.5;

/**
 * Hybrid, explainable intent classifier:
 *  1. keyword roots with typo-tolerant prefix matching (weights per intent),
 *  2. phrase matches,
 *  3. entity-based evidence (a merchant name suggests merchant health, two methods + "vs" → compare…),
 *  4. vocabulary learned from the user's own corrections.
 * Scores are turned into a confidence from absolute strength × margin over the runner-up.
 * It asks for clarification when confidence is under 55 %, or when the only evidence is a weak typo-match.
 * A request that lists topics from two or more areas no single workflow covers (e.g. "latency, error codes
 * and refunds") becomes a custom workspace instead of being forced into one of the ten tasks.
 */
export function detectIntent(query: string, learned?: Learned, now = Date.now()): IntentResult {
  const tokens = tokenize(query);
  const norm = normalise(query);
  const entities = extractEntities(query, now);

  const ranked: RankedIntent[] = INTENT_LIST.map((def) => {
    const evidence: RankedIntent['evidence'] = [];
    for (const [root, w] of Object.entries(def.keywords)) {
      let best = 0, term = '';
      for (const tok of tokens) {
        const m = matchRoot(tok, root);
        if (m > best) { best = m; term = tok; }
      }
      if (best) evidence.push({ term: best < 1 ? `${term} (≈${root})` : term, weight: w * best, fuzzy: best < 1 });
    }
    for (const [phrase, w] of Object.entries(def.phrases ?? {})) {
      if (norm.includes(phrase)) evidence.push({ term: `“${phrase}”`, weight: w });
    }
    if (learned) {
      for (const tok of new Set(tokens)) {
        const w = learned.vocab[tok]?.[def.id];
        if (w) evidence.push({ term: `${tok} (learned)`, weight: w });
      }
    }
    return { intent: def.id, score: 0, evidence };
  });

  const boost = (id: IntentId, term: string, weight: number) => ranked.find((r) => r.intent === id)!.evidence.push({ term, weight });
  const s = entities.scope;
  if (s.statuses?.includes('failed')) boost('investigate_failures', 'status: failed', 1.5);
  // A merchant name is the subject of "how is X doing?", but only a filter in "process refunds for X":
  // it argues for merchant health strongly only when no other task has clear keyword evidence of its own.
  const otherTask = Math.max(0, ...ranked.filter((r) => r.intent !== 'merchant_health' && r.intent !== 'overview').map((r) => r.evidence.reduce((a, e) => a + e.weight, 0)));
  if (s.merchants?.length) {
    boost('merchant_health', `merchant: ${s.merchants[0]}`, otherTask >= 3 ? 0.75 : 2.5);
    // "Overview of Saffron Kitchen" is about the merchant, not the platform dashboard.
    boost('overview', 'a merchant was named', -3);
  }
  if (s.gateways?.length) boost('gateway_health', `gateway: ${s.gateways[0]}`, 1);
  if (entities.compare) boost('compare', `${entities.compare.values.join(' & ')}`, /\b(and|or|vs|versus|with)\b/.test(norm) ? 2.5 : 1);
  else if (entities.compareIssue) boost('compare', `compare ${entities.compareIssue.terms.join(' & ')}`, 1.5);

  for (const r of ranked) r.score = r.evidence.reduce((a, e) => a + e.weight, 0);
  ranked.sort((a, b) => b.score - a.score);

  const [top, second] = ranked;

  // ---- free-form, multi-topic requests → custom workspace ----
  const areas = (entities.focus?.areas ?? []).map((id) => AREA_BY_ID[id]).filter(Boolean);
  const families = new Set(areas.filter((a) => a.counts !== false).map((a) => a.family));
  const listing = /,|\band\b|&|\+|\bplus\b|\balong with\b|\bas well as\b/.test(norm);
  const covered = top.score > 0 && [...families].every((f) => INTENTS[top.intent].tags.includes(f));
  const competing = !!second && second.score >= 3;
  if (families.size >= 2 && (listing || families.size >= 3) && !entities.compare && (!covered || competing)) {
    const evidence = areas.map((a) => ({ term: a.label.toLowerCase(), weight: a.counts === false ? 1 : 3 }));
    const custom: RankedIntent = { intent: 'custom_view', score: evidence.reduce((x, e) => x + e.weight, 0), evidence };
    const mentions = [...entities.mentions, ...areas.map((a) => ({ key: 'focus' as const, label: a.label, value: a.id }))];
    return {
      query, intent: 'custom_view', confidence: Math.min(0.94, 0.62 + 0.08 * families.size),
      ranked: [custom, ...ranked.filter((r) => r.score > 0)], entities: { ...entities, mentions }, needsClarification: false,
    };
  }

  const strength = 1 - Math.exp(-top.score / 3);
  const margin = top.score > 0 ? (top.score - Math.max(0, second.score)) / top.score : 0;
  const confidence = top.score > 0 ? strength * (0.55 + 0.45 * margin) : 0;

  const fuzzyOnly = top.score > 0 && top.evidence.every((e) => e.fuzzy);
  const weakFuzzy = fuzzyOnly && top.score < WEAK_FUZZY;
  const clarifyReason = top.score <= 0 ? 'no task words recognised'
    : weakFuzzy ? `only a weak typo-match (${top.evidence.map((e) => e.term).join(', ')})`
      : confidence < CLARIFY_BELOW ? `confidence ${(confidence * 100).toFixed(0)}% is below ${(CLARIFY_BELOW * 100).toFixed(0)}%` : undefined;

  return {
    query,
    intent: top.score > 0 ? top.intent : null,
    confidence,
    ranked: ranked.filter((r) => r.score > 0),
    entities,
    needsClarification: !!clarifyReason,
    clarifyReason,
  };
}
