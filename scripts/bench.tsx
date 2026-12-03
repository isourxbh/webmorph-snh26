/**
 * npm run bench: the engine at the sizes the live feed allows (the store keeps at most 60,000 payments).
 *
 * Deterministic datasets of about 10k, 30k and 60k payments (fixed clock and seed, traffic scaled). For each size and
 * request it times the whole path from a typed request to rendered widgets: read the request, plan the layout, then
 * compute and render every widget of every step plus the supporting rail (more than one screen shows; an upper bound).
 *  - first:      data nothing has seen yet (a fresh copy, so every cache misses), with the code already compiled;
 *  - repeat:     the same request again on the same data;
 *  - after tick: the same request after 2 live payments arrive (a new database object, as the store makes one).
 * Reports median and p95 of RUNS runs (default 25), and the device. Renders to a string, so browser layout and
 * paint are not included.
 */
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import { renderToStaticMarkup } from 'react-dom/server';
import { generateDatabase } from '../src/data/generate';
import type { Database } from '../src/data/types';
import { converse, type View } from '../src/engine/converse';
import { extractEntities } from '../src/engine/entities';
import { planLayout } from '../src/engine/planner';
import { DEFAULT_CONTEXT } from '../src/engine/context';
import { emptyLearned } from '../src/engine/adaptation';
import { WIDGETS } from '../src/widgets/registry';

const NOW = new Date('2026-12-04T15:30:00').getTime();
const SIZES = [10_000, 30_000, 60_000];
const REQUESTS = ["Investigate today's failed transactions", 'Card success rate today vs yesterday'];
const RUNS = Number(process.env.RUNS ?? 25);
const noop = () => undefined;

/** About `target` payments: the traffic multiplier is tuned until the count lands within a few dozen. */
function dataset(target: number): Database {
  let volume = target / 17_000;
  for (let i = 0; i < 3; i++) volume *= target / generateDatabase(NOW, 2026, 'linked', volume).transactions.length;
  return generateDatabase(NOW, 2026, 'linked', volume);
}

/** A copy no cache has seen: new database, array and payment objects, and new payment IDs (caches keyed by content miss too). */
let copies = 0;
const cold = (d: Database): Database => { const c = ++copies; return { ...d, transactions: d.transactions.map((t) => ({ ...t, id: `${t.id}-${c}` })) }; };

let seq = 0;
/** Two new payments, 1.5 s later: a new database object and array, as the live feed's tick makes. */
function tick(d: Database): Database {
  const now = d.now + 1500;
  const fresh = [0, 1].map((i) => ({ ...d.transactions[(seq * 7 + i) % 50], id: `TXB${(++seq).toString(36)}`, ts: now - i * 400 }));
  return { ...d, now, transactions: [...fresh, ...d.transactions] };
}

/** The request typed on the home page, planned, and every planned widget rendered. Returns the widget count. */
function open(db: Database, q: string): number {
  const home: View = { intent: 'overview', entities: extractEntities('', db.now), query: '' };
  const turn = converse(q, home, undefined, db.now);
  if (turn.kind !== 'apply') throw new Error(`“${q}” did not apply (${turn.kind})`);
  const { intent, entities } = turn.result;
  const plan = planLayout({ intent, entities, ctx: DEFAULT_CONTEXT, learned: emptyLearned(), now: db.now });
  const widgets = [...plan.stages.flatMap((s) => s.widgets), ...plan.supporting];
  for (const w of widgets) {
    const C = WIDGETS[w.id];
    renderToStaticMarkup(<C db={db} scope={plan.scope} variant={w.variant} intent={intent} entities={entities}
      refine={noop} completeStage={noop} goIntent={noop} widen={noop} openRecord={noop} />);
  }
  return widgets.length;
}

const time = (f: () => void) => { const t = performance.now(); f(); return performance.now() - t; };
const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const at = (p: number) => s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)];
  return { median: at(0.5), p95: at(0.95) };
};
const ms = (v: number) => (v < 10 ? v.toFixed(1) : Math.round(v).toString());

const cpu = os.cpus()[0]?.model.trim() ?? 'unknown CPU';
console.log(`WebMorph engine benchmark · ${cpu} (${os.cpus().length} threads) · Node ${process.version} · ${os.platform()} · ${RUNS} runs per cell`);

// The very first request of the process, before anything is compiled: what the first query after page load pays.
const small = dataset(SIZES[0]);
console.log(`Cold start (first request in a fresh process, ${small.transactions.length.toLocaleString('en-IN')} payments): ${ms(time(() => open(small, REQUESTS[0])))} ms\n`);

console.log('| Payments | Request | Widgets | First: median / p95 | Repeat: median / p95 | After a live tick: median / p95 |');
console.log('|---:|---|---:|---:|---:|---:|');
for (const size of SIZES) {
  const base = dataset(size);
  for (const q of REQUESTS) {
    const first: number[] = [], repeat: number[] = [], after: number[] = [];
    let widgets = 0;
    for (let i = 0; i < RUNS; i++) {
      const fresh = cold(base);
      first.push(time(() => { widgets = open(fresh, q); }));
    }
    const warm = cold(base);
    open(warm, q);
    for (let i = 0; i < RUNS; i++) repeat.push(time(() => open(warm, q)));
    let live = warm;
    for (let i = 0; i < RUNS; i++) { live = tick(live); const d = live; after.push(time(() => open(d, q))); }
    const [f, r, a] = [first, repeat, after].map(stats);
    console.log(`| ${base.transactions.length.toLocaleString('en-IN')} | ${q} | ${widgets} | ${ms(f.median)} / ${ms(f.p95)} ms | ${ms(r.median)} / ${ms(r.p95)} ms | ${ms(a.median)} / ${ms(a.p95)} ms |`);
  }
}
