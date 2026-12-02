import { ago, dateOf, groupBy, inr, inrExact, pct, plural, rateText, summarize, timeOf } from '../data/query';
import { ERROR_CODES } from '../data/generate';
import { isOpenDispute, refundBatch, scopedDisputes, scopedRefunds, scopedSettlements } from '../data/scoped';
import type { IntentId } from '../engine/intents';
import { BrandName } from '../components/Icons';
import { DataTable, DonutChart, Empty, Kpi, LineChart, Pill, RadialGauge, RowFills, Sparkline, VerticalBarChart, type TipRow } from './primitives';
import { OTHER, seriesColor, severityColor } from './palette';
import { extraRows, useGrow } from './space';
import {
  DAY, LATENCY_SLO, SUCCESS_TARGET, StatusPill, change, previousWindow, segRows, seriesOf, statusTone, useRootCause, useScoped, useSeries, type W,
} from './shared';

/** Hatched bar against the previous period: fills to cur/prev, with a marker where the previous period ended. */
const vsPrevious = (cur: number, prev: number | undefined, fmt: (n: number) => string, label: string) => {
  if (!prev) return undefined;
  const top = Math.max(cur, prev);
  return { value: cur / top, marker: prev / top, caption: `Previous ${fmt(prev)}`, label: `${label}: ${fmt(cur)} against ${fmt(prev)} in the previous period` };
};

export const kpiVolume: W = ({ db, scope }) => {
  const cur = summarize(useScoped(db, scope));
  const { s } = useSeries(db, scope);
  const prev = previousWindow(db, scope);
  const p = prev && summarize(prev).volume;
  return <Kpi label="Payment volume" value={inr(cur.volume)} sub={`${cur.count.toLocaleString('en-IN')} payments`} delta={change(cur.volume, p)}
    progress={vsPrevious(cur.volume, p, inr, 'Payment volume')} spark={{ values: s.map((b) => b.volume), label: 'Payment volume trend' }} />;
};

export const kpiSuccess: W = ({ db, scope }) => {
  const cur = summarize(useScoped(db, scope));
  const { s } = useSeries(db, scope);
  const prev = previousWindow(db, scope);
  // No settled payments → no rate. Never a confident 100 % over an empty population.
  if (cur.successRate === null) return <Kpi label="Success rate" value="—" sub="No settled payments in this scope" />;
  return <Kpi label="Success rate" value={pct(cur.successRate)} tone={cur.successRate < SUCCESS_TARGET ? 'bad' : 'good'}
    delta={change(cur.successRate, prev && summarize(prev).successRate)} sub={`${cur.failed.toLocaleString('en-IN')} failed of ${cur.settled.toLocaleString('en-IN')}`}
    progress={{ value: cur.successRate, marker: SUCCESS_TARGET, caption: `Target ${pct(SUCCESS_TARGET, 0)}`, label: `Success rate ${pct(cur.successRate)} against a ${pct(SUCCESS_TARGET, 0)} target` }}
    spark={{ values: s.map((b) => 1 - b.failRate), label: 'Success rate trend' }} />;
};

export const kpiFailed: W = ({ db, scope }) => {
  const cur = summarize(useScoped(db, scope));
  const { s } = useSeries(db, scope);
  const prev = previousWindow(db, scope);
  return <Kpi label="Failed payments" value={cur.failed.toLocaleString('en-IN')} tone={cur.failed / Math.max(1, cur.settled) > 0.05 ? 'bad' : 'neutral'}
    delta={change(cur.failed, prev && summarize(prev).failed)} invert sub={cur.settled ? `${pct(cur.failed / cur.settled)} of settled` : 'No settled payments'}
    spark={{ values: s.map((b) => b.failed), label: 'Failed payments trend' }} />;
};

export const kpiRevenue: W = ({ db, scope }) => {
  const cur = summarize(useScoped(db, scope));
  const { s } = useSeries(db, scope);
  const prev = previousWindow(db, scope);
  const p = prev && summarize(prev).revenue;
  return <Kpi label="Net revenue" value={inr(cur.revenue)} delta={change(cur.revenue, p)} sub={`${(cur.count - cur.failed).toLocaleString('en-IN')} paid`}
    progress={vsPrevious(cur.revenue, p, inr, 'Net revenue')} spark={{ values: s.map((b) => b.revenue), label: 'Net revenue trend' }} />;
};

export const kpiLatency: W = ({ db, scope }) => {
  const cur = summarize(useScoped(db, scope));
  const { s } = useSeries(db, scope);
  const prev = previousWindow(db, scope);
  if (!cur.count) return <Kpi label="Avg auth latency" value="—" sub="No payments in this scope" />;
  const used = cur.avgLatency / LATENCY_SLO;
  return <Kpi label="Avg auth latency" value={`${Math.round(cur.avgLatency)} ms`} tone={cur.avgLatency > 900 ? 'warn' : 'neutral'} delta={change(cur.avgLatency, prev && summarize(prev).avgLatency)} invert
    progress={{ value: used, warn: used > 0.8, caption: `${pct(used, 0)} of ${LATENCY_SLO / 1000} s SLO`, label: `Average latency uses ${pct(used, 0)} of the ${LATENCY_SLO} ms budget` }}
    spark={{ values: s.map((b) => b.avgLatency), label: 'Latency trend' }} />;
};

export const kpiRefunds: W = ({ db, scope }) => {
  const pending = scopedRefunds(db, scope).filter((r) => r.status === 'pending');
  const ready = refundBatch(db, scope).ids.length;
  return <Kpi label="Pending refunds" value={String(pending.length)} sub={`${inr(pending.reduce((s, r) => s + r.amount, 0))} · ${ready} ready`} tone={pending.length > 10 ? 'warn' : 'neutral'} />;
};

export const kpiDisputes: W = ({ db, scope }) => {
  const open = scopedDisputes(db, scope).filter(isOpenDispute);
  const soon = open.filter((d) => d.dueTs - db.now < 3 * DAY).length;
  return <Kpi label="Open disputes" value={String(open.length)} sub={`${soon} due within 3 days`} tone={soon ? 'warn' : 'neutral'} />;
};

export const kpiRisk: W = ({ db, scope }) => {
  const risky = useScoped(db, scope).filter((t) => t.riskScore >= 80 && !db.blockedCustomers.includes(t.customerId));
  return <Kpi label="High-risk payments" value={String(risky.length)} sub={plural(new Set(risky.map((t) => t.customerId)).size, 'customer')} tone={risky.length ? 'warn' : 'good'} />;
};

export const volumeTrend: W = ({ db, scope, variant }) => {
  const { s, labels, tips } = useSeries(db, scope);
  return <LineChart title="Volume" values={s.map((b) => b.volume)} labels={labels} tips={tips} format={inr} color="var(--accent-fill)" text={variant === 'text'} height={variant === 'compact' ? 90 : 150} />;
};

export const failureTrend: W = ({ db, scope, variant }) => {
  const { s, labels, tips } = useSeries(db, scope);
  const { onset } = useRootCause(db, scope);
  const idx = onset ? s.findIndex((b, i) => onset >= b.t && (i === s.length - 1 || onset < s[i + 1].t)) : -1;
  return <LineChart title="Failure rate" values={s.map((b) => b.failRate)} labels={labels} tips={tips} format={(v) => pct(v)} color="var(--bad)" text={variant === 'text'}
    height={variant === 'compact' ? 90 : 150} marker={idx >= 0 ? { index: idx, label: `spike began ${timeOf(onset!)}` } : undefined} />;
};

export const methodMix: W = ({ db, scope, variant }) => {
  const tx = useScoped(db, scope);
  const groups = groupBy(tx, (t) => t.method).sort((a, b) => b.count - a.count);
  return <DonutChart title="Payment method mix" text={variant === 'text'} size={variant === 'compact' ? 150 : 196}
    centerValue={tx.length.toLocaleString('en-IN')} centerLabel="payments" labelHeader="Method" valueHeader="Payments" extra={['Volume', 'Success rate']}
    slices={groups.map((g) => ({ key: g.key, label: g.key, value: g.count, color: seriesColor(g.key), rows: segRows(g, g.count / Math.max(1, tx.length)) }))} />;
};

export const regionBreakdown: W = ({ db, scope, variant }) => {
  const tx = useScoped(db, scope);
  const total = summarize(tx).volume || 1;
  const groups = groupBy(tx, (t) => t.region).sort((a, b) => b.volume - a.volume);
  return <VerticalBarChart title="Volume by region" text={variant === 'text'} valueHeader="Volume" height={variant === 'compact' ? 160 : 220}
    items={groups.map((g) => ({ key: g.key, label: g.key, value: g.volume, display: inr(g.volume), color: seriesColor(g.key), rows: segRows(g, g.volume / total) }))} />;
};

/** Success rate per bucket over a 3-bucket window, so a quiet hour with one failure doesn't read as an outage. */
const smoothRate = (buckets: { count: number; failed: number }[]) => buckets.map((_, i) => {
  const w = buckets.slice(Math.max(0, i - 2), i + 1);
  const n = w.reduce((a, b) => a + b.count, 0), f = w.reduce((a, b) => a + b.failed, 0);
  return n ? 1 - f / n : 1;
});

/**
 * One tile per gateway, identical structure so the same numbers line up: name and status, success gauge,
 * latency / card share / payments, and the gateway's own success-rate trend — which also takes any spare height
 * when the card sits beside a taller one, instead of leaving the tiles half empty.
 */
export const gatewayStatus: W = ({ db, scope, variant }) => {
  const tx = useScoped(db, { ...scope, gateways: undefined });
  const rows = db.gateways.map((g) => ({ g, s: summarize(tx.filter((t) => t.gateway === g.name)), trend: seriesOf(db, { ...scope, gateways: [g.name] }).s }));
  if (variant === 'text') return <DataTable columns={['Gateway', 'Status', 'Success', 'Latency', 'Card share']} rows={rows.map(({ g, s }) => [g.name, g.status, rateText(s.successRate), s.count ? `${Math.round(s.avgLatency)} ms` : '—', pct(g.routingShare, 0)])} />;
  // Side rail and phones: one line per gateway, same numbers, no stacked tiles.
  if (variant === 'compact') {
    return (
      <ul className="gw-compact">
        {rows.map(({ g, s }) => (
          <li key={g.name} className="gw-row">
            <BrandName name={g.name} size={18} />
            <StatusPill s={g.status} />
            <strong className="num gw-rate">{rateText(s.successRate)}</strong>
            <span className="muted small num gw-meta">{s.count ? `${Math.round(s.avgLatency)} ms` : '—'} · {pct(g.routingShare, 0)} card</span>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <div className="gateway-grid">
      {rows.map(({ g, s, trend }) => (
        <div key={g.name} className={`gateway lift tone-${statusTone[g.status]}`}>
          <div className="gateway-head"><BrandName name={g.name} size={20} /><StatusPill s={g.status} /></div>
          <div className="gateway-body">
            <RadialGauge value={s.successRate ?? 0} size={66} thickness={10} display={rateText(s.successRate)} label={s.successRate === null ? 'no traffic' : 'success'} />
            <dl className="gateway-metrics">
              <div><dt>Latency</dt><dd className="num">{s.count ? `${Math.round(s.avgLatency)} ms` : '—'}</dd></div>
              <div><dt>Card share</dt><dd className="num">{pct(g.routingShare, 0)}</dd></div>
              <div><dt>Payments</dt><dd className="num">{s.count.toLocaleString('en-IN')}</dd></div>
            </dl>
          </div>
          <div className="gateway-trend">
            <span className="muted small">Success rate</span>
            <Sparkline always values={smoothRate(trend)} domain={[Math.min(0.8, ...smoothRate(trend)), 1]}
              label={`${g.name} success rate over the period`} color={statusTone[g.status] === 'good' ? 'var(--t3)' : 'var(--bad)'} />
          </div>
        </div>
      ))}
    </div>
  );
};

export const topMerchants: W = ({ db, scope, variant, goIntent }) => {
  const grow = useGrow();
  const all = groupBy(useScoped(db, { ...scope, merchants: undefined }), (t) => t.merchant).sort((a, b) => b.revenue - a.revenue);
  // Six by default; a step with room shows more of the ranking instead of empty space.
  const groups = all.slice(0, 6 + extraRows(grow, 40));
  if (variant === 'text') return <DataTable columns={['Merchant', 'Revenue', 'Success']} rows={groups.map((g) => [g.key, inr(g.revenue), rateText(g.successRate)])} />;
  return <RowFills grow={all.length > groups.length - extraRows(grow, 40)} header={['Merchant', variant === 'compact' ? 'Revenue' : 'Success · Net revenue']} items={groups.map((g) => ({
    key: g.key, label: <BrandName name={g.key} size={20} />, value: g.revenue, display: inr(g.revenue), color: 'var(--accent-fill)',
    secondary: variant === 'compact' ? undefined : rateText(g.successRate), title: `Open merchant health for ${g.key}`,
    onClick: () => goIntent('merchant_health', `How is ${g.key} doing?`),
  }))} />;
};

/** Short axis labels; the tooltip carries the code and its full description. */
export const CODE_LABEL: Record<string, string> = {
  ISSUER_TIMEOUT: 'Issuer timeout', INSUFFICIENT_FUNDS: 'Low funds', INVALID_CVV: 'Invalid CVV', BANK_DECLINED: 'Bank declined',
  UPI_PIN_INCORRECT: 'Wrong UPI PIN', NETWORK_ERROR: 'Network', RISK_BLOCKED: 'Risk blocked', TLS_HANDSHAKE_FAILED: 'TLS handshake',
};

export const errorCodes: W = ({ db, scope, variant }) => {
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

export const recentTx: W = ({ db, scope, variant, openRecord }) => {
  // Latest 50 in scope; the table shows 5–8 and expands on demand. Rows open the payment.
  const tx = useScoped(db, scope).filter((t) => !scope.statuses?.length || scope.statuses.includes(t.status)).slice(0, 50);
  const cols = variant === 'compact' ? ['Time', 'Amount', 'Status'] : ['Time', 'ID', 'Merchant', 'Method', 'Amount', 'Status'];
  return <DataTable maxRows={variant === 'compact' ? 5 : 8} columns={cols} onRow={(i) => openRecord({ kind: 'tx', id: tx[i].id })} rowLabel={(i) => `Open payment ${tx[i].id}`}
    rows={tx.map((t) => variant === 'compact'
      ? [timeOf(t.ts), inr(t.amount), <StatusPill s={t.status} />]
      : [timeOf(t.ts), <code>{t.id}</code>, <BrandName name={t.merchant} />, <BrandName name={t.method} />, inr(t.amount), <StatusPill s={t.status} />])} />;
};

const EVENT_FOCUS: Partial<Record<IntentId, RegExp>> = {
  reconcile_settlements: /settle|nimbus|ledger|reconcil|signed off/i,
  review_fraud: /risk|velocity|fraud|block|allow|CUS-/i,
};
export const alertsFeed: W = ({ db, intent, scope, variant }) => {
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

export const settlementsTable: W = ({ db, scope, variant, openRecord }) => {
  const rows = scopedSettlements(db, scope).slice().sort((a, b) => b.date - a.date);
  return <DataTable maxRows={variant === 'compact' ? 6 : 8} columns={variant === 'compact' ? ['Batch', 'Diff', 'Status'] : ['Batch', 'Date', 'Gateway', 'Expected', 'Settled', 'Diff', 'Status']}
    onRow={(i) => openRecord({ kind: 'settlement', id: rows[i].id })} rowLabel={(i) => `Open settlement batch ${rows[i].id}`}
    rows={rows.map((s) => variant === 'compact'
      ? [s.id, inr(s.expected - s.settled), <StatusPill s={s.status} />]
      : [s.id, dateOf(s.date), <BrandName name={s.gateway} />, inr(s.expected), inr(s.settled), s.expected - s.settled ? <span className="tone-bad">{inr(s.expected - s.settled)}</span> : '—', <StatusPill s={s.status} />])} />;
};

export const refundsQueue: W = ({ db, scope, variant, openRecord }) => {
  const rows = scopedRefunds(db, scope).sort((a, b) => Number(b.status === 'pending') - Number(a.status === 'pending') || a.requestedTs - b.requestedTs);
  return <DataTable maxRows={variant === 'compact' ? 5 : 8} columns={variant === 'compact' ? ['Refund', 'Amount', 'Status'] : ['Refund', 'Merchant', 'Amount', 'Reason', 'Requested', 'Status']}
    onRow={(i) => openRecord({ kind: 'refund', id: rows[i].id })} rowLabel={(i) => `Open refund ${rows[i].id}`}
    rows={rows.map((r) => variant === 'compact' ? [r.id, inr(r.amount), <StatusPill s={r.status} />]
      : [<>{r.id}{r.flagged && r.status === 'pending' && <> <Pill tone="warn">flagged</Pill></>}</>, <BrandName name={r.merchant} />, inr(r.amount), r.reason, ago(r.requestedTs, db.now), <StatusPill s={r.status} />])} />;
};

/** In the dispute workflow this is the queue (open / evidence only); elsewhere the history shows too, open first. */
export const disputesTable: W = ({ db, scope, variant, openRecord, intent }) => {
  const all = scopedDisputes(db, scope);
  const rows = (intent === 'manage_disputes' ? all.filter(isOpenDispute) : all)
    .sort((a, b) => Number(isOpenDispute(b)) - Number(isOpenDispute(a)) || a.dueTs - b.dueTs);
  return <DataTable maxRows={variant === 'compact' ? 5 : 8} columns={variant === 'compact' ? ['Dispute', 'Due', 'Status'] : ['Dispute', 'Merchant', 'Amount', 'Reason', 'Due', 'Status']}
    onRow={(i) => openRecord({ kind: 'dispute', id: rows[i].id })} rowLabel={(i) => `Open dispute ${rows[i].id}`}
    rows={rows.map((d) => variant === 'compact' ? [d.id, dateOf(d.dueTs), <StatusPill s={d.status} />]
      : [d.id, <BrandName name={d.merchant} />, inr(d.amount), d.reason, dateOf(d.dueTs), <StatusPill s={d.status} />])} />;
};
