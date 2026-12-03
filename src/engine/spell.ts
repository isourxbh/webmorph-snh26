import { BANKS, GATEWAYS, MERCHANTS } from '../data/generate';
import { levenshtein } from './text';

/**
 * Repairs a request before it is read, so one slip of the keyboard doesn't change the answer:
 *  - words run together are split back into known words: "upivs" → "upi vs", "doingcompared" → "doing compared",
 *    "lumenbooks" → "lumen books";
 *  - a known word with a doubled, missing, extra or swapped letter is read as that word: "upii" → "upi",
 *    "crad" → "card", "walet" → "wallet", "setlements" → "settlements".
 * Only words this console doesn't know are touched, and only towards words it does know, so ordinary words
 * ("list", "rest", "filed") are never "corrected" into filters. Every repair is reported, and shown under the
 * command bar, so nothing is silently reinterpreted.
 */

/** Words of this domain, plus the everyday words people type around them (these protect themselves from repair). */
const DOMAIN = `
upi upis card cards credit debit visa mastercard rupay netbanking net banking nb wallet wallets cash cod cheque crypto
north south east west northern southern eastern western region regions
failed failure failures failing fail fails declined decline declines pending stuck refunded successful success succeeded
payment payments transaction transactions txn order orders customer customers merchant merchants seller sellers store stores
gateway gateways bank banks issuer method methods routing route reroute rollback retry latency uptime slow outage down provider failover
settlement settlements settle settled reconcile reconciliation reconciled payout payouts ledger mismatch mismatches batch batches short missing
revenue sales gmv trend trends growth earnings income volume report reports analysis analyse analyze analytics forecast performance money
dispute disputes chargeback chargebacks evidence claim claims deadline deadlines contest respond response
refund refunds reimburse return returns cancel cancelled approve approval process
fraud fraudulent suspicious risk risky scam fake velocity block blocked stolen anomaly anomalies abuse attack testing
health healthy degraded doing perform performing stats status incident incidents error errors code codes timeout timeouts
compare compared comparing comparison vs versus against difference differences better worse between rank ranking
overview dashboard everything summary home reset investigate investigating debug cause root issue issues problem problems broken
today yesterday tonight morning week weeks month months year years day days hour hours minute minutes quarter fortnight
last past previous prior this since now recent recently latest current daily weekly monthly
top best worst highest lowest most least all every each other others rest everyone peers whole entire overall
how is are was were what which who why when where does did do done show list give find tell explain view open review check
see look looking need want help me my our us the a an and or of for in on at to by from with without about over under above below than
any some many much more less few new old high low big small fast quick quickly urgent urgently asap now please thanks
rate rates share amount amounts count number value ticket average avg total state states data time times date dates team
filed file files close closed due overdue paid unpaid lakh crore inr rs
business things going platform system systems traffic console
`;

const NAME_WORDS = [...MERCHANTS, ...GATEWAYS, ...BANKS].flatMap((n) => n.toLowerCase().split(/[^a-z0-9]+/)).filter(Boolean);

const VOCAB = new Set([...DOMAIN.split(/\s+/).filter(Boolean), ...NAME_WORDS]);

/** Two-letter words that may stand as their own part when a run-together word is split. */
const SHORT_PARTS = new Set(['vs', 'nb']);
/** Targets for typo repair: words that carry meaning (filters, names, tasks), never the everyday filler. */
const FILLER = new Set(`how is are was were what which who why when where does did do done show list give find tell explain view open
see look looking need want help me my our us the a an and or of for in on at to by from with without about over under above below than
any some many much more less few new old high low big small please thanks file files filed rest close closed state states data time times date dates team`.split(/\s+/));
const TARGETS = [...VOCAB].filter((w) => w.length >= 3 && !FILLER.has(w));

const squeeze = (w: string) => w.replace(/(.)\1+/g, '$1');
const SQUEEZED = new Map<string, string>();
for (const w of TARGETS) if (!SQUEEZED.has(squeeze(w))) SQUEEZED.set(squeeze(w), w);

/** Splits a run-together word into the fewest known words (each 3+ letters, or "vs" / "nb"). */
function split(tok: string): string[] | undefined {
  const n = tok.length;
  const best: (string[] | undefined)[] = Array(n + 1).fill(undefined);
  best[0] = [];
  for (let i = 1; i <= n; i++) {
    for (let j = Math.max(0, i - 16); j < i; j++) {
      const part = tok.slice(j, i), prev = best[j];
      if (!prev || !(VOCAB.has(part) && (part.length >= 3 || SHORT_PARTS.has(part)))) continue;
      const cand = [...prev, part];
      const cur = best[i];
      // Fewer parts first; then the split with the longer words.
      if (!cur || cand.length < cur.length || (cand.length === cur.length && cand.reduce((a, p) => a + p.length ** 2, 0) > cur.reduce((a, p) => a + p.length ** 2, 0))) best[i] = cand;
    }
  }
  const r = best[n];
  return r && r.length >= 2 && r.length <= 4 ? r : undefined;
}

/** Same letters with two neighbours swapped ("crad" ↔ "card", "uip" ↔ "upi"). */
const swapped = (a: string, b: string) => {
  if (a.length !== b.length || a === b) return false;
  const diff = [...a].map((c, i) => (c === b[i] ? -1 : i)).filter((i) => i >= 0);
  return diff.length === 2 && diff[1] === diff[0] + 1 && a[diff[0]] === b[diff[1]] && a[diff[1]] === b[diff[0]];
};

/** The known word a typo stands for, if exactly one is that close. */
function closest(tok: string): string | undefined {
  // "upii", "carrd", "waallet": a held-down key.
  const sq = SQUEEZED.get(squeeze(tok));
  if (sq && sq[0] === tok[0]) return sq;
  // "upis", "cardss": a stray plural on a known word.
  if (tok.endsWith('s') && VOCAB.has(tok.slice(0, -1)) && !FILLER.has(tok.slice(0, -1))) return tok.slice(0, -1);
  const near = TARGETS.filter((w) => w[0] === tok[0] && (swapped(tok, w) || (tok.length >= 5 && w.length >= 4 && Math.abs(w.length - tok.length) <= 1 && levenshtein(tok, w) === 1)));
  return near.length === 1 ? near[0] : undefined;
}

/** A word this console knows (domain, names or everyday words): anything else may be a name it has never seen. */
export const knownWord = (w: string) => VOCAB.has(w.toLowerCase());

export interface Repair { text: string; fixes: { from: string; to: string }[] }

export function repairQuery(text: string): Repair {
  const fixes: Repair['fixes'] = [];
  const out = text.replace(/\bv\/s\b/gi, 'vs').replace(/[\p{L}\p{N}]+/gu, (raw) => {
    const tok = raw.toLowerCase();
    if (tok.length < 3 || /\d/.test(tok) || VOCAB.has(tok)) return raw;
    const parts = tok.length >= 5 ? split(tok) : undefined;
    const to = parts ? parts.join(' ') : closest(tok);
    if (!to) return raw;
    fixes.push({ from: raw, to });
    return to;
  });
  return { text: out, fixes };
}
