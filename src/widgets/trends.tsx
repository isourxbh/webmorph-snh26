import { useMemo } from 'react';
import { applyScope, dateOf, inr, plural, rateText, series, summarize, timeOf, type Scope } from '../data/query';
import { isOpenDispute, segmentPair, refundScopeLabel, scopedDisputes, scopedRefunds, scopedSettlements, suspiciousCustomers, type CompareDim } from '../data/scoped';
import { incidentStatus, inSegment } from '../data/incident';
import { METHODS } from '../data/generate';
import { inPeriod } from '../data/periods';
import type { Database, Transaction } from '../data/types';
import { BrandName } from '../components/Icons';
import { DataTable, Empty, LineChart, TrendRows, VerticalBarChart, type ColumnItem } from './primitives';
import { MEASURES, type MeasureKey } from '../data/measures';
import { BEST } from './operations';
import { DAY, LATENCY_SLO, seriesOf, smoothRate, useRootCause, type W } from './shared';

/**
 * Trends that give a short step its own picture of the question it asks (never the next step's widgets).
 * Each one is drawn on the same time buckets as every other chart, and grows into the step's spare height.
 */

/** The scope's time buckets, filled with only the payments that pass `keep`. */
function bucketsWhere(db: Database, scope: Scope, keep: (t: Transaction) => boolean) {
  const base = seriesOf(db, scope);
  const n = base.s.length;
  const size = n > 1 ? base.s[1].t - base.s[0].t : DAY;
  const from = base.s[0].t;
  const s = series(applyScope(db.transactions, scope, { ignoreStatus: true }).filter(keep), from, from + n * size, n);
  return { s, labels: base.labels, tips: base.tips, hourly: base.hourly };
}

/** Empty buckets carry the last reading forward, so a quiet hour is not drawn as a drop to zero. */
const carry = (v: number[], has: boolean[]) => { let last = v.find((_, i) => has[i]) ?? 0; return v.map((x, i) => (has[i] ? (last = x) : last)); };

const argMin = (v: number[]) => v.reduce((m, x, i) => (x < v[m] ? i : m), 0);
const argMax = (v: number[]) => v.reduce((m, x, i) => (x > v[m] ? i : m), 0);
const signed = (r: number) => `${r >= 0 ? '+' : '−'}${Math.abs(r * 100).toFixed(0)}%`;
/** Only the window: segment filters are applied by each row itself. */
const timeOnly = (s: Scope): Scope => ({ from: s.from, to: s.to, timeLabel: s.timeLabel, live: s.live, rolling: s.rolling });

const FIELD: Record<CompareDim, keyof Transaction> = { method: 'method', merchant: 'merchant', gateway: 'gateway', region: 'region', bank: 'bank' };
const KEY: Record<CompareDim, keyof Scope> = { method: 'methods', merchant: 'merchants', gateway: 'gateways', region: 'regions', bank: 'banks' };

type Bucket = ReturnType<typeof series>[number];
/** Each measure per time bucket. Rates and averages carry over empty buckets; sums are zero there. */
const PER_BUCKET: Record<MeasureKey, (s: Bucket[]) => number[]> = {
  success: (s) => carry(smoothRate(s), s.map((x) => x.settled > 0)),
  latency: (s) => carry(s.map((x) => x.avgLatency), s.map((x) => x.count > 0)),
  volume: (s) => s.map((x) => x.volume), revenue: (s) => s.map((x) => x.revenue), payments: (s) => s.map((x) => x.count), failures: (s) => s.map((x) => x.failed),
};

/** Comparison: is the gap steady, or one bad hour? The measure asked about (success rate unless another was) per segment over time, one scale. */
export const compareTrend: W = ({ db, scope, entities }) => {
  const field = entities.compare ?? { dim: 'method' as CompareDim, values: METHODS as string[] };
  const base = useMemo<Scope>(() => ({ ...scope, [KEY[field.dim]]: undefined }), [scope, field.dim]);
  // "The best and the worst": just those two, so the gap between them reads over time.
  const ends = useMemo(() => (field.rank?.ends ? segmentPair(db, scope, field) : undefined), [db, scope, field]);
  const cmp = ends ? { ...field, values: ends } : field;
  if (entities.compareIssue) return <Empty>Shows once two segments are picked.</Empty>;
  const by: MeasureKey = cmp.rank?.by ?? 'success';
  const m = MEASURES[by];
  const rows = cmp.values.map((v) => {
    const b = bucketsWhere(db, base, (t) => t[FIELD[cmp.dim]] === v);
    return { v, b, rate: PER_BUCKET[by](b.s) };
  }).filter((r) => r.b.s.some((x) => x.count));
  if (!rows.length) return <Empty>No payments to compare in this window.</Empty>;
  const { labels, hourly, tips } = rows[0].b;
  const rate = by === 'success';
  const lo = rate ? Math.min(0.8, ...rows.flatMap((r) => r.rate)) - 0.02 : 0;
  const hi = rate ? 1 : Math.max(...rows.flatMap((r) => r.rate)) * 1.1 || 1;
  // Buckets where every segment has a reading (a rate needs settled payments, an average any payment; a sum is
  // read even at zero): who was ahead in each, by the measure's own good direction.
  const both = labels.map((_, i) => rows.every((r) => (rate || by === 'failures' ? r.b.s[i].settled > 0 : by === 'latency' ? r.b.s[i].count > 0 : true)));
  const better = (a: number, b: number) => (m.good === 'high' ? a > b : a < b);
  const ahead = (k: number) => both.filter((ok, i) => ok && rows.every((r, j) => j === k || better(rows[k].rate[i], r.rate[i]))).length;
  const n = both.filter(Boolean).length, unit = hourly ? 'hours' : 'days';
  // A whole field (ten merchants) would be ten lines: yours and the four busiest, still ranked against all of them.
  const vol = (r: (typeof rows)[0]) => r.b.s.reduce((a, x) => a + x.count, 0);
  const shown = rows.length <= 5 ? rows : [...rows.filter((r) => r.v === cmp.focus), ...rows.filter((r) => r.v !== cmp.focus).sort((a, b) => vol(b) - vol(a))].slice(0, 5);
  return (
    <TrendRows domain={[lo, hi]} ticks={tips} format={m.format} axis={[labels[0], rate ? `${Math.round(lo * 100)}–100 %` : `0–${m.format(hi)}`, labels[labels.length - 1]]} rows={shown.map((r) => {
      const k = rows.indexOf(r);
      // A rate is read at its low; anything else at its peak (the busiest hour, the slowest one).
      const at = rate ? argMin(r.rate) : argMax(r.rate);
      const word = rate ? 'low' : 'peak';
      return {
        key: r.v, name: <strong><BrandName name={r.v} size={18} /></strong>, values: r.rate,
        label: `${r.v}: ${m.label} ${inPeriod(scope.timeLabel) || 'over the period'}, ${rate ? 'lowest' : 'highest'} ${m.format(r.rate[at])} at ${labels[at]}`,
        value: `${word} ${m.format(r.rate[at])}`, sub: `ahead in ${ahead(k)} of ${n} ${unit}`,
      };
    })} />
  );
};

/** Gateway status: authorisation time per gateway over the window, one scale. */
export const latencyTrend: W = ({ db, scope }) => {
  const base = useMemo<Scope>(() => ({ ...scope, gateways: undefined }), [scope]);
  const rows = db.gateways.map((g) => {
    const b = bucketsWhere(db, base, (t) => t.gateway === g.name);
    return { g, b, ms: carry(b.s.map((x) => x.avgLatency), b.s.map((x) => x.count > 0)) };
  });
  const { labels, tips, hourly } = rows[0].b;
  const hi = Math.max(LATENCY_SLO, ...rows.flatMap((r) => r.ms)) * 1.05;
  return (
    <TrendRows domain={[0, hi]} ticks={tips} format={(v) => `${Math.round(v).toLocaleString('en-IN')} ms`} axis={[labels[0], `0–${(hi / 1000).toFixed(1)} s`, labels[labels.length - 1]]} rows={rows.map(({ g, ms }) => {
      const peak = argMax(ms), over = ms.filter((x) => x > LATENCY_SLO).length;
      return {
        key: g.name, name: <strong><BrandName name={g.name} size={18} /></strong>, values: ms, bad: over > 0,
        label: `${g.name}: average authorisation time, peak ${Math.round(ms[peak])} ms at ${labels[peak]}`,
        value: `peak ${Math.round(ms[peak]).toLocaleString('en-IN')} ms`, sub: over ? `over the ${LATENCY_SLO / 1000} s SLO in ${plural(over, hourly ? 'hour' : 'day')}` : `at ${labels[peak]} · within SLO`,
      };
    })} />
  );
};

const DID: Record<string, string> = { reroute: 'rerouted', rollback: 'rolled back', escalate: 'escalated', retry: 'retried', notify: 'notified', restore: 'restored' };

/** Resolution: the affected segment against everything else, so you can see the fix take hold. */
export const recoveryTrend: W = ({ db, scope }) => {
  const st = incidentStatus(db);
  const { top } = useRootCause(db, scope);
  const dims = st?.inc.dims ?? top?.dims;
  const name = st?.inc.label ?? top?.label;
  const win = useMemo(() => timeOnly(scope), [scope]);
  if (!dims || !name) return <Empty>No abnormal segment in this window.</Empty>;
  const inSeg = inSegment({ dims });
  const seg = bucketsWhere(db, win, inSeg), rest = bucketsWhere(db, win, (t) => !inSeg(t));
  const segRate = carry(smoothRate(seg.s), seg.s.map((x) => x.settled > 0)), restRate = carry(smoothRate(rest.s), rest.s.map((x) => x.settled > 0));
  const lo = Math.max(0, Math.min(0.8, ...segRate, ...restRate) - 0.02);
  const { labels } = seg;
  const acts = st?.inc.actions ?? [];
  const now = (v: number[]) => rateText(v[v.length - 1]);
  return (
    <div className="stack">
      <TrendRows domain={[lo, 1]} ticks={seg.tips} format={(v) => rateText(v)} axis={[labels[0], `${Math.round(lo * 100)}–100 %`, labels[labels.length - 1]]} rows={[
        { key: 'seg', name: <strong>{name}</strong>, values: segRate, bad: segRate[segRate.length - 1] < 0.9, value: now(segRate), sub: 'success now', label: `${name}: success rate over time, now ${now(segRate)}` },
        { key: 'rest', name: <span>Everything else</span>, values: restRate, value: now(restRate), sub: 'success now', label: `Everything else: success rate over time, now ${now(restRate)}` },
      ]} />
      <p className="small muted">{acts.length
        ? <>You {acts.map((a) => `${DID[a.kind]} at ${timeOf(a.ts)}`).join(', ')}.{st?.resolved ? ' Recovery verified.' : ' The top line should climb back to meet the other.'}</>
        : 'No fix applied yet. Confirm the cause and work through the playbook; the top line shows whether it worked.'}</p>
    </div>
  );
};

/** Settlement batches: each gateway's settled amount per day, so an odd day stands out. */
export const settlementTrend: W = ({ db, scope }) => {
  const settled = db.settlements.filter((s) => s.status !== 'pending');
  const days = [...new Set(settled.map((s) => s.date))].sort((a, b) => a - b);
  if (days.length < 2) return <Empty>Not enough settlement history yet.</Empty>;
  const period = new Set(scopedSettlements(db, scope).map((s) => s.id));
  const gateways = [...new Set(settled.map((s) => s.gateway))];
  const rows = gateways.map((g) => {
    const mine = days.map((d) => settled.find((s) => s.gateway === g && s.date === d));
    const vals = mine.map((s) => s?.settled ?? 0);
    const avg = vals.reduce((a, b) => a + b, 0) / Math.max(1, vals.filter(Boolean).length);
    const inP = mine.filter((s): s is NonNullable<typeof s> => !!s && period.has(s.id));
    const pAvg = inP.length ? inP.reduce((a, s) => a + s.settled, 0) / inP.length : undefined;
    return { g, vals, avg, pAvg, short: inP.some((s) => s.status === 'mismatch') };
  });
  const hi = Math.max(...rows.flatMap((r) => r.vals)) * 1.05;
  return (
    <TrendRows domain={[0, hi]} ticks={days.map(dateOf)} format={(v) => (v ? `${inr(v)} settled` : 'no batch')} axis={[dateOf(days[0]), `${plural(days.length, 'day')}`, dateOf(days[days.length - 1])]} rows={rows.map((r) => ({
      key: r.g, name: <strong><BrandName name={r.g} size={18} /></strong>, values: r.vals, bad: r.short,
      label: `${r.g}: settled per day, average ${inr(r.avg)}`,
      value: `${inr(r.avg)} a day`, sub: r.pAvg !== undefined && scope.timeLabel ? `${scope.timeLabel}: ${signed(r.pAvg / r.avg - 1)} vs usual` : 'average',
    }))} />
  );
};

/** Top merchants: each one's net revenue over the window, one scale. */
export const merchantTrend: W = ({ db, scope }) => {
  const base = useMemo<Scope>(() => ({ ...scope, merchants: undefined }), [scope]);
  const tx = applyScope(db.transactions, base);
  const top = [...new Set(tx.map((t) => t.merchant))].map((m) => ({ m, rev: summarize(tx.filter((t) => t.merchant === m)).revenue }))
    .sort((a, b) => b.rev - a.rev).slice(0, 5);
  if (!top.length) return <Empty>No payments in this window.</Empty>;
  const rows = top.map(({ m }) => ({ m, b: bucketsWhere(db, base, (t) => t.merchant === m) }));
  const { labels, tips } = rows[0].b;
  const hi = Math.max(...rows.flatMap((r) => r.b.s.map((x) => x.revenue))) * 1.05;
  return (
    <TrendRows domain={[0, hi]} ticks={tips} format={(v) => inr(v)} axis={[labels[0], `0–${inr(hi)}`, labels[labels.length - 1]]} rows={rows.map(({ m, b }) => {
      const v = b.s.map((x) => x.revenue), h = Math.floor(v.length / 2);
      const early = v.slice(0, h).reduce((a, x) => a + x, 0), late = v.slice(v.length - h).reduce((a, x) => a + x, 0);
      const best = argMax(v);
      return {
        key: m, name: <BrandName name={m} size={18} />, values: v, label: `${m}: net revenue over time, best ${labels[best]}`,
        value: early ? signed(late / early - 1) : '—', sub: 'second half vs first',
      };
    })} />
  );
};

/** Refund verification: requests per day, so a burst of requests is visible next to the flagged ones. */
/** Requests over the span the queue actually covers (no run of empty days before the first request). */
export const refundTrend: W = ({ db, scope, variant }) => {
  // The same refunds as the queue beside it: merchant, linked payment and (when named) request date.
  const refunds = scopedRefunds(db, scope);
  if (!refunds.length) return <Empty>No refund requests for {refundScopeLabel(scope)}.</Empty>;
  const first = Math.min(...refunds.map((r) => r.requestedTs));
  // Up to four days: one point every six hours; longer: one per day.
  const step = db.now - first <= 4 * DAY ? DAY / 4 : DAY;
  const n = Math.max(2, Math.ceil((db.now - first) / step));
  const from = db.now - n * step;
  const buckets = Array.from({ length: n }, (_, i) => refunds.filter((r) => r.requestedTs >= from + i * step && r.requestedTs < from + (i + 1) * step));
  const labels = buckets.map((_, i) => step < DAY ? `${dateOf(from + i * step)} ${timeOf(from + i * step)}` : dateOf(from + i * step));
  const per = step < DAY ? '6 hours' : 'day';
  return <LineChart title={`Refund requests per ${per}`} values={buckets.map((d) => d.length)} labels={labels} text={variant === 'text'}
    tips={buckets.map((d, i) => `${labels[i]} · ${plural(d.length, 'request')} · ${inr(d.reduce((a, r) => a + r.amount, 0))}${d.some((r) => r.flagged) ? ` · ${d.filter((r) => r.flagged).length} flagged` : ''}`)}
    format={(v) => v.toFixed(0)} />;
};

/** Deadlines: the open amount that falls due on each of the next two weeks' days. */
export const disputeCalendar: W = ({ db, scope, variant }) => {
  const open = scopedDisputes(db, scope).filter(isOpenDispute);
  if (!open.length) return <Empty>No open disputes in this scope.</Empty>;
  const today = new Date(db.now); today.setHours(0, 0, 0, 0);
  const t0 = today.getTime();
  const DAYS = 14;
  const overdue = open.filter((d) => d.dueTs <= db.now);
  const later = open.filter((d) => d.dueTs >= t0 + DAYS * DAY);
  const items: ColumnItem[] = [];
  const col = (key: string, label: string, head: string, list: typeof open, urgent: boolean): ColumnItem => {
    const amount = list.reduce((a, d) => a + d.amount, 0);
    return { key, label, value: amount, display: amount ? inr(amount) : '', color: urgent ? 'var(--bad)' : 'var(--accent-fill)', head,
      rows: [{ label: 'Cases', value: list.length ? list.map((d) => d.id).join(', ') : 'none' }, { label: 'Amount', value: inr(amount) }] };
  };
  if (overdue.length) items.push(col('overdue', 'Overdue', 'Overdue', overdue, true));
  for (let i = 0; i < DAYS; i++) {
    const day = t0 + i * DAY;
    const list = open.filter((d) => d.dueTs > db.now && d.dueTs >= day && d.dueTs < day + DAY);
    items.push(col(`d${i}`, i === 0 ? 'Today' : String(new Date(day).getDate()), i === 0 ? 'Due today' : `Due ${dateOf(day)}`, list, i < 3));
  }
  if (later.length) items.push(col('later', 'Later', `Due after ${dateOf(t0 + (DAYS - 1) * DAY)}`, later, false));
  return <VerticalBarChart title="Amount due by day" valueHeader="Amount due" items={items} text={variant === 'text'} height={150} />;
};

/** Risk context: how today's payments spread over risk scores; the flagged ones sit alone at the top end. */
export const riskSpread: W = ({ db, scope, variant }) => {
  const tx = applyScope(db.transactions, scope, { ignoreStatus: true });
  if (!tx.length) return <Empty>No payments in this window.</Empty>;
  const bands = [[0, 20], [20, 40], [40, 60], [60, 80], [80, 101]] as const;
  const items: ColumnItem[] = bands.map(([a, b]) => {
    const list = tx.filter((t) => t.riskScore >= a && t.riskScore < b);
    const label = b > 100 ? '80–100' : `${a}–${b - 1}`;
    return { key: label, label, value: list.length, display: list.length.toLocaleString('en-IN'), color: a >= 80 ? 'var(--bad)' : 'var(--accent-fill)', head: `Risk ${label}`,
      rows: [{ label: 'Payments', value: list.length.toLocaleString('en-IN') }, { label: 'Share', value: `${((list.length / tx.length) * 100).toFixed(1)}%` }, { label: 'Failed', value: list.filter((t) => t.status === 'failed').length.toLocaleString('en-IN') }] };
  });
  return <VerticalBarChart title="Payments by risk score" valueHeader="Payments" items={items} text={variant === 'text'} height={150} />;
};

/** Risk signals: payments scored 80+ per bucket, with where the flagged customers started. */
export const riskTrend: W = ({ db, scope, variant }) => {
  const b = bucketsWhere(db, scope, (t) => t.riskScore >= 80);
  const first = suspiciousCustomers(db, scope).reduce((m, c) => Math.min(m, c.first), Infinity);
  const size = b.s.length > 1 ? b.s[1].t - b.s[0].t : DAY;
  const at = Number.isFinite(first) ? Math.min(b.s.length - 1, Math.max(0, Math.floor((first - b.s[0].t) / size))) : -1;
  return <LineChart title="High-risk payments" values={b.s.map((x) => x.count)} labels={b.labels} tips={b.tips} text={variant === 'text'}
    marker={at >= 0 ? { index: at, label: `burst from ${timeOf(first)}` } : undefined} format={(v) => v.toFixed(0)} />;
};

/** Mismatches: each gateway's shortfall per day (reconciled ones included), so a gateway that keeps coming up short stands out. */
export const mismatchTrend: W = ({ db }) => {
  const settled = db.settlements.filter((s) => s.status !== 'pending');
  const days = [...new Set(settled.map((s) => s.date))].sort((a, b) => a - b);
  if (days.length < 2) return <Empty>Not enough settlement history yet.</Empty>;
  const gap = (s?: (typeof settled)[0]) => (!s ? 0 : s.status === 'mismatch' ? s.expected - s.settled : s.recovered ?? 0);
  const rows = [...new Set(settled.map((s) => s.gateway))].map((g) => {
    const mine = days.map((d) => settled.find((s) => s.gateway === g && s.date === d));
    const v = mine.map(gap);
    return { g, v, n: v.filter(Boolean).length, open: mine.filter((s) => s?.status === 'mismatch').length, total: v.reduce((a, x) => a + x, 0) };
  });
  const hi = Math.max(1, ...rows.flatMap((r) => r.v)) * 1.1;
  return (
    <TrendRows domain={[0, hi]} ticks={days.map(dateOf)} format={(v) => (v ? `${inr(v)} short` : 'not short')} axis={[dateOf(days[0]), `0–${inr(hi)} short`, dateOf(days[days.length - 1])]} rows={rows.map((r) => ({
      key: r.g, name: <strong><BrandName name={r.g} size={18} /></strong>, values: r.v, bad: r.open > 0,
      label: `${r.g}: short on ${plural(r.n, 'day')} of ${days.length}, ${inr(r.total)} in all`,
      value: r.n ? `${plural(r.n, 'short day')}` : 'never short', sub: r.n ? `${inr(r.total)} in all${r.open ? ` · ${r.open} open` : ' · all reconciled'}` : `${days.length} days on record`,
    }))} />
  );
};

/** Evidence & Respond: open cases and results so far per reason, with the documents that win for it. */
export const disputeReasons: W = ({ db, scope, variant }) => {
  const all = scopedDisputes(db, scope);
  if (!all.length) return <Empty>No disputes in this scope.</Empty>;
  const reasons = [...new Set(all.map((d) => d.reason))];
  const rows = reasons.map((r) => {
    const mine = all.filter((d) => d.reason === r), open = mine.filter(isOpenDispute);
    return { r, open: open.length, due: open.reduce((a, d) => a + d.amount, 0), won: mine.filter((d) => d.status === 'won').length, lost: mine.filter((d) => d.status === 'lost').length };
  }).sort((a, b) => b.due - a.due);
  return <DataTable caption="Disputes by reason" columns={variant === 'compact' ? ['Reason', 'Open', 'Won / lost'] : ['Reason', 'Open', 'At stake', 'Won / lost', 'Strongest evidence']}
    rows={rows.map((x) => variant === 'compact' ? [x.r, String(x.open), `${x.won} / ${x.lost}`]
      : [x.r, String(x.open), x.due ? inr(x.due) : '—', x.won + x.lost ? `${x.won} / ${x.lost}` : '—', (BEST[x.r] ?? []).join(' + ') || '—'])} />;
};
