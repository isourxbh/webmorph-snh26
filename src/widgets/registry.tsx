import { useMemo, useState, type ReactNode } from 'react';
import type { Database, Transaction } from '../data/types';
import { ago, applyScope, dateOf, groupBy, inr, inrExact, pct, series, summarize, timeOf, type Scope } from '../data/query';
import { api } from '../data/store';
import { ERROR_CODES, GATEWAYS, todayWindow } from '../data/generate';
import { correlateEvents, describeCluster, detectOnset, findRootCauses, type Cluster } from '../engine/analysis';
import type { IntentId } from '../engine/intents';
import type { Entities } from '../engine/entities';
import type { Variant } from '../engine/planner';
import { BarList, DataTable, DonutChart, Empty, HatchBar, Kpi, KpiRow, LineChart, Pill, RadialGauge, RowFills, VerticalBarChart, type DonutSlice, type TipRow, type Tone } from './primitives';
import { BrandMark, BrandName, Icon } from '../components/Icons';
import { OTHER, seriesColor, severityColor } from './palette';
import { extraRows, useGrow } from './space';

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
}

const DAY = 86_400_000;

// ---------------- shared derived data ----------------

function useScoped(db: Database, scope: Scope) {
  return useMemo(() => applyScope(db.transactions, scope, { ignoreStatus: true }), [db, scope]);
}

function previousWindow(db: Database, scope: Scope) {
  if (scope.from === undefined) return undefined;
  const to = scope.to ?? db.now;
  const len = to - scope.from;
  return applyScope(db.transactions, { ...scope, from: scope.from - len, to: scope.from }, { ignoreStatus: true });
}

const change = (cur: number, prev?: number) => (prev ? (cur - prev) / prev : undefined);

type Group = ReturnType<typeof groupBy>[number];
/** Exact numbers for a segment's tooltip. `share` is the segment's fraction of the whole. */
const segRows = (g: Pick<Group, 'volume' | 'count' | 'successRate' | 'revenue'>, share: number, money: 'volume' | 'revenue' = 'volume'): TipRow[] => [
  { label: money === 'volume' ? 'Volume' : 'Net revenue', value: inrExact(g[money]) },
  { label: 'Payments', value: g.count.toLocaleString('en-IN') },
  { label: 'Share', value: pct(share) },
  { label: 'Success rate', value: pct(g.successRate) },
];

/** Oldest payment in the demo data: long windows ("last year") are drawn from here, not as empty buckets. */
export const dataStart = (db: Database) => db.transactions[db.transactions.length - 1]?.ts ?? db.now - 14 * DAY;

function windowSeries(tx: Transaction[], scope: Scope, now: number, start = 0) {
  const from = Math.max(scope.from ?? now - 7 * DAY, start);
  const to = scope.to ?? now;
  const hourly = to - from <= 1.5 * DAY;
  // Whole buckets only: a window a few seconds past N buckets must not grow a near-empty extra one.
  const exact = (to - from) / (hourly ? 3_600_000 : DAY);
  const buckets = Math.max(2, exact - Math.floor(exact) < 0.02 ? Math.floor(exact) : Math.ceil(exact));
  const s = series(tx, from, from + buckets * (hourly ? 3_600_000 : DAY), buckets);
  const size = hourly ? 3_600_000 : DAY;
  const day = (t: number) => new Date(t).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
  // Exact bucket span for the hover tooltip, e.g. "Tue, 1 Dec · 14:00–15:00".
  const tips = s.map((b) => (hourly ? `${day(b.t)} · ${timeOf(b.t)}–${timeOf(Math.min(b.t + size, to))}` : day(b.t)));
  return { s, labels: s.map((b) => (hourly ? timeOf(b.t) : dateOf(b.t))), tips, hourly, from };
}

/** Shared root-cause computation for the investigate workflow. */
// Several widgets share one analysis per (data snapshot, scope); cache it so live updates stay cheap.
const rcCache = new WeakMap<Database, Map<string, ReturnType<typeof computeRootCause>>>();

function computeRootCause(db: Database, scope: Scope) {
  {
    const windowTx = applyScope(db.transactions, scope, { ignoreStatus: true });
    const from = scope.from ?? todayWindow(db.now).from;
    const baseline = applyScope(db.transactions, { ...scope, from: from - 7 * DAY, to: from }, { ignoreStatus: true });
    const clusters = findRootCauses(windowTx, baseline);
    const top = clusters[0];
    const segTx = top ? windowTx.filter((t) => Object.entries(top.dims).every(([k, v]) => String(t[k as keyof Transaction]) === v)) : windowTx;
    const onset = detectOnset(segTx, from, scope.to ?? db.now);
    return { windowTx, clusters, top, onset, events: correlateEvents(db.events, onset, top, db.now) };
  }
}

export function useRootCause(db: Database, scope: Scope) {
  return useMemo(() => {
    let byScope = rcCache.get(db);
    if (!byScope) rcCache.set(db, (byScope = new Map()));
    const key = JSON.stringify(scope);
    let r = byScope.get(key);
    if (!r) byScope.set(key, (r = computeRootCause(db, scope)));
    return r;
  }, [db, scope]);
}

const statusTone: Record<string, Tone> = {
  success: 'good', failed: 'bad', pending: 'warn', refunded: 'neutral', matched: 'good', mismatch: 'bad',
  open: 'warn', evidence: 'accent', submitted: 'neutral', won: 'good', lost: 'bad', processed: 'good', rejected: 'bad',
  healthy: 'good', degraded: 'warn', down: 'bad',
};
const StatusPill = ({ s }: { s: string }) => <Pill tone={statusTone[s] ?? 'neutral'}>{s}</Pill>;

function downloadCsv(name: string, rows: (string | number)[][]) {
  const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

// ---------------- widgets ----------------

type W = (p: WidgetProps) => ReactNode;

/** Hatched bar against the previous period: fills to cur/prev, with a marker where the previous period ended. */
const vsPrevious = (cur: number, prev: number | undefined, fmt: (n: number) => string, label: string) => {
  if (!prev) return undefined;
  const top = Math.max(cur, prev);
  return { value: cur / top, marker: prev / top, caption: `Previous ${fmt(prev)}`, label: `${label}: ${fmt(cur)} against ${fmt(prev)} in the previous period` };
};
const SUCCESS_TARGET = 0.95;
const LATENCY_SLO = 1500;

const kpiVolume: W = ({ db, scope }) => {
  const cur = summarize(useScoped(db, scope));
  const prev = previousWindow(db, scope);
  const p = prev && summarize(prev).volume;
  return <Kpi label="Payment volume" value={inr(cur.volume)} sub={`${cur.count.toLocaleString('en-IN')} payments`} delta={change(cur.volume, p)}
    progress={vsPrevious(cur.volume, p, inr, 'Payment volume')} />;
};
const kpiSuccess: W = ({ db, scope }) => {
  const cur = summarize(useScoped(db, scope));
  const prev = previousWindow(db, scope);
  return <Kpi label="Success rate" value={pct(cur.successRate)} tone={cur.successRate < SUCCESS_TARGET ? 'bad' : 'good'}
    delta={change(cur.successRate, prev && summarize(prev).successRate)} sub={`${cur.failed.toLocaleString('en-IN')} failed`}
    progress={{ value: cur.successRate, marker: SUCCESS_TARGET, caption: `Target ${pct(SUCCESS_TARGET, 0)}`, label: `Success rate ${pct(cur.successRate)} against a ${pct(SUCCESS_TARGET, 0)} target` }} />;
};
const kpiFailed: W = ({ db, scope }) => {
  const cur = summarize(useScoped(db, scope));
  const prev = previousWindow(db, scope);
  return <Kpi label="Failed payments" value={cur.failed.toLocaleString()} tone={cur.failed / Math.max(1, cur.count) > 0.05 ? 'bad' : 'neutral'} delta={change(cur.failed, prev && summarize(prev).failed)} invert />;
};
const kpiRevenue: W = ({ db, scope }) => {
  const cur = summarize(useScoped(db, scope));
  const prev = previousWindow(db, scope);
  const p = prev && summarize(prev).revenue;
  return <Kpi label="Net revenue" value={inr(cur.revenue)} delta={change(cur.revenue, p)} sub={`${(cur.count - cur.failed).toLocaleString('en-IN')} paid`} progress={vsPrevious(cur.revenue, p, inr, 'Net revenue')} />;
};
const kpiLatency: W = ({ db, scope }) => {
  const cur = summarize(useScoped(db, scope));
  const prev = previousWindow(db, scope);
  const used = cur.avgLatency / LATENCY_SLO;
  return <Kpi label="Avg auth latency" value={`${Math.round(cur.avgLatency)} ms`} tone={cur.avgLatency > 900 ? 'warn' : 'neutral'} delta={change(cur.avgLatency, prev && summarize(prev).avgLatency)} invert
    progress={{ value: used, warn: used > 0.8, caption: `${pct(used, 0)} of ${LATENCY_SLO / 1000} s SLO`, label: `Average latency uses ${pct(used, 0)} of the ${LATENCY_SLO} ms budget` }} />;
};
const kpiRefunds: W = ({ db, scope }) => {
  const list = db.refunds.filter((r) => r.status === 'pending' && (!scope.merchants?.length || scope.merchants.includes(r.merchant)));
  return <Kpi label="Pending refunds" value={String(list.length)} sub={inr(list.reduce((s, r) => s + r.amount, 0))} tone={list.length > 10 ? 'warn' : 'neutral'} />;
};
const kpiDisputes: W = ({ db, scope }) => {
  const open = db.disputes.filter((d) => (d.status === 'open' || d.status === 'evidence') && (!scope.merchants?.length || scope.merchants.includes(d.merchant)));
  const soon = open.filter((d) => d.dueTs - db.now < 3 * DAY).length;
  return <Kpi label="Open disputes" value={String(open.length)} sub={`${soon} due within 3 days`} tone={soon ? 'warn' : 'neutral'} />;
};
const kpiRisk: W = ({ db, scope }) => {
  const risky = useScoped(db, scope).filter((t) => t.riskScore >= 80 && !db.blockedCustomers.includes(t.customerId));
  return <Kpi label="High-risk payments" value={String(risky.length)} sub={`${new Set(risky.map((t) => t.customerId)).size} customers`} tone={risky.length ? 'warn' : 'good'} />;
};

const volumeTrend: W = ({ db, scope, variant }) => {
  const tx = useScoped(db, scope);
  const { s, labels, tips } = windowSeries(tx, scope, db.now, dataStart(db));
  return <LineChart title="Volume" values={s.map((b) => b.volume)} labels={labels} tips={tips} format={inr} color="var(--accent-fill)" text={variant === 'text'} height={variant === 'compact' ? 90 : 150} />;
};

const failureTrend: W = ({ db, scope, variant }) => {
  const tx = useScoped(db, scope);
  const { s, labels, tips } = windowSeries(tx, scope, db.now, dataStart(db));
  const { onset } = useRootCause(db, scope);
  const idx = onset ? s.findIndex((b, i) => onset >= b.t && (i === s.length - 1 || onset < s[i + 1].t)) : -1;
  return <LineChart title="Failure rate" values={s.map((b) => b.failRate)} labels={labels} tips={tips} format={(v) => pct(v)} color="var(--bad)" text={variant === 'text'}
    height={variant === 'compact' ? 90 : 150} marker={idx >= 0 ? { index: idx, label: `spike began ${timeOf(onset!)}` } : undefined} />;
};

const methodMix: W = ({ db, scope, variant }) => {
  const tx = useScoped(db, scope);
  const groups = groupBy(tx, (t) => t.method).sort((a, b) => b.count - a.count);
  return <DonutChart title="Payment method mix" text={variant === 'text'} size={variant === 'compact' ? 150 : 196}
    centerValue={tx.length.toLocaleString('en-IN')} centerLabel="payments" labelHeader="Method" valueHeader="Payments" extra={['Volume', 'Success rate']}
    slices={groups.map((g) => ({ key: g.key, label: g.key, value: g.count, color: seriesColor(g.key), rows: segRows(g, g.count / Math.max(1, tx.length)) }))} />;
};

const regionBreakdown: W = ({ db, scope, variant }) => {
  const tx = useScoped(db, scope);
  const total = summarize(tx).volume || 1;
  const groups = groupBy(tx, (t) => t.region).sort((a, b) => b.volume - a.volume);
  return <VerticalBarChart title="Volume by region" text={variant === 'text'} valueHeader="Volume" height={variant === 'compact' ? 160 : 220}
    items={groups.map((g) => ({ key: g.key, label: g.key, value: g.volume, display: inr(g.volume), color: seriesColor(g.key), rows: segRows(g, g.volume / total) }))} />;
};

const gatewayStatus: W = ({ db, scope, variant }) => {
  const tx = useScoped(db, { ...scope, gateways: undefined });
  const rows = db.gateways.map((g) => {
    const s = summarize(tx.filter((t) => t.gateway === g.name));
    return { g, s };
  });
  if (variant === 'text') return <DataTable columns={['Gateway', 'Status', 'Success', 'Latency', 'Card share']} rows={rows.map(({ g, s }) => [g.name, g.status, pct(s.successRate), `${Math.round(s.avgLatency)} ms`, pct(g.routingShare, 0)])} />;
  return (
    <div className="gateway-grid">
      {rows.map(({ g, s }) => (
        <div key={g.name} className={`gateway lift tone-${statusTone[g.status]}`}>
          <div className="gateway-head"><BrandName name={g.name} size={20} /><StatusPill s={g.status} /></div>
          <div className="gateway-body">
            <RadialGauge value={s.count ? s.successRate : 0} size={66} thickness={10} display={s.count ? pct(s.successRate) : '—'} label={s.count ? 'success' : 'no traffic'} />
            <dl className="gateway-metrics">
              <div><dt>Latency</dt><dd className="num">{s.count ? `${Math.round(s.avgLatency)} ms` : '—'}</dd></div>
              <div><dt>Card share</dt><dd className="num">{pct(g.routingShare, 0)}</dd></div>
              <div><dt>Payments</dt><dd className="num">{s.count.toLocaleString('en-IN')}</dd></div>
            </dl>
          </div>
        </div>
      ))}
    </div>
  );
};

const topMerchants: W = ({ db, scope, variant, goIntent }) => {
  const groups = groupBy(useScoped(db, { ...scope, merchants: undefined }), (t) => t.merchant).sort((a, b) => b.revenue - a.revenue).slice(0, 6);
  if (variant === 'text') return <DataTable columns={['Merchant', 'Revenue', 'Success']} rows={groups.map((g) => [g.key, inr(g.revenue), pct(g.successRate)])} />;
  return <RowFills header={['Merchant', variant === 'compact' ? 'Revenue' : 'Success · Net revenue']} items={groups.map((g) => ({
    key: g.key, label: <BrandName name={g.key} size={20} />, value: g.revenue, display: inr(g.revenue), color: 'var(--accent-fill)',
    secondary: variant === 'compact' ? undefined : pct(g.successRate), title: `Open merchant health for ${g.key}`,
    onClick: () => goIntent('merchant_health', `How is ${g.key} doing?`),
  }))} />;
};

/** Short axis labels; the tooltip carries the code and its full description. */
const CODE_LABEL: Record<string, string> = {
  ISSUER_TIMEOUT: 'Issuer timeout', INSUFFICIENT_FUNDS: 'Low funds', INVALID_CVV: 'Invalid CVV', BANK_DECLINED: 'Bank declined',
  UPI_PIN_INCORRECT: 'Wrong UPI PIN', NETWORK_ERROR: 'Network', RISK_BLOCKED: 'Risk blocked', TLS_HANDSHAKE_FAILED: 'TLS handshake',
};

const errorCodes: W = ({ db, scope, variant }) => {
  const failed = useScoped(db, scope).filter((t) => t.status === 'failed');
  const groups = groupBy(failed, (t) => t.errorCode ?? 'UNKNOWN').sort((a, b) => b.count - a.count);
  if (!groups.length) return <Empty>No failures in this window.</Empty>;
  // Six bars at most; the long tail folds into "Other" so labels never collide.
  const top = groups.slice(0, groups.length > 7 ? 6 : 7), rest = groups.slice(top.length);
  const bars = top.length + (rest.length ? 1 : 0);
  const rows = (count: number, lost: number): TipRow[] => [
    { label: 'Failures', value: count.toLocaleString('en-IN') },
    { label: 'Share of failures', value: pct(count / failed.length) },
    { label: 'Value lost', value: inrExact(lost) },
  ];
  const items = top.map((g, i) => ({
    key: g.key, label: CODE_LABEL[g.key] ?? g.key, head: g.key, note: ERROR_CODES[g.key] ?? 'Unclassified error', value: g.count,
    display: g.count.toLocaleString('en-IN'), color: severityColor(i, bars), rows: rows(g.count, g.volume),
  }));
  if (rest.length) {
    const n = rest.reduce((a, g) => a + g.count, 0);
    items.push({ key: 'OTHER', label: 'Other', head: `Other (${rest.length} codes)`, note: rest.map((g) => g.key).join(', '), value: n,
      display: n.toLocaleString('en-IN'), color: OTHER, rows: rows(n, rest.reduce((a, g) => a + g.volume, 0)) });
  }
  return <VerticalBarChart title="Error codes" text={variant === 'text'} valueHeader="Failures" height={variant === 'compact' ? 160 : 220} items={items} />;
};

const recentTx: W = ({ db, scope, variant }) => {
  // Latest 50 in scope; the table shows 5–8 and expands on demand.
  const tx = applyScope(db.transactions, scope).slice(0, 50);
  const cols = variant === 'compact' ? ['Time', 'Amount', 'Status'] : ['Time', 'ID', 'Merchant', 'Method', 'Amount', 'Status'];
  return <DataTable maxRows={variant === 'compact' ? 5 : 8} columns={cols} rows={tx.map((t) => variant === 'compact'
    ? [timeOf(t.ts), inr(t.amount), <StatusPill s={t.status} />]
    : [timeOf(t.ts), <code>{t.id}</code>, <BrandName name={t.merchant} />, <BrandName name={t.method} />, inr(t.amount), <StatusPill s={t.status} />])} />;
};

const EVENT_FOCUS: Partial<Record<IntentId, RegExp>> = {
  reconcile_settlements: /settle|nimbus|ledger/i,
  review_fraud: /risk|velocity|fraud|block|CUS-/i,
};
const alertsFeed: W = ({ db, intent, scope, variant }) => {
  const from = Math.min(scope.from ?? db.now - DAY, db.now - DAY);
  const focus = EVENT_FOCUS[intent];
  const grow = useGrow();
  const all = db.events.filter((e) => (focus ? focus.test(`${e.title} ${e.detail} ${e.source}`) : e.ts >= from));
  const list = all.slice(0, (variant === 'compact' ? 4 : 7) + extraRows(grow, 64));
  return (
    <ol className="timeline" {...(all.length > list.length - extraRows(grow, 64) ? { 'data-grow': '' } : {})}>
      {list.map((e) => (
        <li key={e.id} className={`sev-${e.severity}`}>
          <div className="tl-time">{ago(e.ts, Date.now())}</div>
          <div><strong>{e.title}</strong> <span className="muted small">· {e.source}</span><div className="muted small">{e.detail}</div></div>
        </li>
      ))}
      {!list.length && <Empty>No events.</Empty>}
    </ol>
  );
};

const settlementsTable: W = ({ db, scope, variant }) => {
  const rows = db.settlements.filter((s) => !scope.gateways?.length || scope.gateways.includes(s.gateway)).slice().sort((a, b) => b.date - a.date);
  return <DataTable maxRows={variant === 'compact' ? 6 : 8} columns={variant === 'compact' ? ['Batch', 'Diff', 'Status'] : ['Batch', 'Date', 'Gateway', 'Expected', 'Settled', 'Diff', 'Status']}
    rows={rows.map((s) => variant === 'compact'
      ? [s.id, inr(s.expected - s.settled), <StatusPill s={s.status} />]
      : [s.id, dateOf(s.date), <BrandName name={s.gateway} />, inr(s.expected), inr(s.settled), s.expected - s.settled ? <span className="tone-bad">{inr(s.expected - s.settled)}</span> : '—', <StatusPill s={s.status} />])} />;
};

const refundsQueue: W = ({ db, scope, variant }) => {
  const rows = db.refunds.filter((r) => (!scope.merchants?.length || scope.merchants.includes(r.merchant))).sort((a, b) => Number(b.status === 'pending') - Number(a.status === 'pending') || a.requestedTs - b.requestedTs);
  return <DataTable maxRows={variant === 'compact' ? 5 : 8} columns={variant === 'compact' ? ['Refund', 'Amount', 'Status'] : ['Refund', 'Merchant', 'Amount', 'Reason', 'Requested', 'Status']}
    rows={rows.map((r) => variant === 'compact' ? [r.id, inr(r.amount), <StatusPill s={r.status} />]
      : [<>{r.id}{r.flagged && r.status === 'pending' && <> <Pill tone="warn">flagged</Pill></>}</>, <BrandName name={r.merchant} />, inr(r.amount), r.reason, ago(r.requestedTs, db.now), <StatusPill s={r.status} />])} />;
};

const disputesTable: W = ({ db, scope, variant }) => {
  const rows = db.disputes.filter((d) => (!scope.merchants?.length || scope.merchants.includes(d.merchant))).sort((a, b) => a.dueTs - b.dueTs);
  return <DataTable maxRows={variant === 'compact' ? 5 : 8} columns={variant === 'compact' ? ['Dispute', 'Due', 'Status'] : ['Dispute', 'Merchant', 'Amount', 'Reason', 'Due', 'Status']}
    rows={rows.map((d) => variant === 'compact' ? [d.id, dateOf(d.dueTs), <StatusPill s={d.status} />]
      : [d.id, <BrandName name={d.merchant} />, inr(d.amount), d.reason, dateOf(d.dueTs), <StatusPill s={d.status} />])} />;
};

// ---------- Investigate failures workflow ----------

const impactSummary: W = ({ db, scope }) => {
  const failed = useScoped(db, scope).filter((t) => t.status === 'failed');
  const recovered = useScoped(db, scope).filter((t) => t.retried && t.status === 'success').length;
  return (
    <KpiRow>
      <Kpi label="Failed payments" value={failed.length.toLocaleString()} tone="bad" />
      <Kpi label="Revenue at risk" value={inr(failed.reduce((s, t) => s + t.amount, 0))} tone="bad" />
      <Kpi label="Customers affected" value={String(new Set(failed.map((t) => t.customerId)).size)} />
      <Kpi label="Recovered by retry" value={String(recovered)} tone={recovered ? 'good' : 'neutral'} />
    </KpiRow>
  );
};

const failedTx: W = ({ db, scope, variant }) => {
  const [code, setCode] = useState<string | null>(null);
  const all = useScoped(db, scope).filter((t) => t.status === 'failed');
  const codes = [...new Set(all.map((t) => t.errorCode ?? 'UNKNOWN'))];
  const list = code ? all.filter((t) => (t.errorCode ?? 'UNKNOWN') === code) : all;
  return (
    <div className="stack">
      <div className="toolbar">
        <div className="chips" role="group" aria-label="Filter by error code">
          <button className={`chip ${!code ? 'on' : ''}`} onClick={() => setCode(null)}>All {all.length}</button>
          {codes.slice(0, variant === 'compact' ? 2 : 6).map((c) => (
            <button key={c} className={`chip ${code === c ? 'on' : ''}`} onClick={() => setCode(c)}>{c} {all.filter((t) => t.errorCode === c).length}</button>
          ))}
        </div>
        <button className="btn ghost sm" onClick={() => downloadCsv('failed-transactions.csv', [['id', 'time', 'merchant', 'method', 'gateway', 'bank', 'amount', 'error'], ...list.map((t) => [t.id, new Date(t.ts).toISOString(), t.merchant, t.method, t.gateway, t.bank, t.amount, t.errorCode ?? ''])])}><Icon name="download" size={14} /> Export CSV</button>
      </div>
      <DataTable maxRows={variant === 'compact' ? 5 : 8}
        columns={variant === 'compact' ? ['Time', 'Amount', 'Error'] : ['Time', 'ID', 'Merchant', 'Method', 'Gateway', 'Bank', 'Amount', 'Error']}
        rows={list.map((t) => variant === 'compact' ? [timeOf(t.ts), inr(t.amount), <code>{t.errorCode}</code>]
          : [timeOf(t.ts), <code>{t.id}</code>, <BrandName name={t.merchant} />, <BrandName name={t.method} />, <BrandName name={t.gateway} />, t.bank, inr(t.amount), <code title={ERROR_CODES[t.errorCode ?? '']}>{t.errorCode}{t.retried ? <Icon name="retry" size={12} className="inline-icon" label="retried" /> : null}</code>])} />
    </div>
  );
};

const DIM_KEY: Record<string, keyof Scope> = { gateway: 'gateways', bank: 'banks', method: 'methods', region: 'regions', merchant: 'merchants' };

const rootCause: W = ({ db, scope, refine, completeStage, variant }) => {
  const { clusters, onset } = useRootCause(db, scope);
  if (!clusters.length) return <Empty>Not enough failures in this window to find an abnormal segment.</Empty>;
  const [top, ...rest] = clusters;
  const focus = (c: Cluster) => refine(Object.fromEntries(Object.entries(c.dims).map(([k, v]) => [DIM_KEY[k], [v]])) as Partial<Scope>);
  return (
    <div className="stack">
      <div className="callout tone-bad">
        <div className="eyebrow">Most likely root cause</div>
        <div className="callout-title">{top.label}</div>
        <p>{describeCluster(top)}</p>
        {onset && <p className="muted small">Change-point detected at <strong>{timeOf(onset)}</strong> — failures in this segment jumped from baseline.</p>}
        <div className="row gap">
          <button className="btn sm" onClick={() => { completeStage('root'); }}>Confirm root cause</button>
          <button className="btn ghost sm" onClick={() => focus(top)}>Focus all widgets on this segment</button>
        </div>
      </div>
      {variant !== 'compact' && (
        <BarList items={rest.map((c) => ({ label: c.label, value: c.lift, display: `${c.lift.toFixed(1)}× baseline · ${pct(c.shareOfFailures, 0)} of failures`, tone: 'warn' }))} />
      )}
    </div>
  );
};

const relatedEvents: W = ({ db, scope, completeStage }) => {
  const { events, onset } = useRootCause(db, scope);
  return (
    <div className="stack">
      <ol className="timeline">
        {events.slice(0, 6).map(({ event: e, relevance, why, role }) => (
          <li key={e.id} className={`sev-${e.severity}`}>
            <div className="tl-time">{timeOf(e.ts)}</div>
            <div>
              <div className="row gap"><strong>{e.title}</strong><Pill tone={role === 'likely cause' ? 'bad' : role === 'symptom' ? 'warn' : 'neutral'}>{role}</Pill></div>
              <div className="muted small">{e.detail}</div>
              <div className="relevance"><div className="bar"><div className="bar-fill tone-accent" style={{ width: `${relevance * 100}%` }} /></div><span className="small muted">{why}</span></div>
            </div>
          </li>
        ))}
        {!events.length && <Empty>No changes or alerts near the failure onset.</Empty>}
      </ol>
      {onset && <button className="btn sm self-start" onClick={() => completeStage('events')}>These explain it — go to resolution <Icon name="arrowRight" size={14} /></button>}
    </div>
  );
};

const resolution: W = ({ db, scope, completeStage }) => {
  const { top, windowTx } = useRootCause(db, scope);
  const gw = top?.dims.gateway ?? 'Kestrel';
  const g = db.gateways.find((x) => x.name === gw);
  const alt = db.gateways.filter((x) => x.name !== gw && x.status === 'healthy').sort((a, b) => a.routingShare - b.routingShare)[0]?.name ?? 'Aurora';
  const failed = windowTx.filter((t) => t.status === 'failed' && !t.retried);
  const recoverable = failed.filter((t) => ['ISSUER_TIMEOUT', 'TLS_HANDSHAKE_FAILED', 'NETWORK_ERROR'].includes(t.errorCode ?? ''));
  const merchants = [...new Set(windowTx.filter((t) => t.status === 'failed').map((t) => t.merchant))];
  const rerouted = (g?.routingShare ?? 0) === 0;
  const rolledBack = g?.status === 'healthy';
  const retried = windowTx.some((t) => t.retried) && !recoverable.length;
  const notified = merchants.every((m) => db.notifiedMerchants.includes(m));
  const restored = rolledBack && (g?.routingShare ?? 0) > 0;
  const [lastRetry, setLastRetry] = useState<string>();

  const steps: { title: string; detail: string; done: boolean; action: ReactNode }[] = [
    { title: `Stop the bleeding: reroute ${gw} card traffic → ${alt}`, detail: 'New payments avoid the failing path within seconds.', done: rerouted || restored,
      action: <button className="btn sm" disabled={rerouted || restored} onClick={() => api.reroute(gw, alt)}>Reroute</button> },
    { title: `Ask ${gw} to roll back the last deploy`, detail: 'The v4.12 TLS change preceded the onset by minutes.', done: rolledBack,
      action: <button className="btn sm" disabled={rolledBack} onClick={() => api.rollback(gw)}>Request rollback</button> },
    { title: retried ? 'Retried recoverable failures' : `Retry ${recoverable.length} recoverable failures`, detail: lastRetry ?? 'Only transient errors (timeouts, TLS, network) are retried; declines are not.', done: retried,
      action: <button className="btn sm" disabled={!recoverable.length} onClick={() => { const n = api.retryFailed(recoverable.map((t) => t.id)); setLastRetry(`${n} of ${recoverable.length} recovered${rerouted || rolledBack ? '' : ' — fix the path first for better recovery'}.`); }}>Retry</button> },
    { title: `Notify ${merchants.length} affected merchants`, detail: merchants.slice(0, 4).join(', ') + (merchants.length > 4 ? '…' : ''), done: notified,
      action: <button className="btn sm" disabled={notified} onClick={() => api.notifyMerchants(merchants)}>Notify</button> },
    { title: 'Restore normal routing', detail: 'Once the gateway is healthy again.', done: restored,
      action: <button className="btn sm" disabled={!rolledBack || restored} onClick={() => { api.restoreRouting(); completeStage('resolve'); }}>Restore</button> },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  return (
    <div className="stack">
      <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={doneCount} aria-label="Resolution progress">
        <div className="progress-fill" style={{ width: `${(doneCount / steps.length) * 100}%` }} />
      </div>
      <ol className="playbook">
        {steps.map((s, i) => (
          <li key={i} className={s.done ? 'done' : ''}>
            <span className="step-dot" aria-hidden>{s.done ? <Icon name="check" size={12} /> : i + 1}</span>
            <div className="grow"><strong>{s.title}</strong><div className="muted small">{s.detail}</div></div>
            {s.action}
          </li>
        ))}
      </ol>
      {doneCount === steps.length && <div className="callout tone-good"><strong>Incident resolved.</strong> Failure rate is back on its normal path and every step is in the audit log.</div>}
    </div>
  );
};

// ---------- Settlements ----------

const settlementMismatches: W = ({ db }) => {
  const list = db.settlements.filter((s) => s.status === 'mismatch');
  if (!list.length) return <div className="callout tone-good"><Icon name="check" /> All batches reconcile.</div>;
  return (
    <ul className="cards">
      {list.map((s) => {
        const evidence = db.events.find((e) => e.source === 'Settlements' || (e.source === s.gateway && /settle/i.test(e.title)));
        return (
          <li key={s.id} className="card-item">
            <div className="row between"><strong>{s.id} · {s.gateway} · {dateOf(s.date)}</strong><span className="tone-bad">short {inr(s.expected - s.settled)}</span></div>
            <div className="muted small">Expected {inr(s.expected)} from {s.txCount} payments, settled {inr(s.settled)}.</div>
            {evidence && s.gateway === 'Nimbus' && <div className="small">Likely cause: <em>{evidence.title}</em></div>}
            <button className="btn sm" onClick={() => api.resolveSettlement(s.id)}>Re-request file & reconcile</button>
          </li>
        );
      })}
    </ul>
  );
};

const closeout: W = ({ db, completeStage }) => {
  const [signed, setSigned] = useState(false);
  const mismatches = db.settlements.filter((s) => s.status === 'mismatch').length;
  const items = [
    { label: 'All mismatched batches reconciled', ok: mismatches === 0 },
    { label: "Today's batches pending (expected — settle tomorrow)", ok: true },
    { label: 'Ledger totals exported', ok: signed },
  ];
  return (
    <div className="stack">
      <ul className="checklist">{items.map((i) => <li key={i.label} className={i.ok ? 'ok' : ''}><Icon name={i.ok ? 'check' : 'circle'} size={14} /> {i.label}</li>)}</ul>
      <button className="btn" disabled={mismatches > 0 || signed} onClick={() => {
        downloadCsv('settlements.csv', [['batch', 'date', 'gateway', 'expected', 'settled', 'status'], ...db.settlements.map((s) => [s.id, dateOf(s.date), s.gateway, s.expected, s.settled, s.status])]);
        setSigned(true); completeStage('close');
      }}>{signed ? 'Signed off' : mismatches ? `Resolve ${mismatches} mismatch${mismatches > 1 ? 'es' : ''} first` : 'Export & sign off'}</button>
    </div>
  );
};

// ---------- Revenue ----------

const revenueBreakdown: W = ({ db, scope, variant }) => {
  const [dim, setDim] = useState<'method' | 'region' | 'merchant' | 'gateway'>('method');
  const tx = useScoped(db, scope);
  const total = summarize(tx).revenue || 1;
  const all = groupBy(tx, (t) => t[dim]).sort((a, b) => b.revenue - a.revenue);
  // Merchants: the top six get one tone each, the long tail folds into a grey "Other".
  const top = dim === 'merchant' ? all.slice(0, 6) : all, rest = all.slice(top.length);
  const brand = dim === 'merchant' || dim === 'gateway';
  const slices: DonutSlice[] = top.map((g, i) => ({ key: g.key, label: g.key, value: g.revenue, color: seriesColor(g.key, i), brand, rows: segRows(g, g.revenue / total, 'revenue') }));
  if (rest.length) {
    const o = summarize(rest.flatMap((g) => g.list));
    slices.push({ key: 'Other', label: `Other (${rest.length})`, value: o.revenue, color: OTHER, note: rest.map((g) => g.key).join(', '), rows: segRows(o, o.revenue / total, 'revenue') });
  }
  return (
    <div className="stack">
      <div className="chips" role="tablist" aria-label="Break down by">
        {(['method', 'region', 'merchant', 'gateway'] as const).map((d) => <button key={d} role="tab" aria-selected={dim === d} className={`chip ${dim === d ? 'on' : ''}`} onClick={() => setDim(d)}>{d}</button>)}
      </div>
      <DonutChart key={dim} title={`Revenue by ${dim}`} text={variant === 'text'} slices={slices} format={inr} labelHeader={dim} valueHeader="Net revenue" extra={['Payments', 'Success rate']}
        centerValue={inr(summarize(tx).revenue)} centerLabel="net revenue" size={variant === 'compact' ? 150 : 196} />
    </div>
  );
};

const reportExport: W = ({ db, scope, completeStage }) => {
  const tx = useScoped(db, scope);
  const s = summarize(tx);
  const summary = `Revenue report (${scope.timeLabel ?? 'all time'}): ${inr(s.revenue)} net revenue from ${s.count.toLocaleString()} payments, ${pct(s.successRate)} success rate. Top merchant: ${groupBy(tx, (t) => t.merchant).sort((a, b) => b.revenue - a.revenue)[0]?.key ?? '—'}.`;
  const [copied, setCopied] = useState(false);
  return (
    <div className="stack">
      <p className="summary-text">{summary}</p>
      <div className="row gap wrap">
        <button className="btn sm" onClick={() => { navigator.clipboard?.writeText(summary); setCopied(true); completeStage('report'); }}><Icon name={copied ? 'check' : 'copy'} size={14} /> {copied ? 'Copied' : 'Copy summary'}</button>
        <button className="btn ghost sm" onClick={() => { downloadCsv('revenue-by-merchant.csv', [['merchant', 'revenue', 'payments', 'success_rate'], ...groupBy(tx, (t) => t.merchant).map((g) => [g.key, g.revenue, g.count, g.successRate.toFixed(4)])]); completeStage('report'); }}><Icon name="download" size={14} /> Download CSV</button>
      </div>
    </div>
  );
};

// ---------- Disputes ----------

const disputeDeadlines: W = ({ db }) => {
  const open = db.disputes.filter((d) => d.status === 'open' || d.status === 'evidence').sort((a, b) => a.dueTs - b.dueTs);
  return <BarList items={open.map((d) => {
    const days = Math.max(0, (d.dueTs - db.now) / DAY);
    return { label: `${d.id} · ${d.merchant}`, value: Math.max(0.3, 14 - days), display: `${days.toFixed(1)} days left`, tone: days < 3 ? 'bad' : days < 7 ? 'warn' : 'accent' };
  })} max={14} />;
};

const DOCS = ['Invoice', 'Delivery proof', 'Customer messages', 'Refund policy'];
const disputeWorkbench: W = ({ db, completeStage }) => {
  const open = db.disputes.filter((d) => d.status === 'open' || d.status === 'evidence').sort((a, b) => a.dueTs - b.dueTs);
  const [sel, setSel] = useState<string>();
  const d = open.find((x) => x.id === sel) ?? open[0];
  if (!d) return <div className="callout tone-good">No disputes need a response.</div>;
  return (
    <div className="stack">
      <label className="field">Dispute
        <select value={d.id} onChange={(e) => setSel(e.target.value)}>
          {open.map((x) => <option key={x.id} value={x.id}>{x.id} — {x.merchant} — {inr(x.amount)} — due {dateOf(x.dueTs)}</option>)}
        </select>
      </label>
      <div className="muted small">Reason: {d.reason}</div>
      <div className="chips">{DOCS.map((doc) => (
        <button key={doc} className={`chip ${d.evidence.includes(doc) ? 'on' : ''}`} aria-pressed={d.evidence.includes(doc)} onClick={() => api.attachEvidence(d.id, doc)}><Icon name={d.evidence.includes(doc) ? 'check' : 'plus'} size={12} /> {doc}</button>
      ))}</div>
      <button className="btn" disabled={d.evidence.length < 2} onClick={() => { api.submitDispute(d.id); if (open.length === 1) completeStage('respond'); }}>
        {d.evidence.length < 2 ? 'Attach at least 2 documents' : `Submit response for ${d.id}`}
      </button>
    </div>
  );
};

// ---------- Refunds ----------

const refundReview: W = ({ db, completeStage }) => {
  const list = db.refunds.filter((r) => r.status === 'pending' && r.flagged);
  if (!list.length) return <div className="stack"><div className="callout tone-good">No flagged refunds left to verify.</div><button className="btn sm self-start" onClick={() => completeStage('verify')}>Continue to bulk processing</button></div>;
  return (
    <ul className="cards">
      {list.map((r) => {
        const disputes = db.disputes.filter((d) => d.txId === r.txId).length;
        return (
          <li key={r.id} className="card-item">
            <div className="row between"><strong>{r.id} · {r.merchant}</strong><strong>{inr(r.amount)}</strong></div>
            <div className="muted small">{r.reason} · requested {ago(r.requestedTs, db.now)} · why flagged: {r.amount > 6000 ? 'high value' : 'unusual pattern'}{disputes ? ' · also disputed!' : ''}</div>
            <div className="row gap"><button className="btn sm" onClick={() => api.processRefunds([r.id])}>Approve</button><button className="btn ghost sm" onClick={() => api.rejectRefund(r.id)}>Reject</button></div>
          </li>
        );
      })}
    </ul>
  );
};

const refundBulk: W = ({ db, completeStage }) => {
  const list = db.refunds.filter((r) => r.status === 'pending' && !r.flagged);
  const flagged = db.refunds.filter((r) => r.status === 'pending' && r.flagged).length;
  return (
    <div className="stack">
      <Kpi label="Ready to process" value={String(list.length)} sub={inr(list.reduce((s, r) => s + r.amount, 0))} />
      {flagged > 0 && <div className="muted small">{flagged} flagged refunds are held back for manual verification.</div>}
      <button className="btn" disabled={!list.length} onClick={() => { api.processRefunds(list.map((r) => r.id)); completeStage('process'); }}>{list.length ? `Process all ${list.length}` : <><Icon name="check" size={14} /> Queue is clear</>}</button>
    </div>
  );
};

// ---------- Fraud ----------

function suspicious(db: Database, scope: Scope) {
  const tx = applyScope(db.transactions, scope, { ignoreStatus: true }).filter((t) => t.riskScore >= 80);
  return groupBy(tx, (t) => t.customerId).map((g) => ({
    customer: g.key, attempts: g.count, failed: g.failed, merchants: [...new Set(g.list.map((t) => t.merchant))],
    banks: new Set(g.list.map((t) => t.bank)).size, avg: g.volume / g.count, span: (Math.max(...g.list.map((t) => t.ts)) - Math.min(...g.list.map((t) => t.ts))) / 3_600_000,
  })).filter((c) => c.attempts >= 3).sort((a, b) => b.attempts - a.attempts);
}

/** Filters that can hide results, with a readable description of what is active. */
const NARROWING: (keyof Scope)[] = ['methods', 'regions', 'gateways', 'banks', 'merchants', 'minAmount', 'maxAmount'];
const activeFilters = (scope: Scope) => NARROWING.filter((k) => scope[k] !== undefined && (!Array.isArray(scope[k]) || (scope[k] as unknown[]).length));
const filterText = (scope: Scope) => activeFilters(scope).map((k) => Array.isArray(scope[k]) ? (scope[k] as string[]).join(' / ') : k === 'minAmount' ? `≥ ${inr(scope.minAmount!)}` : `≤ ${inr(scope.maxAmount!)}`).join(', ');

/** A compact empty state that says what your filters hid and offers to widen them, instead of a big blank card. */
function FilteredEmpty({ what, outside, scope, widen }: { what: string; outside: ReactNode; scope: Scope; widen: WidgetProps['widen'] }) {
  return (
    <div className="empty-filtered">
      <Icon name="info" size={14} />
      <div className="grow">
        <strong>No {what} for {filterText(scope)}.</strong> <span className="muted">{outside}</span>
      </div>
      <button className="btn ghost sm" onClick={() => widen(activeFilters(scope))}>Show all</button>
    </div>
  );
}

const riskClusters: W = ({ db, scope, widen }) => {
  const list = suspicious(db, scope);
  if (!list.length) {
    const outside = activeFilters(scope).length ? suspicious(db, Object.fromEntries(Object.entries(scope).filter(([k]) => !NARROWING.includes(k as keyof Scope)))) : [];
    if (outside.length) return <FilteredEmpty what="suspicious clusters" scope={scope} widen={widen}
      outside={<>{outside.length} outside your filter: {outside.map((c) => `${c.customer} (${[...new Set(c.merchants)].join(', ')})`).join('; ')}.</>} />;
    return <Empty>No suspicious clusters right now.</Empty>;
  }
  return (
    <ul className="cards">
      {list.map((c) => (
        <li key={c.customer} className="card-item">
          <div className="row between"><strong>{c.customer}</strong>{db.blockedCustomers.includes(c.customer) ? <Pill tone="neutral">blocked</Pill> : <Pill tone="bad">card testing pattern</Pill>}</div>
          <div className="small">{c.attempts} low-value attempts (avg {inr(c.avg)}) in {c.span.toFixed(1)}h across {c.banks} banks · {c.failed} failed · at {c.merchants.join(', ')}</div>
        </li>
      ))}
    </ul>
  );
};

const fraudActions: W = ({ db, scope, completeStage, widen }) => {
  const list = suspicious(db, scope);
  const [allowed, setAllowed] = useState<string[]>([]);
  const pending = list.filter((c) => !db.blockedCustomers.includes(c.customer) && !allowed.includes(c.customer));
  return (
    <div className="stack">
      {list.map((c) => {
        const blocked = db.blockedCustomers.includes(c.customer);
        return (
          <div key={c.customer} className="row between card-item">
            <span><strong>{c.customer}</strong> <span className="muted small">{c.attempts} attempts</span></span>
            <span className="row gap">
              <button className="btn danger sm" disabled={blocked} onClick={() => { api.blockCustomer(c.customer); if (pending.length <= 1) completeStage('decide'); }}>{blocked ? 'Blocked' : 'Block'}</button>
              <button className="btn ghost sm" disabled={blocked || allowed.includes(c.customer)} onClick={() => { setAllowed([...allowed, c.customer]); if (pending.length <= 1) completeStage('decide'); }}>Allow</button>
            </span>
          </div>
        );
      })}
      {!pending.length && (list.length || !activeFilters(scope).length
        ? <div className="callout tone-good">All suspicious customers reviewed.</div>
        : <FilteredEmpty what="customers to review" scope={scope} widen={widen} outside="Your filters leave nothing to decide here." />)}
    </div>
  );
};

// ---------- Merchant / gateway / compare ----------

const merchantProfile: W = ({ db, scope, refine }) => {
  const m = scope.merchants?.[0];
  if (!m) {
    return (
      <label className="field">Which merchant?
        <select defaultValue="" onChange={(e) => refine({ merchants: [e.target.value] })}>
          <option value="" disabled>Choose a merchant…</option>
          {db.merchants.map((x) => <option key={x}>{x}</option>)}
        </select>
      </label>
    );
  }
  const tx = applyScope(db.transactions, scope, { ignoreStatus: true });
  const s = summarize(tx);
  const disputes = db.disputes.filter((d) => d.merchant === m && (d.status === 'open' || d.status === 'evidence')).length;
  const refunds = db.refunds.filter((r) => r.merchant === m && r.status === 'pending').length;
  const health = s.successRate > 0.96 && disputes < 3 ? 'healthy' : s.successRate > 0.92 ? 'degraded' : 'down';
  const platform = summarize(applyScope(db.transactions, { ...scope, merchants: undefined }, { ignoreStatus: true })).revenue || 1;
  const rank = groupBy(applyScope(db.transactions, { ...scope, merchants: undefined }, { ignoreStatus: true }), (t) => t.merchant)
    .sort((a, b) => b.revenue - a.revenue).findIndex((g) => g.key === m) + 1;
  return (
    <div className="stack">
      <div className="row gap"><BrandMark name={m} size={30} /><h3 className="merchant-name">{m}</h3><StatusPill s={health} /></div>
      <KpiRow>
        <Kpi label="Revenue" value={inr(s.revenue)} />
        <Kpi label="Success rate" value={pct(s.successRate)} tone={s.successRate < 0.95 ? 'bad' : 'good'} />
        <Kpi label="Open disputes" value={String(disputes)} tone={disputes ? 'warn' : 'neutral'} />
        <Kpi label="Pending refunds" value={String(refunds)} />
      </KpiRow>
      <div>
        <HatchBar value={s.revenue / platform} label={`${m} earns ${pct(s.revenue / platform)} of platform revenue`} caption="" />
        <div className="kpi-sub"><span className="num">{pct(s.revenue / platform)} of platform revenue</span><span className="num">rank #{rank} of {db.merchants.length}</span></div>
      </div>
    </div>
  );
};

const routingControl: W = ({ db, completeStage }) => (
  <div className="stack">
    <div className="routing">
      {db.gateways.map((g) => (
        <div key={g.name} className="routing-row">
          <span className="routing-name"><BrandName name={g.name} /> <StatusPill s={g.status} /></span>
          <div className="bar grow"><div className={`bar-fill tone-${statusTone[g.status]}`} style={{ width: `${g.routingShare * 100}%` }} /></div>
          <span className="mono">{pct(g.routingShare, 0)}</span>
        </div>
      ))}
    </div>
    <div className="row gap wrap">
      {db.gateways.filter((g) => g.routingShare > 0 && g.status !== 'healthy').map((g) => {
        const to = GATEWAYS.find((x) => x !== g.name && db.gateways.find((y) => y.name === x)?.status === 'healthy') ?? 'Aurora';
        return <button key={g.name} className="btn sm" onClick={() => { api.reroute(g.name, to); completeStage('routing'); }}>Fail over {g.name} → {to}</button>;
      })}
      <button className="btn ghost sm" onClick={() => api.restoreRouting()}>Restore defaults</button>
    </div>
  </div>
);

const comparison: W = ({ db, scope, entities, variant }) => {
  const cmp = entities.compare ?? { dim: 'method' as const, values: ['UPI', 'Card', 'NetBanking', 'Wallet'] };
  const base = applyScope(db.transactions, { ...scope, methods: undefined, gateways: undefined, regions: undefined, banks: undefined }, { ignoreStatus: true });
  const rows = cmp.values.map((v) => ({ v, s: summarize(base.filter((t) => String(t[cmp.dim]) === v)) }));
  const best = (f: (s: typeof rows[0]['s']) => number, hi = true) => rows.reduce((a, b) => ((f(b.s) > f(a.s)) === hi ? b : a)).v;
  const bestSR = best((s) => s.successRate), bestLat = best((s) => s.avgLatency, false), bestVol = best((s) => s.volume);
  const [a, b] = rows;
  const insight = a && b ? `${a.v} ${a.s.successRate > b.s.successRate ? 'outperforms' : 'trails'} ${b.v} on success rate by ${Math.abs((a.s.successRate - b.s.successRate) * 100).toFixed(1)} pts; ${bestVol} carries the most volume.` : '';
  const mark = (v: string, w: string) => (v === w ? <Icon name="star" size={12} className="inline-icon tone-accent" label="best" /> : null);
  return (
    <div className="stack">
      {variant !== 'text' && (
        <div className="compare-gauges">
          {rows.map(({ v, s }) => (
            <div key={v} className="compare-gauge">
              <RadialGauge value={s.successRate} size={96} thickness={9} display={pct(s.successRate)} label="success" />
              <span className="compare-gauge-name"><BrandName name={v} size={16} />{v === bestSR && <Icon name="star" size={12} className="tone-accent" label="best success rate" />}</span>
              <span className="muted small num">{s.count.toLocaleString('en-IN')} payments</span>
            </div>
          ))}
        </div>
      )}
      <DataTable columns={['', 'Payments', 'Volume', 'Success rate', 'Avg latency', 'Avg ticket']}
        rows={rows.map(({ v, s }) => [<strong><BrandName name={v} /></strong>, s.count.toLocaleString(), <>{inr(s.volume)}{mark(v, bestVol)}</>, <>{pct(s.successRate)}{mark(v, bestSR)}</>, <>{Math.round(s.avgLatency)} ms{mark(v, bestLat)}</>, inr(s.volume / Math.max(1, s.count))])} />
      {insight && <p className="summary-text">{insight}</p>}
    </div>
  );
};

// ---------- step summaries (four metrics in a strip) ----------

const disputeSummary: W = ({ db, scope }) => {
  const mine = db.disputes.filter((d) => !scope.merchants?.length || scope.merchants.includes(d.merchant));
  const open = mine.filter((d) => d.status === 'open' || d.status === 'evidence');
  const soon = open.filter((d) => d.dueTs - db.now < 3 * DAY).length;
  const won = mine.filter((d) => d.status === 'won').length, lost = mine.filter((d) => d.status === 'lost').length;
  return (
    <KpiRow>
      <Kpi label="Open disputes" value={String(open.length)} tone={open.length ? 'warn' : 'good'} />
      <Kpi label="Due within 3 days" value={String(soon)} tone={soon ? 'bad' : 'neutral'} />
      <Kpi label="Amount at risk" value={inr(open.reduce((a, d) => a + d.amount, 0))} />
      <Kpi label="Win rate" value={won + lost ? pct(won / (won + lost), 0) : '—'} sub={`${won} won · ${lost} lost`} />
    </KpiRow>
  );
};

const refundSummary: W = ({ db, scope }) => {
  const pending = db.refunds.filter((r) => r.status === 'pending' && (!scope.merchants?.length || scope.merchants.includes(r.merchant)));
  const oldest = pending.reduce((a, r) => Math.min(a, r.requestedTs), db.now);
  return (
    <KpiRow>
      <Kpi label="Pending refunds" value={String(pending.length)} tone={pending.length > 10 ? 'warn' : 'neutral'} />
      <Kpi label="Amount pending" value={inr(pending.reduce((a, r) => a + r.amount, 0))} />
      <Kpi label="Flagged for review" value={String(pending.filter((r) => r.flagged).length)} tone={pending.some((r) => r.flagged) ? 'warn' : 'good'} />
      <Kpi label="Oldest request" value={pending.length ? ago(oldest, db.now) : '—'} />
    </KpiRow>
  );
};

const riskSummary: W = ({ db, scope }) => {
  const risky = useScoped(db, scope).filter((t) => t.riskScore >= 80);
  const open = risky.filter((t) => !db.blockedCustomers.includes(t.customerId));
  return (
    <KpiRow>
      <Kpi label="High-risk payments" value={String(open.length)} tone={open.length ? 'warn' : 'good'} />
      <Kpi label="Customers involved" value={String(new Set(open.map((t) => t.customerId)).size)} />
      <Kpi label="Blocked customers" value={String(db.blockedCustomers.length)} />
      <Kpi label="Avg risk score" value={risky.length ? String(Math.round(risky.reduce((a, t) => a + t.riskScore, 0) / risky.length)) : '—'} />
    </KpiRow>
  );
};

const revenueSummary: W = ({ db, scope }) => {
  const cur = summarize(useScoped(db, scope));
  const prev = previousWindow(db, scope);
  const p = prev && summarize(prev);
  const paid = cur.count - cur.failed;
  return (
    <KpiRow>
      <Kpi label="Net revenue" value={inr(cur.revenue)} delta={change(cur.revenue, p?.revenue)} />
      <Kpi label="Payment volume" value={inr(cur.volume)} delta={change(cur.volume, p?.volume)} />
      <Kpi label="Payments" value={cur.count.toLocaleString('en-IN')} delta={change(cur.count, p?.count)} />
      <Kpi label="Avg ticket" value={inr(paid ? cur.revenue / paid : 0)} />
    </KpiRow>
  );
};

/** Merchant health · Profile: what just happened for this merchant. */
const merchantActivity: W = ({ db, scope, variant }) => {
  const m = scope.merchants?.[0];
  if (!m) return <Empty>Choose a merchant to see its latest payments.</Empty>;
  const list = db.transactions.filter((t) => t.merchant === m).slice(0, 40);
  const hour = list.filter((t) => db.now - t.ts < 3_600_000);
  return (
    <div className="stack">
      <div className="activity-head small muted">
        <span><strong className="num">{hour.length}</strong> payments in the last hour</span>
        <span><strong className="num">{hour.filter((t) => t.status === 'failed').length}</strong> failed</span>
      </div>
      <DataTable maxRows={variant === 'compact' ? 4 : 5} columns={['Time', 'Method', 'Amount', 'Status']}
        rows={list.map((t) => [timeOf(t.ts), <BrandName name={t.method} />, inr(t.amount), <StatusPill s={t.status} />])} />
    </div>
  );
};

export const WIDGETS: Record<string, W> = {
  kpi_volume: kpiVolume, kpi_success: kpiSuccess, kpi_failed: kpiFailed, kpi_revenue: kpiRevenue, kpi_latency: kpiLatency,
  kpi_refunds: kpiRefunds, kpi_disputes: kpiDisputes, kpi_risk: kpiRisk,
  volume_trend: volumeTrend, failure_trend: failureTrend, method_mix: methodMix, region_breakdown: regionBreakdown,
  gateway_status: gatewayStatus, top_merchants: topMerchants, error_codes: errorCodes, recent_tx: recentTx, alerts_feed: alertsFeed,
  settlements_table: settlementsTable, refunds_queue: refundsQueue, disputes_table: disputesTable,
  impact_summary: impactSummary, failed_tx: failedTx, root_cause: rootCause, related_events: relatedEvents, resolution,
  settlement_mismatches: settlementMismatches, closeout, revenue_breakdown: revenueBreakdown, report_export: reportExport,
  dispute_deadlines: disputeDeadlines, dispute_workbench: disputeWorkbench, refund_review: refundReview, refund_bulk: refundBulk,
  risk_clusters: riskClusters, fraud_actions: fraudActions, merchant_profile: merchantProfile, routing_control: routingControl, comparison,
  dispute_summary: disputeSummary, refund_summary: refundSummary, risk_summary: riskSummary, revenue_summary: revenueSummary,
  merchant_activity: merchantActivity,
};
