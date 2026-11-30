import { INTENT_LIST, type IntentId } from './intents';
import { extractEntities, type Entities } from './entities';
import { matchRoot, normalise, tokenize } from './text';
import type { Learned } from './adaptation';

export interface RankedIntent {
  intent: IntentId;
  score: number;
  /** Which words/signals contributed — shown in the "Why this layout?" panel. */
  evidence: { term: string; weight: number }[];
}

export interface IntentResult {
  query: string;
  intent: IntentId | null;
  confidence: number;
  ranked: RankedIntent[];
  entities: Entities;
  /** True when we should ask instead of guessing. */
  needsClarification: boolean;
}

export const CLARIFY_BELOW = 0.38;

/**
 * Hybrid, explainable intent classifier:
 *  1. keyword roots with typo-tolerant prefix matching (weights per intent),
 *  2. phrase matches,
 *  3. entity-based evidence (a merchant name suggests merchant health, two methods + "vs" → compare…),
 *  4. vocabulary learned from the user's own corrections.
 * Scores are turned into a confidence from absolute strength × margin over the runner-up.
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
      if (best) evidence.push({ term: best < 1 ? `${term} (≈${root})` : term, weight: w * best });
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
  if (s.merchants?.length) boost('merchant_health', `merchant: ${s.merchants[0]}`, 2.5);
  if (s.gateways?.length) boost('gateway_health', `gateway: ${s.gateways[0]}`, 1);
  if (entities.compare) boost('compare', `${entities.compare.values.join(' & ')}`, /\b(and|or|vs|versus|with)\b/.test(norm) ? 2.5 : 1);

  for (const r of ranked) r.score = r.evidence.reduce((a, e) => a + e.weight, 0);
  ranked.sort((a, b) => b.score - a.score);

  const [top, second] = ranked;
  const strength = 1 - Math.exp(-top.score / 3);
  const margin = top.score > 0 ? (top.score - Math.max(0, second.score)) / top.score : 0;
  const confidence = top.score > 0 ? strength * (0.55 + 0.45 * margin) : 0;

  return {
    query,
    intent: top.score > 0 ? top.intent : null,
    confidence,
    ranked: ranked.filter((r) => r.score > 0),
    entities,
    needsClarification: confidence < CLARIFY_BELOW,
  };
}
