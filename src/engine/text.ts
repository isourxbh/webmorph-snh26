/** Synonyms / shorthand normalised before matching (applied per token). */
const SYNONYMS: Record<string, string> = {
  txn: 'transaction', txns: 'transaction', tx: 'transaction', txs: 'transaction', payments: 'payment',
  declines: 'declined', unsuccessful: 'unsuccessful', erroring: 'error', errored: 'error',
  pg: 'gateway', psp: 'gateway', processor: 'gateway', acquirer: 'gateway',
  cb: 'chargeback', cbs: 'chargeback', chargebacks: 'chargeback',
  payouts: 'payout', recon: 'reconcile', reco: 'reconcile',
  rev: 'revenue', turnover: 'revenue', earnings: 'earn',
  v: 'vs', 'v.': 'vs', vrs: 'vs',
  netbanking: 'netbanking', nb: 'netbanking',
  dashbaord: 'dashboard',
};

const STOPWORDS = new Set(['the', 'a', 'an', 'to', 'of', 'for', 'and', 'in', 'on', 'me', 'my', 'our', 'i', 'we', 'is', 'are', 'please', 'with', 'this', 'that', 'it', 'at', 'from', 'can', 'you', 'show', 'need', 'want', 'let', 'lets', 'see']);

export function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/[’']s\b/g, '')
    .replace(/[^\p{L}\p{N}₹.>< -]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokenize(text: string): string[] {
  return normalise(text)
    .split(' ')
    .map((t) => t.replace(/^\.+|\.+$/g, ''))
    .filter(Boolean)
    .map((t) => SYNONYMS[t] ?? t)
    .filter((t) => !STOPWORDS.has(t));
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/**
 * Matches a token against a keyword root.
 * 1.0 = exact / prefix match ("failed" ↔ "fail"), 0.8 = one-typo match ("setlement" ↔ "settl"), 0 = no match.
 * Typo tolerance is deliberately narrow: only for roots of 5+ letters, tokens of 5+ letters, and only when
 * the first two letters agree — so "tpending" no longer reads as "trend" and "book" no longer as "books".
 */
export function matchRoot(token: string, root: string): number {
  if (token === root || (root.length >= 3 && token.startsWith(root))) return 1;
  if (root.length < 5 || token.length < 5 || token.slice(0, 2) !== root.slice(0, 2)) return 0;
  for (const len of [root.length - 1, root.length, root.length + 1]) {
    if (len > token.length) continue;
    if (levenshtein(token.slice(0, len), root) <= 1) return 0.8;
  }
  return 0;
}
