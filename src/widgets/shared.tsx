import { useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { Database, Receipt, ReceiptKind, Transaction } from '../data/types';
import { LOCALE, applyScope, dateOf, filterWords, inr, inrExact, maxLabel, minLabel, pct, rateText, series, timeOf, type FilterKey, type Scope, type Summary } from '../data/query';
import { todayWindow } from '../data/generate';
import { scopeKey, scopeLabel } from '../data/scoped';
import { inPeriod } from '../data/periods';
import type { ActionScope } from '../data/store';
import { correlateEvents, detectOnset, findRootCauses } from '../engine/analysis';
import type { IntentId } from '../engine/intents';
import type { Entities } from '../engine/entities';
import type { Variant } from '../engine/planner';
import { Icon } from '../components/Icons';
import { DataTable, Pill, type TipRow, type Tone } from './primitives';

/** A record that can be opened in the side panel (payment, refund, dispute or settlement batch). */
export type RecordKind = 'tx' | 'refund' | 'dispute' | 'settlement';
export interface RecordRef { kind: RecordKind; id: string }

export interface WidgetProps {
  db: Database;
  scope: Scope;
  variant: Variant;
  intent: IntentId;
  entities: Entities;
  /** Narrow the current scope (e.g. "focus on this segment"). */
  refine: (patch: Partial<Scope>) => void;
  completeStage: (stageId: string) => void;
  goIntent: (intent: IntentId, query: string) => void;
  /** Drop filters (e.g. when they hide everything): removes the scope keys and their chips. */
  widen: (keys: (keyof Scope)[]) => void;
  /** Open a record in the side panel; closing it returns to the same step, filters and scroll position. */
  openRecord: (r: RecordRef) => void;
  /** The card has a full row of a wide layout to itself (a chart may turn its bars upright to use it). */
  wide?: boolean;
}

export type W = (p: WidgetProps) => ReactNode;

export const DAY = 86_400_000;
export const SUCCESS_TARGET = 0.95;
export const LATENCY_SLO = 1500;

// ---------------- shared derived data ----------------

export function useScoped(db: Database, scope: Scope) {
  return useMemo(() => applyScope(db.transactions, scope, { ignoreStatus: true }), [db, scope]);
}

export function previousWindow(db: Database, scope: Scope) {
  if (scope.from === undefined) return undefined;
  const to = scope.to ?? db.now;
  const len = to - scope.from;
  return applyScope(db.transactions, { ...scope, from: scope.from - len, to: scope.from }, { ignoreStatus: true });
}

export const change = (cur: number | null, prev?: number | null) => (prev && cur !== null ? (cur - prev) / prev : undefined);

/** Exact numbers for a segment's tooltip. `share` is the segment's fraction of the whole. */
export const segRows = (g: Pick<Summary, 'volume' | 'count' | 'successRate' | 'revenue'>, share: number, money: 'volume' | 'revenue' = 'volume'): TipRow[] => [
  { label: money === 'volume' ? 'Volume' : 'Net revenue', value: inrExact(g[money]) },
  { label: 'Payments', value: g.count.toLocaleString('en-IN') },
  { label: 'Share', value: pct(share) },
  { label: 'Success rate', value: rateText(g.successRate) },
];

/** Oldest payment in the demo data: long windows ("last year") are drawn from here, not as empty buckets. */
export const dataStart = (db: Database) => db.transactions[db.transactions.length - 1]?.ts ?? db.now - 14 * DAY;

function windowSeries(tx: Transaction[], scope: Scope, now: number, start = 0) {
  const to = scope.to ?? now;
  // Drawn from the first payment on record, unless the whole window lies before it: then its own (empty) span.
  const from = Math.max(scope.from ?? now - 7 * DAY, start) > to ? scope.from ?? to - 7 * DAY : Math.max(scope.from ?? now - 7 * DAY, start);
  const hourly = to - from <= 1.5 * DAY;
  // Whole buckets only: a window a few seconds past N buckets must not grow a near-empty extra one.
  const exact = (to - from) / (hourly ? 3_600_000 : DAY);
  const buckets = Math.max(2, exact - Math.floor(exact) < 0.02 ? Math.floor(exact) : Math.ceil(exact));
  const s = series(tx, from, from + buckets * (hourly ? 3_600_000 : DAY), buckets);
  const size = hourly ? 3_600_000 : DAY;
  const day = (t: number) => new Date(t).toLocaleDateString(LOCALE, { weekday: 'short', day: 'numeric', month: 'short' });
  // Exact bucket span for the hover tooltip, e.g. "Tue, 1 Dec · 14:00–15:00".
  const tips = s.map((b) => (hourly ? `${day(b.t)} · ${timeOf(b.t)}–${timeOf(Math.min(b.t + size, to))}` : day(b.t)));
  return { s, labels: s.map((b) => (hourly ? timeOf(b.t) : dateOf(b.t))), tips, hourly, from };
}

/** Time buckets for the scope, shared by every chart and sparkline of one data snapshot. */
const seriesCache = new WeakMap<Database, Map<string, ReturnType<typeof windowSeries>>>();
export function seriesOf(db: Database, scope: Scope) {
  let byScope = seriesCache.get(db);
  if (!byScope) seriesCache.set(db, (byScope = new Map()));
  const key = JSON.stringify(scope);
  let r = byScope.get(key);
  if (!r) byScope.set(key, (r = windowSeries(applyScope(db.transactions, scope, { ignoreStatus: true }), scope, db.now, dataStart(db))));
  return r;
}
export const useSeries = (db: Database, scope: Scope) => useMemo(() => seriesOf(db, scope), [db, scope]);

/** Success rate per bucket over a rolling three-bucket window, so a quiet hour with one failure doesn't read as a crash. */
export const smoothRate = (buckets: { settled: number; failed: number }[]) => buckets.map((_, i) => {
  const w = buckets.slice(Math.max(0, i - 2), i + 1);
  const n = w.reduce((a, b) => a + b.settled, 0), f = w.reduce((a, b) => a + b.failed, 0);
  return n ? 1 - f / n : 1;
});

/**
 * The dispute the evidence workbench is working on, shared with the "Due next" list beside it, so picking a
 * case in the list opens it in the workbench. `benches` counts mounted workbenches (none: the list opens the record).
 */
const picked = { id: undefined as string | undefined, subs: new Set<() => void>(), benches: 0 };
const subscribePick = (cb: () => void) => { picked.subs.add(cb); return () => { picked.subs.delete(cb); }; };
export function useDisputePick() {
  const id = useSyncExternalStore(subscribePick, () => picked.id, () => undefined);
  return [id, (next: string) => { picked.id = next; picked.subs.forEach((f) => f()); }] as const;
}
export const disputeBench = { mount: () => { picked.benches++; return () => { picked.benches--; }; }, present: () => picked.benches > 0 };

/** Shared root-cause computation for the investigate workflow (one analysis per data snapshot and scope). */
const rcCache = new WeakMap<Database, Map<string, ReturnType<typeof computeRootCause>>>();

function computeRootCause(db: Database, scope: Scope) {
  const windowTx = applyScope(db.transactions, scope, { ignoreStatus: true });
  const from = scope.from ?? todayWindow(db.now).from;
  const end = scope.to ?? db.now;
  // "Today" typed just after midnight lists only what came since midnight, but an incident that began last night is
  // still timed from where it began: the onset, its history and the changes before it are read over the last 24 hours
  // (the console's own default then). The failures counted stay the window's own.
  const look = scope.timeLabel === 'Today' && end - from < 6 * 3_600_000 ? Math.min(from, end - DAY) : from;
  const baseline = applyScope(db.transactions, { ...scope, from: look - 7 * DAY, to: look }, { ignoreStatus: true });
  // The history's exact make-up names it: filters, start, and how many payments settled and failed, end to end.
  let settled = 0, failedN = 0;
  for (const t of baseline) { if (t.status !== 'pending') settled++; if (t.status === 'failed') failedN++; }
  const { from: _f, to: _t, timeLabel: _l, live: _v, rolling: _r, day: _d, ...filters } = scope;
  const historyKey = `${JSON.stringify(filters)}|${look}|${baseline.length}|${settled}|${failedN}|${baseline[0]?.id}|${baseline[baseline.length - 1]?.id}`;
  const clusters = findRootCauses(windowTx, baseline, 4, historyKey);
  const top = clusters[0];
  const inTop = (t: Transaction) => !top || Object.entries(top.dims).every(([k, v]) => String(t[k as keyof Transaction]) === v);
  const segTx = top ? windowTx.filter(inTop) : windowTx;
  // Read over the lookback, the incident is timed on its own segment, found from all its failures rather than the
  // few since midnight (which name a vaguer one). Without a lookback this is the window's top segment.
  const lookTx = look < from ? applyScope(db.transactions, { ...scope, from: look }, { ignoreStatus: true }) : windowTx;
  const story = look < from ? findRootCauses(lookTx, baseline, 4, historyKey)[0] ?? top : top;
  const inStory = (t: Transaction) => !story || Object.entries(story.dims).every(([k, v]) => String(t[k as keyof Transaction]) === v);
  // A segment without a gateway ("Meridian Bank · Card") also holds other gateways' everyday failures, which blur
  // when the spike began. When one gateway carries most of its failures, time the onset (and match the changes)
  // on that gateway's share of the segment.
  const failed = (story ? lookTx.filter(inStory) : lookTx).filter((t) => t.status === 'failed');
  const byGw = new Map<string, number>();
  failed.forEach((t) => byGw.set(t.gateway, (byGw.get(t.gateway) ?? 0) + 1));
  const [gw, k] = [...byGw.entries()].sort((a, b) => b[1] - a[1])[0] ?? [];
  const lead = story && !story.dims.gateway && gw && k! >= 0.6 * failed.length ? gw : undefined;
  const timed = (t: Transaction) => inStory(t) && (!lead || t.gateway === lead);
  const onset = detectOnset(lookTx.filter(timed), look, end, baseline.filter(timed));
  // Events line up with the onset, inside the window: with no onset there is nothing to line them up with (the
  // widget then lists the window's own events), and a change after the window ends never explains it.
  // A confirmed incident inside the window is the target, as in Root Cause: events line up with its onset and its
  // names, also once its failures are retried away and something else ranks first.
  const byInc = db.incident && db.incident.onset !== undefined && db.incident.onset >= look && db.incident.onset <= end ? db.incident : undefined;
  const at = byInc?.onset ?? onset;
  const events = at === undefined ? [] : correlateEvents(db.events.filter((e) => e.ts <= end), at, byInc ? undefined : story, db.now,
    byInc ? [...Object.values(byInc.dims).map(String), byInc.gateway] : lead ? [lead] : []);
  return { windowTx, segTx, clusters, top, onset, events };
}

export function rootCauseOf(db: Database, scope: Scope) {
  let byScope = rcCache.get(db);
  if (!byScope) rcCache.set(db, (byScope = new Map()));
  const key = JSON.stringify(scope);
  let r = byScope.get(key);
  if (!r) byScope.set(key, (r = computeRootCause(db, scope)));
  return r;
}
export const useRootCause = (db: Database, scope: Scope) => useMemo(() => rootCauseOf(db, scope), [db, scope]);

// ---------------- status, files, scope ----------------

export const statusTone: Record<string, Tone> = {
  success: 'good', failed: 'bad', pending: 'warn', refunded: 'neutral', matched: 'good', mismatch: 'bad',
  open: 'warn', evidence: 'accent', submitted: 'neutral', won: 'good', lost: 'bad', processed: 'good', rejected: 'bad',
  healthy: 'good', degraded: 'warn', down: 'bad', blocked: 'bad', allowed: 'good', idle: 'neutral',
};
export const StatusPill = ({ s }: { s: string }) => <Pill tone={statusTone[s] ?? 'neutral'}>{s}</Pill>;

/** CSV text with a byte-order mark and CRLF rows, so Excel opens ₹ and names as UTF-8 (Sheets and Numbers ignore the mark). */
export function csvText(rows: (string | number)[][]) {
  return '\uFEFF' + rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n') + '\r\n';
}

export function downloadCsv(name: string, rows: (string | number)[][]) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csvText(rows)], { type: 'text/csv;charset=utf-8' }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoking in the same tick can cancel the download in Firefox and Safari.
  const url = a.href;
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Where an action runs: the scope key its receipt is filed under, and the scope in words. */
export const actionScope = (scope: Scope, opts: { time?: boolean; empty?: string } = {}): ActionScope =>
  ({ scopeKey: scopeKey(scope), scope: scopeLabel(scope, { time: opts.time, empty: opts.empty ?? 'All records' }) });

export const latestReceipt = (db: Database, kind: ReceiptKind, key: string) => db.receipts.find((r) => r.kind === kind && r.scopeKey === key);

/** Filters that can hide results, with a readable description of what is active. */
export const NARROWING: (keyof Scope)[] = ['methods', 'regions', 'gateways', 'banks', 'merchants', 'refundStates', 'minAmount', 'maxAmount'];
export const activeFilters = (scope: Scope) => NARROWING.filter((k) => scope[k] !== undefined && (!Array.isArray(scope[k]) || (scope[k] as unknown[]).length));
export const filterText = (scope: Scope) => activeFilters(scope).map((k) => Array.isArray(scope[k]) ? filterWords(scope, k as FilterKey)! : k === 'minAmount' ? minLabel(scope) : maxLabel(scope)).join(', ');
/** Everything that sets the time window (`day` is a settlement day, e.g. "yesterday's settlements"). */
export const TIME_KEYS: (keyof Scope)[] = ['from', 'to', 'timeLabel', 'live', 'rolling', 'day'];

/** A compact empty state that says what your filters hid and offers to widen them, instead of a big blank card. */
export function FilteredEmpty({ what, outside, scope, widen, keys, label }: { what: string; outside: ReactNode; scope: Scope; widen: WidgetProps['widen']; keys?: (keyof Scope)[]; label?: string }) {
  return (
    <div className="empty-filtered">
      <Icon name="info" size={14} />
      <div className="grow">
        <strong>No {what} {label ? `for ${label}` : keys ? inPeriod(scope.timeLabel) || 'in this window' : `for ${filterText(scope)}`}.</strong> <span className="muted">{outside}</span>
      </div>
      <button className="btn ghost sm" onClick={() => widen(keys ?? activeFilters(scope))}>Show all</button>
    </div>
  );
}

// ---------------- scoped actions: preview before, receipt after ----------------

/** IDs as small code chips, the first few visible and the rest on demand. */
export function IdList({ ids, max = 8 }: { ids: string[]; max?: number }) {
  const [all, setAll] = useState(false);
  if (!ids.length) return null;
  return (
    <div className="id-list">
      {(all ? ids : ids.slice(0, max)).map((id) => <code key={id}>{id}</code>)}
      {ids.length > max && <button type="button" className="table-more" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `+${ids.length - max} more`}</button>}
    </div>
  );
}

/**
 * A scoped action, previewed before it runs: what the request was understood as, how many records,
 * how much money, and the exact IDs. The button acts on exactly those IDs — nothing outside the scope.
 */
export function ActionPreview({ verb, noun, scope, ids, amount, note, onRun, empty, table, hold }: {
  verb: string; noun: [string, string]; scope: string; ids: string[]; amount?: number; note?: ReactNode; onRun: () => void; empty: ReactNode;
  /** Why the action waits (the records can be read, not acted on): the button shows, disabled, with this reason. */
  hold?: string;
  /** The affected records in detail (shown instead of bare IDs), so the evidence sits right beside the button. */
  table?: { columns: string[]; rows: ReactNode[][] };
}) {
  const n = ids.length;
  return (
    <div className="preview">
      <div className="eyebrow muted">Preview</div>
      {/* The button sits at the end of the summary it commits to; the records follow as evidence. */}
      <div className="act-row">
        <dl className="facts">
          <div><dt>Scope</dt><dd>{scope}</dd></div>
          <div><dt>{noun[1][0].toUpperCase() + noun[1].slice(1)}</dt><dd className="num">{n}</dd></div>
          {amount !== undefined && <div><dt>Total</dt><dd className="num">{inr(amount)}</dd></div>}
        </dl>
        {n > 0 && <button className="btn act" onClick={onRun} disabled={!!hold} title={hold} aria-describedby={hold ? 'action-hold' : undefined}>{verb} {n} {n === 1 ? noun[0] : noun[1]}</button>}
      </div>
      {table && n ? <DataTable columns={table.columns} rows={table.rows} maxRows={6} /> : <IdList ids={ids} />}
      {note}
      {!n && <div className="callout tone-good"><Icon name="check" size={14} /> {empty}</div>}
    </div>
  );
}

/** What an action actually did: exact records, amount, scope and time — kept with the simulation. */
export function ReceiptCard({ r }: { r: Receipt }) {
  return (
    <div className="receipt" role="status">
      <div className="receipt-head"><Icon name="receipt" size={15} /><strong>{r.detail}</strong></div>
      <dl className="facts">
        <div><dt>Scope</dt><dd>{r.scope}</dd></div>
        {r.amount !== undefined && <div><dt>Amount</dt><dd className="num">{inr(r.amount)}</dd></div>}
        <div><dt>At</dt><dd className="num">{timeOf(r.ts)}</dd></div>
        <div><dt>Receipt</dt><dd><code>{r.id}</code></dd></div>
      </dl>
      <IdList ids={r.ids} max={10} />
    </div>
  );
}
