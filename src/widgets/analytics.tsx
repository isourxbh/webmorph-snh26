import { useState } from 'react';
import { ago, applyScope, groupBy, inr, pct, rateText, summarize, timeOf } from '../data/query';
import { api } from '../data/store';
import { METHODS } from '../data/generate';
import { compareSegments, isOpenDispute, scopedDisputes, scopedRefunds, type CompareDim } from '../data/scoped';
import { BrandMark, BrandName, Icon } from '../components/Icons';
import { DataTable, DonutChart, Empty, HatchBar, Kpi, KpiRow, LineChart, type DonutSlice } from './primitives';
import { OTHER, seriesColor } from './palette';
import {
  DAY, SUCCESS_TARGET, StatusPill, actionScope, change, downloadCsv, latestReceipt, previousWindow, segRows, useScoped, useSeries, type W,
} from './shared';

// ---------- Revenue ----------

export const revenueBreakdown: W = ({ db, scope, variant }) => {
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

export const reportExport: W = ({ db, scope }) => {
  const at = actionScope(scope, { time: true, empty: 'All payments' });
  const tx = useScoped(db, scope);
  const s = summarize(tx);
  const merchants = groupBy(tx, (t) => t.merchant).sort((a, b) => b.revenue - a.revenue);
  const summary = `Revenue report (${at.scope}): ${inr(s.revenue)} net revenue from ${s.count.toLocaleString('en-IN')} payments, ${rateText(s.successRate)} success rate. Top merchant: ${merchants[0]?.key ?? '—'}.`;
  const last = latestReceipt(db, 'report', at.scopeKey);
  return (
    <div className="stack">
      <p className="summary-text">{summary}</p>
      <div className="row gap wrap">
        <button className="btn sm" onClick={() => { navigator.clipboard?.writeText(summary); api.recordReport(at, 'Copied the revenue summary'); }}><Icon name="copy" size={14} /> Copy summary</button>
        <button className="btn ghost sm" onClick={() => {
          downloadCsv('revenue-by-merchant.csv', [['merchant', 'revenue', 'payments', 'success_rate'], ...merchants.map((g) => [g.key, g.revenue, g.count, g.successRate === null ? '' : g.successRate.toFixed(4)])]);
          api.recordReport(at, `Downloaded revenue by merchant (${merchants.length} rows)`);
        }}><Icon name="download" size={14} /> Download CSV · {merchants.length} merchants</button>
        {last && <span className="muted small"><Icon name="check" size={12} /> {last.detail} · {timeOf(last.ts)}</span>}
      </div>
    </div>
  );
};

// ---------- Compare ----------

/**
 * Leads with the answer ("UPI leads Card by 0.6 percentage points"), then each segment's rate and sample
 * size, then the detail table. Only the compared dimension's filter is lifted; empty groups never win.
 */
export const comparison: W = ({ db, scope, entities, variant }) => {
  const cmp = entities.compare ?? { dim: 'method' as CompareDim, values: METHODS as string[] };
  const r = compareSegments(db, scope, cmp);
  const withData = r.rows.filter((x) => x.s.count);
  const best = (f: (s: (typeof r.rows)[0]['s']) => number, hi = true) => (withData.length ? withData.reduce((a, b) => ((f(b.s) > f(a.s)) === hi ? b : a)).v : undefined);
  const bestVol = best((s) => s.volume), bestLat = best((s) => s.avgLatency, false);
  const mark = (v: string, w?: string) => (v === w ? <Icon name="star" size={12} className="inline-icon tone-accent" label="best" /> : null);
  const settledText = (n: number) => `${n.toLocaleString('en-IN')} settled`;
  const headline = r.leader && r.runner
    ? <>{r.leader.v} leads {r.runner.v} by <span className="num">{r.gap!.pts.toFixed(1)}</span> percentage points</>
    : r.leader ? <>Only {r.leader.v} has settled payments here</> : <>No settled payments to compare</>;
  return (
    <div className="stack">
      <div className="compare-answer">
        <div className="eyebrow muted">Success rate{r.kept ? ` · ${r.kept}` : ''}</div>
        <div className="compare-headline">{headline}</div>
        {r.leader && r.runner && (
          <div className="compare-sub muted num">{rateText(r.leader.s.successRate)} vs {rateText(r.runner.s.successRate)} · {r.leader.s.settled.toLocaleString('en-IN')} vs {settledText(r.runner.s.settled)} payments</div>
        )}
        {r.gap && (
          <div className={`compare-verdict ${r.gap.significant ? 'real' : 'noise'}`}>
            <Icon name={r.gap.significant ? 'check' : 'info'} size={13} />
            {r.gap.significant ? <>A real gap: larger than the ±{r.gap.ci.toFixed(1)} pt margin at 95% confidence.</> : <>Within normal variation (±{r.gap.ci.toFixed(1)} pts at 95%) — not a meaningful difference yet.</>}
          </div>
        )}
      </div>
      {variant !== 'text' && (
        <div className="compare-tiles" style={{ '--n': Math.min(4, r.rows.length) } as React.CSSProperties}>
          {r.rows.map(({ v, s }) => (
            <div key={v} className={`compare-tile ${v === r.leader?.v ? 'lead' : ''} ${s.successRate === null ? 'empty' : ''}`}>
              <div className="row between"><BrandName name={v} size={18} />{v === r.leader?.v && r.runner && <span className="lead-tag">leads</span>}</div>
              <div className="compare-rate num">{rateText(s.successRate)}</div>
              <div className="muted small num">{s.successRate === null ? 'No settled payments' : `${s.settled.toLocaleString('en-IN')} settled of ${s.count.toLocaleString('en-IN')}`}</div>
              {s.successRate !== null && <HatchBar value={s.successRate} marker={SUCCESS_TARGET} caption="" label={`${v} success rate ${pct(s.successRate)} against the ${pct(SUCCESS_TARGET, 0)} target`} />}
            </div>
          ))}
        </div>
      )}
      <DataTable columns={['', 'Payments', 'Volume', 'Success rate', 'Avg latency', 'Avg ticket']}
        rows={r.rows.map(({ v, s }) => [<strong><BrandName name={v} /></strong>, s.count.toLocaleString('en-IN'), <>{inr(s.volume)}{mark(v, bestVol)}</>,
          <>{rateText(s.successRate)}{mark(v, r.leader?.v)}</>, s.count ? <>{Math.round(s.avgLatency)} ms{mark(v, bestLat)}</> : '—', s.count ? inr(s.volume / s.count) : '—'])} />
    </div>
  );
};

// ---------- step summaries (four metrics in a strip) ----------

export const disputeSummary: W = ({ db, scope }) => {
  const mine = scopedDisputes(db, scope);
  const open = mine.filter(isOpenDispute);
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

export const refundSummary: W = ({ db, scope }) => {
  const pending = scopedRefunds(db, scope).filter((r) => r.status === 'pending');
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

export const riskSummary: W = ({ db, scope }) => {
  const risky = useScoped(db, scope).filter((t) => t.riskScore >= 80);
  const open = risky.filter((t) => !db.blockedCustomers.includes(t.customerId) && !db.allowedCustomers.includes(t.customerId));
  return (
    <KpiRow>
      <Kpi label="High-risk payments" value={String(open.length)} sub="not yet decided" tone={open.length ? 'warn' : 'good'} />
      <Kpi label="Customers involved" value={String(new Set(open.map((t) => t.customerId)).size)} />
      <Kpi label="Blocked customers" value={String(db.blockedCustomers.length)} sub={`${db.allowedCustomers.length} allowed`} />
      <Kpi label="Avg risk score" value={risky.length ? String(Math.round(risky.reduce((a, t) => a + t.riskScore, 0) / risky.length)) : '—'} />
    </KpiRow>
  );
};

export const revenueSummary: W = ({ db, scope }) => {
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

// ---------- Merchant ----------

/**
 * Natural height: header, four metric cells, revenue share, and the merchant's own revenue trend. When the
 * card sits beside a taller one, only the trend chart takes the extra height — never the metric cells.
 */
export const merchantProfile: W = ({ db, scope, refine, variant }) => {
  const m = scope.merchants?.[0];
  const tx = useScoped(db, scope);
  const { s: buckets, labels, tips } = useSeries(db, scope);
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
  const s = summarize(tx);
  const disputes = db.disputes.filter((d) => d.merchant === m && isOpenDispute(d)).length;
  const refunds = db.refunds.filter((r) => r.merchant === m && r.status === 'pending').length;
  const health = s.successRate === null ? 'idle' : s.successRate > 0.96 && disputes < 3 ? 'healthy' : s.successRate > 0.92 ? 'degraded' : 'down';
  const others = applyScope(db.transactions, { ...scope, merchants: undefined }, { ignoreStatus: true });
  const platform = summarize(others).revenue || 1;
  const rank = groupBy(others, (t) => t.merchant).sort((a, b) => b.revenue - a.revenue).findIndex((g) => g.key === m) + 1;
  return (
    <div className="stack">
      <div className="row gap"><BrandMark name={m} size={30} /><h3 className="merchant-name">{m}</h3><StatusPill s={health} /></div>
      <KpiRow>
        <Kpi label="Revenue" value={inr(s.revenue)} />
        <Kpi label="Success rate" value={rateText(s.successRate)} tone={s.successRate !== null && s.successRate < SUCCESS_TARGET ? 'bad' : 'neutral'} />
        <Kpi label="Open disputes" value={String(disputes)} tone={disputes ? 'warn' : 'neutral'} />
        <Kpi label="Pending refunds" value={String(refunds)} />
      </KpiRow>
      <div>
        <HatchBar value={s.revenue / platform} label={`${m} earns ${pct(s.revenue / platform)} of platform revenue`} caption="" />
        <div className="kpi-sub"><span className="num">{pct(s.revenue / platform)} of platform revenue</span><span className="num">rank #{rank} of {db.merchants.length}</span></div>
      </div>
      {variant !== 'compact' && <LineChart title={`${m} net revenue`} values={buckets.map((b) => b.revenue)} labels={labels} tips={tips} format={inr} height={76} text={variant === 'text'} />}
    </div>
  );
};

/** Merchant health · Profile: what just happened for this merchant. Rows open the payment. */
export const merchantActivity: W = ({ db, scope, variant, openRecord }) => {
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
      <DataTable maxRows={variant === 'compact' ? 4 : 7} columns={['Time', 'Method', 'Amount', 'Status']} onRow={(i) => openRecord({ kind: 'tx', id: list[i].id })} rowLabel={(i) => `Open payment ${list[i].id}`}
        rows={list.map((t) => [timeOf(t.ts), <BrandName name={t.method} />, inr(t.amount), <StatusPill s={t.status} />])} />
    </div>
  );
};
