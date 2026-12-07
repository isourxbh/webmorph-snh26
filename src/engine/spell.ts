import { BANKS, GATEWAYS, MERCHANTS } from '../data/generate';
import { INTENT_LIST } from './intents';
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
filed file files close closed due overdue paid unpaid lakh crore inr rs older oldest newer younger aged ageing aging overnight sunrise daybreak breakfast ages while
business things going platform system systems traffic console
monday tuesday wednesday thursday friday saturday sunday mon tue tues wed thu thur thurs fri sat sun
january february march april may june july august september october november december jan feb mar apr jun jul aug sep sept oct nov dec
ago back until till through thru upto tomorrow next upcoming coming before after only just also too instead same plus add without except excluding exclude drop remove
apps app restaurant restaurants eatery cafe food bookstore bookshop bookseller electronics gadget gadgets gym fitness travel travels agency agent company
stationery stationer grocery groceries grocer grocers supermarket pharmacy chemist drugstore pharma gaming games game fashion clothing apparel clothes boutique kitchen
churn retention retained cohort cohorts conversion conversions convert abandonment abandoned cart carts session sessions visit visits click clicks signup signups registration registrations
nps csat ltv cac profit profits margin margins cost costs fee fees mdr commission commissions tax taxes gst inventory
city cities town towns pincode pincodes zip country countries international currency currencies usd eur gbp dollar dollars euro euros pound pounds
device devices mobile android ios iphone browser browsers os version product products sku skus item items category categories channel channels campaign campaigns age gender network networks bin bins
forecast forecasts predict prediction predictions projection projections projected estimate
hi hey hello pls plz thx thanks kindly guys ok okay hmm um yo biz stuff it whats up happening
`;

/** Everyday English around requests: known (so never read as an unknown name) but never a target for typo repair. */
const COMMON = `
basis based terms metric metrics measure measures criteria parameter parameters
checkout complaining complaints owe owed matched matching
${INTENT_LIST.flatMap((intent) => Object.keys(intent.phrases ?? {})).join(' ')}
not no yes one two three four five six seven eight nine ten first second third last next other another every each both either neither
large larger largest huge tiny small smaller big bigger biggest high higher highest low lower lowest long short quick slow fast
expire expires expiring expired expiry due soon later early late recently right wrong working work works worked broke broken break
roll rollback rolled happen happens happened happening occur occurred going gone went come came get got make made take took give gave
weekend weekends weekday weekdays holiday holidays festive festival sale sales season peak night nights evening evenings morning mornings afternoon noon midnight
something anything nothing everything someone anyone thing things way ways kind sort type types lot lots bit few couple
spike spikes spiked drop drops dropped dip dips jump jumps jumped rise rises rising fall falls falling increase increased decrease decreased trending
okay fine good bad great poor better worse best worst normal usual unusual weird strange odd sudden suddenly again still yet already ever never always
which whose whom there here these those them they their its it's i'm i've we're you're can't won't don't doesn't isn't aren't didn't
been being have has had will would should could might must shall may let lets tell told say said ask asked know knew think thought
seem seems look looks see saw seen show shows shown display list listed find found run running ran pull pulled check checked
reroute rerouted switch switched move moved shift shifted turn turned restart restore restored fix fixed fixing resolve resolved resolving
attach attached submit submitted send sent approve approved reject rejected decline flag flagged hold held release released
amount amounts big value values worth total totals sum count counts number numbers percent percentage rate rates ratio
customer customers user users buyer buyers people person account accounts card holder cardholder
fastest slowest quickest quicker faster slower busiest busier quietest quieter strongest stronger weakest weaker poorest poorer healthiest healthier
smallest leading greatest bottom underperforming struggling reliable reliability rank ranked ranking rankings earn earns earned earning sells sold
consistent consistency inconsistent stable stability unstable dependable trusted profitable profitability lucrative popular active used efficient greater
beginning start started inception launch launched began history lifetime forever ever quarter quarters half qtd
`;

const NAME_WORDS = [...MERCHANTS, ...GATEWAYS, ...BANKS].flatMap((n) => n.toLowerCase().split(/[^a-z0-9]+/)).filter(Boolean);

const VOCAB = new Set([...DOMAIN.split(/\s+/).filter(Boolean), ...COMMON.split(/\s+/).filter(Boolean), ...NAME_WORDS]);

/** Domain words that also appear in the everyday list: they stay targets for typo repair. */
const DOMAIN_ONLY = new Set(DOMAIN.split(/\s+/).filter(Boolean));

/** Two-letter words that may stand as their own part when a run-together word is split. */
const SHORT_PARTS = new Set(['vs', 'nb']);
/** Targets for typo repair: words that carry meaning (filters, names, tasks), never the everyday filler. */
const FILLER = new Set(`how is are was were what which who why when where does did do done show list give find tell explain view open
see look looking need want help me my our us the a an and or of for in on at to by from with without about over under above below than
any some many much more less few new old high low big small please thanks file files filed rest close closed state states data time times date dates team
ago back until till next only just also too same plus add drop remove app apps age bin bins item items hi hey hello pls plz thx ok okay hmm yo biz stuff whats up mon tue wed thu fri sat sun may mar
${COMMON}`.split(/\s+/).filter((w) => !DOMAIN_ONLY.has(w)));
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
