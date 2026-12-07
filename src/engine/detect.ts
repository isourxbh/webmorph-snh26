import { INTENTS, INTENT_LIST, type IntentId } from './intents';
import { AREA_BY_ID } from './catalog';
import { HEALTH, PAYMENT_OUTAGE, bare, extractEntities, measureIn, splitExclusions, type CompareDim, type Entities } from './entities';
import { matchRoot, normalise, tokenize } from './text';
import { positiveScope } from '../data/query';
import { MEASURES } from '../data/measures';
import { knownWord, repairQuery, type Repair } from './spell';
import { taskWord, type Learned } from './adaptation';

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
  /** Words read as something else ("upivs" → "upi vs"), shown under the command bar. */
  repairs?: Repair['fixes'];
  /**
   * The task the request's own words name ("refunds", "failing", "compare"), before names and filters argue for
   * one: a follow-up like "what about yesterday?" has none, "show open chargebacks" has one.
   */
  task?: { intent: IntentId; score: number };
  /** Task vocabulary below the threshold for choosing a task (e.g. "slow"). */
  weakTask?: IntentId;
  /** Set when the request was read as a follow-up to the view on screen (see converse.ts). */
  followUp?: { of: string; changed: string[]; kept: string[] };
}

/** Words that ask how something is going without naming a task of their own. */
const GENERIC_ROOTS = new Set(['doing', 'perform', 'stats', 'statistic', 'all', 'default', 'health']);
const GENERIC_PHRASES = new Set(['how is', 'how are', 'going on', 'what about', 'update on', 'check on', 'status of', 'overview of', 'tell me about', 'show all']);
/** Kind words that only label a name ("the Nimbus gateway", "merchant Saffron Kitchen"). */
const KIND_ROOTS: Record<string, 'merchants' | 'gateways'> = { merchant: 'merchants', seller: 'merchants', store: 'merchants', partner: 'merchants', client: 'merchants', gateway: 'gateways', provider: 'gateways' };

/** Words that ask for a comparison of their own. */
const COMPARING = /\b(compar\w*|vs|versus|against|between|rank\w*|side by side|league|differen\w*|better|worse|stack up|head to head)\b/;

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
  // Run-together words and typos are repaired first ("upivs" → "upi vs"); the repairs are reported, never hidden.
  const fixed = repairQuery(query);
  // "Between ₹500 and ₹5,000" is an amount range, not a comparison; words left out ("not failed", "except Kestrel
  // gateway") name what to leave out, not the task.
  // In a payment list, “refunded” and its sibling status adjectives describe the records.
  // Keep them for entity extraction, but score task words outside that list.
  const taskText = fixed.text.replace(/\b(?:(?:failed|successful|pending|refunded)(?:[\s,]+(?:and\s+)?))+(?=(?:payments?|transactions?|txns?)\b)/gi,
    (statuses) => /\brefunded\b/i.test(statuses) ? '' : statuses);
  const statusList = taskText !== fixed.text;
  const tokens = tokenize(splitExclusions(normalise(taskText.replace(/\bbetween\s+(?=(?:rs\.?|inr|₹)?\s*\d)/gi, ' '))).kept);
  const norm = normalise(taskText);
  const entities = extractEntities(fixed.text, now);
  const repairs = fixed.fixes.length ? { repairs: fixed.fixes } : {};
  // A word repaired from a typo is still only a typo-match: it counts for less and can't carry a guess alone.
  const typoOf = new Map(fixed.fixes.filter((f) => !f.to.includes(' ')).map((f) => [f.to, f.from.toLowerCase()]));

  const comparable = !!(entities.compare || entities.compareIssue || entities.periods) || COMPARING.test(norm);
  const own: Partial<Record<IntentId, number>> = {};
  const ranked: RankedIntent[] = INTENT_LIST.map((def) => {
    const evidence: RankedIntent['evidence'] = [];
    let mine = 0;
    for (const [root, w] of Object.entries(def.keywords)) {
      let best = 0, term = '';
      for (const tok of tokens) {
        // A word of its own is never a typo of another ("company" is not "compare", "restaurant" not "reset");
        // only a cut-short one is ("broke" for "broken").
        const exact = matchRoot(tok, root) === 1 || root.startsWith(tok);
        if (!exact && knownWord(tok) && !typoOf.has(tok)) continue;
        const m = matchRoot(tok, root) * (typoOf.has(tok) ? 0.8 : 1);
        if (m > best) { best = m; term = typoOf.get(tok) ?? tok; }
      }
      if (best) evidence.push({ term: best < 1 ? `${term} (≈${root})` : term, weight: w * best, fuzzy: best < 1 });
      if (best && !GENERIC_ROOTS.has(root) && !(KIND_ROOTS[root] && entities.scope[KIND_ROOTS[root]]?.length)) mine += w * best;
    }
    const outage = def.id === 'investigate_failures' && norm.match(PAYMENT_OUTAGE);
    if (outage) {
      evidence.push({ term: outage[0], weight: 6 });
      mine += 6;
    }
    for (const [phrase, w] of Object.entries(def.phrases ?? {})) {
      if (norm.includes(phrase)) { evidence.push({ term: `“${phrase}”`, weight: w }); if (!GENERIC_PHRASES.has(phrase)) mine += w; }
    }
    // A word learned from an earlier pick ("performance" → Compare) can't make a comparison out of a request with
    // nothing to compare: "Saffron Kitchen's performance in Q1" stays about the merchant.
    if (learned && (def.id !== 'compare' || comparable)) {
      // Only task words count: a period, a name or a filler word learned from an earlier pick ("month" after
      // "top merchant of this month") says nothing about the task.
      for (const tok of new Set(tokens.filter(taskWord))) {
        const w = learned.vocab[tok]?.[def.id];
        if (w) { evidence.push({ term: `${tok} (learned)`, weight: w }); mine += w; }
      }
    }
    own[def.id] = mine;
    return { intent: def.id, score: 0, evidence };
  });
  const ownTop = (Object.entries(own) as [IntentId, number][]).sort((a, b) => b[1] - a[1])[0];
  const task = ownTop && ownTop[1] >= 2.5 ? { task: { intent: ownTop[0], score: ownTop[1] } }
    : ownTop && ownTop[1] > 0 ? { weakTask: ownTop[0] } : {};

  // Before any entity evidence: did the request contain a single task word? And a word this console doesn't know?
  const taskWords = ranked.some((r) => r.evidence.length > 0);
  const unknown = norm.split(' ').some((w) => w.length >= 3 && !/\d/.test(w) && !knownWord(w));
  const boost = (id: IntentId, term: string, weight: number) => ranked.find((r) => r.intent === id)!.evidence.push({ term, weight });
  // Only what the request named: "except Kestrel" makes no gateway the subject.
  const s = positiveScope(entities.scope);
  // "Top merchant this month", "which gateway fails most": a ranking question. Its measure words ("most failures",
  // "by revenue") pick what to rank by, not a task of their own, and the names of the ranked kind are the field.
  const rank = entities.compare?.rank;
  const ranked1 = rank ? entities.compare!.dim : undefined;
  if (!statusList && s.statuses?.includes('failed') && rank?.by !== 'failures') boost('investigate_failures', 'status: failed', 1.5);
  // A merchant name is the subject of "how is X doing?", but only a filter in "process refunds for X":
  // it argues for merchant health strongly only when no other task has clear keyword evidence of its own.
  const otherTask = Math.max(0, ...ranked.filter((r) => r.intent !== 'merchant_health' && r.intent !== 'overview').map((r) => r.evidence.reduce((a, e) => a + e.weight, 0)));
  if (s.merchants?.length && ranked1 !== 'merchant') {
    boost('merchant_health', `merchant: ${s.merchants[0]}`, otherTask >= 3 ? 0.75 : 2.5);
    // "Overview of Saffron Kitchen" is about the merchant, not the platform dashboard.
    boost('overview', 'a merchant was named', -3);
  }
  // Same for a gateway: "how is Kestrel?" is about the gateway; "refunds via Kestrel" only filters by it.
  if (s.gateways?.length && ranked1 !== 'gateway') boost('gateway_health', `gateway: ${s.gateways[0]}`, otherTask >= 3 ? 1 : 2);
  // "How is X doing?" with no merchant named is not about a merchant: X is a gateway (gateway health) or a
  // method, bank or region (read against the rest of its kind: see `compare.focus`).
  const named: [CompareDim, string[]][] = [['method', s.methods ?? []], ['merchant', s.merchants ?? []], ['gateway', s.gateways ?? []], ['region', s.regions ?? []], ['bank', s.banks ?? []]];
  if ((HEALTH.test(norm) || bare(norm, named)) && !s.merchants?.length) {
    const c = entities.compare;
    const merchantWords = /\b(merchants?|sellers?|stores?|shops?|partners?|clients?)\b/.test(norm);
    const gatewayWords = /\bgateways?\b/.test(norm);
    // Nobody to review: merchant health fits only "merchant performance", and "how are my merchants doing" is a
    // ranking of them all (compare).
    // An unknown word ("how is acme performing") may be a merchant this console doesn't know: that stays a
    // merchant question (the merchant picker), so only a recognised non-merchant subject argues against it.
    const named1 = s.gateways?.length || s.methods?.length || s.banks?.length || s.regions?.length || c;
    if (named1 && (!merchantWords || c)) boost('merchant_health', 'no merchant named', -2);
    if (s.gateways?.length === 1 && otherTask < 3) boost('gateway_health', `how ${s.gateways[0]} is doing`, 1.5);
    else if (!s.gateways?.length && gatewayWords) boost('gateway_health', 'how the gateways are doing', 1.5);
    if (c && !/\b(compare\w*|vs|versus|against|between|rank\w*)\b/.test(norm)) boost('compare', c.focus ? `how ${c.focus} is doing` : `how the ${c.dim}s are doing`, c.focus ? 1.5 : 2.5);
    // "How are payments doing?", "how is business?": no subject and no task of its own → the overview.
    if (!named1 && !merchantWords && !gatewayWords && !unknown && otherTask < 2) {
      boost('overview', 'how things are doing overall', 2.5);
      boost('merchant_health', 'no merchant named', -2);
    }
  }
  // Only filters, no task ("card payments today", "upi transactions"): show those payments on the overview.
  if (!taskWords && !unknown && !entities.compare && !entities.periods && !s.merchants?.length && !s.gateways?.length
    && (s.methods?.length || s.banks?.length || s.regions?.length || s.statuses?.length || entities.timeExplicit || s.minAmount !== undefined || s.maxAmount !== undefined)) boost('overview', 'only filters were named', 3);
  // "Today vs yesterday": two periods side by side, whatever else the request filters by.
  if (entities.periods) boost('compare', entities.scope.timeLabel ?? 'two periods', 4);
  else if (entities.compare) boost('compare', entities.compare.focus ? `${entities.compare.focus} against every ${entities.compare.dim}` : `${entities.compare.values.join(' & ')}`, entities.question?.kind === 'rank' || entities.compare.values.length > 2 && !/\b(vs|versus|and|or)\b/.test(norm) || /\b(and|or|vs|versus|with|to|than|against|rest|others?|all)\b/.test(norm) ? 2.5 : 1);
  else if (entities.compareIssue) boost('compare', `compare ${entities.compareIssue.terms.join(' & ')}`, 1.5);
  if (rank && !entities.periods) boost('compare', `${entities.question ? 'which' : 'ranking'} ${entities.compare!.dim} by ${MEASURES[rank.by].label}`, measureIn(norm) ? 6 : 4);

  for (const r of ranked) r.score = r.evidence.reduce((a, e) => a + e.weight, 0);
  ranked.sort((a, b) => b.score - a.score);

  const [top, second] = ranked;

  // ---- free-form, multi-topic requests → custom workspace ----
  const areas = (entities.focus?.areas ?? []).map((id) => AREA_BY_ID[id]).filter(Boolean);
  const families = new Set(areas.filter((a) => a.counts !== false).map((a) => a.family));
  const listing = /,|\band\b|&|\+|\bplus\b|\balong with\b|\bas well as\b/.test(norm);
  const covered = top.score > 0 && [...families].every((f) => INTENTS[top.intent].tags.includes(f));
  const competing = !!second && second.score >= 3;
  // A ranking asked in passing ("top merchants and open disputes") is one of the topics, not the task.
  const asked = entities.question?.kind === 'rank';
  if (families.size >= 2 && (listing || families.size >= 3) && (!entities.compare || asked) && !entities.periods && (!covered || competing)) {
    const evidence = areas.map((a) => ({ term: a.label.toLowerCase(), weight: a.counts === false ? 1 : 3 }));
    const custom: RankedIntent = { intent: 'custom_view', score: evidence.reduce((x, e) => x + e.weight, 0), evidence };
    const mentions = [...entities.mentions, ...areas.map((a) => ({ key: 'focus' as const, label: a.label, value: a.id }))];
    return {
      query, intent: 'custom_view', confidence: Math.min(0.94, 0.62 + 0.08 * families.size),
      ranked: [custom, ...ranked.filter((r) => r.score > 0)], entities: { ...entities, mentions, ...(asked ? { compare: undefined, question: undefined } : {}) }, needsClarification: false, ...repairs, ...task,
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
    ...repairs,
    ...task,
  };
}
