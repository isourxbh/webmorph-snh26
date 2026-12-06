import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { ALL_VALUES, ago, dateOf, groupBy, inr, inrExact, pct, plural, rateText, summarize, timeOf, type FilterKey, type Scope, type Summary } from '../data/query';
import type { GatewayState } from '../data/types';
import { ERROR_CODES } from '../data/generate';
import { isOpenDispute, refundBatch, refundScopeLabel, refundStatesOf, scopedDisputes, scopedRefunds, scopedSettlements, shortOf } from '../data/scoped';
import { countFigure } from '../data/measures';
import type { IntentId } from '../engine/intents';
import { BrandName } from '../components/Icons';
import { DataTable, DonutChart, Empty, Kpi, LineChart, Pill, RadialGauge, ReadableSpark, RowFills, TableWrap, VerticalBarChart, type TipRow } from './primitives';
import { OTHER, seriesColor, severityColor } from './palette';
import { extraRows, useGrow, useScale } from './space';
import {
  DAY, FilteredEmpty, LATENCY_SLO, SUCCESS_TARGET, StatusPill, TIME_KEYS, activeFilters, change, filterText, previousWindow, segRows, seriesOf, smoothRate, statusTone, useRootCause, useScoped, useSeries, type W,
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

export const kpiFailed: W = ({ db, scope, entities }) => {
  const cur = summarize(useScoped(db, scope));
  const { s } = useSeries(db, scope);
  const prev = previousWindow(db, scope);
  return <Kpi label="Failed payments" answer={countFigure(entities.question, scope) === 'failed'} value={cur.failed.toLocaleString('en-IN')} tone={cur.failed / Math.max(1, cur.settled) > 0.05 ? 'bad' : 'neutral'}
    delta={change(cur.failed, prev && summarize(prev).failed)} invert sub={cur.settled ? `${pct(cur.failed / cur.settled)} of settled` : 'No settled payments'}
    spark={{ values: s.map((b) => b.failed), label: 'Failed payments trend' }} />;
};

export const kpiRevenue: W = ({ db, scope }) => {
  const cur = summarize(useScoped(db, scope));
  const { s } = useSeries(db, scope);
  const prev = previousWindow(db, scope);
  const p = prev && summarize(prev).revenue;
  return <Kpi label="Net revenue" value={inr(cur.revenue)} delta={change(cur.revenue, p)} sub={`${cur.paid.toLocaleString('en-IN')} paid`}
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

export const kpiRefunds: W = ({ db, scope, entities }) => {
  const pending = scopedRefunds(db, scope).filter((r) => r.status === 'pending');
  const ready = refundBatch(db, scope).ids.length;
  return <Kpi label="Pending refunds" answer={countFigure(entities.question, scope) === 'pending_refunds'} value={String(pending.length)} sub={`${inr(pending.reduce((s, r) => s + r.amount, 0))} · ${ready} ready`} tone={pending.length > 10 ? 'warn' : 'neutral'} />;
};

export const kpiDisputes: W = ({ db, scope, entities }) => {
  const open = scopedDisputes(db, scope).filter(isOpenDispute);
  const soon = open.filter((d) => d.dueTs - db.now < 3 * DAY).length;
  return <Kpi label="Open disputes" answer={countFigure(entities.question, scope) === 'open_disputes'} value={String(open.length)} sub={`${soon} due within 3 days`} tone={soon ? 'warn' : 'neutral'} />;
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

/**
 * One tile per gateway, identical structure so the same numbers line up: name and status, success gauge,
 * latency / card share / payments, and the gateway's own success-rate trend — which also takes any spare height
 * when the card sits beside a taller one, instead of leaving the tiles half empty.
 */
export const gatewayStatus: W = ({ db, scope, variant }) => {
  const tx = useScoped(db, { ...scope, gateways: undefined });
  const rows = db.gateways.map((g) => ({ g, s: summarize(tx.filter((t) => t.gateway === g.name)), rate: smoothRate(seriesOf(db, { ...scope, gateways: [g.name] }).s) }));
  if (variant === 'text') return <DataTable columns={['Gateway', 'Status', 'Success', 'Latency', 'Card share']} rows={rows.map(({ g, s }) => [g.name, g.status, rateText(s.successRate), s.count ? `${Math.round(s.avgLatency)} ms` : '—', pct(g.routingShare, 0)])} />;
  // Side rail and phones: one line per gateway, same numbers, no stacked tiles.
  if (variant === 'compact') {
    return (
      <ul className="gw-compact">
        {rows.map(({ g, s }) => (
          <li key={g.name} className="gw-row">
            <BrandName name={g.name} size={18} />
            <StatusPill s={g.status} />
            {/* A filter can leave a gateway with nothing ("UPI" on a card-only route): say so instead of dashes. */}
            {s.count ? <strong className="num gw-rate">{rateText(s.successRate)}</strong> : <span className="muted gw-rate gw-none">{scope.methods?.length === 1 ? `No ${scope.methods[0]} payments` : 'No payments'}</span>}
            <span className="muted small num gw-meta">{s.count ? `${Math.round(s.avgLatency)} ms · ` : ''}{pct(g.routingShare, 0)} card</span>
          </li>
        ))}
      </ul>
    );
  }
  // One label per row, one column per gateway: the numbers line up across gateways and the gauges get the room.
  return <GatewayTable rows={rows} tips={seriesOf(db, scope).tips} />;
};

/** Gateway health, full size: one label per row and one column per gateway, so numbers line up and gauges get the room. */
function GatewayTable({ rows, tips }: { rows: { g: GatewayState; s: Summary; rate: number[] }[]; tips: string[] }) {
  const grow = useGrow(), scale = useScale();
  const [at, setAt] = useState<number | null>(null);
  // Spare height is the step's (`grow`) plus whatever the card still has free below the table (`fill`, measured:
  // a taller neighbour), so neither a short step nor a tall neighbour leaves a hole.
  const ref = useRef<HTMLTableElement>(null);
  const [col, setCol] = useState(0);
  const [fill, setFill] = useState(0);
  // A third of it enlarges the gauges, never past their column (CSS caps them; `col` is that width); the
  // success-over-time row takes the rest, so the table's height is the same whichever share the gauges take.
  // Large text draws the gauges larger too (base and cap), so their figures grow with the type.
  const base = Math.round(96 * scale), gauge = Math.min(Math.round(150 * scale), base + Math.floor((grow + fill) / 3));
  useEffect(() => {
    setFill(0);
    const t = ref.current, wrap = t?.parentElement, box = t?.querySelector<HTMLElement>('.gw-gauge-box');
    if (!t || !wrap || typeof ResizeObserver === 'undefined') return;
    let w = -1;
    const fit = () => {
      // Column width first: it decides how much the gauges take. Measure the free space only once it is settled.
      const c = box?.clientWidth ?? 0;
      if (c !== w) { w = c; setCol(c); return; }
      setFill((f) => {
        const n = Math.max(0, Math.min(220, f + wrap.clientHeight - t.offsetHeight));
        return Math.abs(n - f) >= 4 ? n : f;
      });
    };
    const ro = new ResizeObserver(fit);
    ro.observe(wrap);
    ro.observe(t);
    return () => ro.disconnect();
  }, [grow]);
  const used = (col ? Math.min(gauge, col) : gauge) - base;
  const spark = Math.min(220, Math.max(0, grow + fill - Math.max(0, used) - 8));
  const lo = Math.min(0.8, ...rows.flatMap((r) => r.rate)) - 0.02;
  const n = Math.max(0, ...rows.map((r) => r.rate.length));
  const onKey = (e: KeyboardEvent<HTMLTableRowElement>) => {
    if (e.key === 'ArrowRight') { e.preventDefault(); setAt((i) => Math.min(n - 1, (i ?? n - 1) + 1)); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); setAt((i) => Math.max(0, (i ?? n) - 1)); }
    else if (e.key === 'Escape') setAt(null);
  };
  return (
    <TableWrap>
      <table ref={ref} className="gw-table" data-grow="" style={{ '--gw-spark-extra': `${spark}px` } as CSSProperties}>
        <caption className="sr-only">Gateway health</caption>
        <colgroup><col className="gw-label" /><col span={rows.length} /></colgroup>
        <thead>
          <tr>
            <td />
            {rows.map(({ g }) => (
              <th key={g.name} scope="col" className={`tone-${statusTone[g.status]}`}>
                <span className="gw-col-head"><BrandName name={g.name} size={20} /><StatusPill s={g.status} /></span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr className="gw-gauges">
            <th scope="row">Success</th>
            {rows.map(({ g, s }) => (
              <td key={g.name} className={`tone-${statusTone[g.status]}`}>
                <div className="gw-gauge-box"><RadialGauge value={s.successRate ?? 0} size={gauge} thickness={10} display={rateText(s.successRate)} label={s.successRate === null ? 'no traffic' : 'success'} /></div>
              </td>
            ))}
          </tr>
          <tr><th scope="row">Latency</th>{rows.map(({ g, s }) => <td key={g.name} className={`num tone-${statusTone[g.status]}`}>{s.count ? `${Math.round(s.avgLatency).toLocaleString('en-IN')} ms` : '—'}</td>)}</tr>
          <tr><th scope="row">Card share</th>{rows.map(({ g }) => <td key={g.name} className={`num tone-${statusTone[g.status]}`}>{pct(g.routingShare, 0)}</td>)}</tr>
          <tr><th scope="row">Payments</th>{rows.map(({ g, s }) => <td key={g.name} className={`num tone-${statusTone[g.status]}`}>{s.count.toLocaleString('en-IN')}</td>)}</tr>
          {/* The moment is named once, under the row label; each gateway's value sits under its own line, never on it.
              Before you point at a line, the reading is the latest bucket. */}
          <tr className="gw-trend" tabIndex={0} aria-label="Success rate over time. Use the left and right arrow keys to read all three gateways at one moment." onKeyDown={onKey} onBlur={() => setAt(null)}>
            <th scope="row">Success over time<span className="gw-at muted small num" aria-live={at !== null ? 'polite' : undefined}>{at !== null ? tips[at] : 'Latest'}</span></th>
            {rows.map(({ g, rate }) => (
              <td key={g.name} className={`tone-${statusTone[g.status]}`}>
                <ReadableSpark values={rate} domain={[lo, 1]} at={at} onAt={setAt}
                  label={`${g.name} success rate over the period`} color={statusTone[g.status] === 'good' ? 'var(--t3)' : 'var(--bad)'} />
                {rate.length > 1 && <span className="gw-read num">{rateText(rate[at ?? rate.length - 1])}</span>}
              </td>
            ))}
          </tr>
        </tbody>
      </table>
    </TableWrap>
  );
}

export const topMerchants: W = ({ db, scope, variant, goIntent, wide }) => {
  const grow = useGrow();
  const all = groupBy(useScoped(db, { ...scope, merchants: undefined }), (t) => t.merchant).sort((a, b) => b.revenue - a.revenue);
  // The ranking spans every merchant; the ones the view is filtered to are the ones marked ("Saffron Kitchen"), else the top three.
  const named = scope.merchants?.length && !scope.exclude?.merchants ? scope.merchants : undefined;
  const marked = (key: string, i: number) => (named ? named.includes(key) : i < 3);
  // A full-width card with a long ranking stands its bars upright, one column per merchant; a short ranking
  // (or a narrow card) keeps rows that run the width of the card.
  if (variant === 'full' && wide && all.length >= 7) {
    return <VerticalBarChart title="Net revenue by merchant" valueHeader="Net revenue" height={210} items={all.slice(0, 12).map((g, i) => ({
      key: g.key, label: g.key, brand: true, value: g.revenue, display: inr(g.revenue), color: marked(g.key, i) ? 'var(--accent-fill)' : 'var(--t3)', head: `${i + 1}. ${g.key}${named?.includes(g.key) ? ' · in your filter' : ''}`,
      rows: [{ label: 'Net revenue', value: inr(g.revenue) }, { label: 'Success rate', value: rateText(g.successRate) }, { label: 'Payments', value: g.count.toLocaleString('en-IN') }],
      open: { run: () => goIntent('merchant_health', `How is ${g.key} doing?`), label: `Open merchant health for ${g.key}` },
    }))} />;
  }
  // Six by default; a step with room shows more of the ranking instead of empty space.
  const groups = all.slice(0, 6 + extraRows(grow, 40));
  if (variant === 'text') return <DataTable columns={['Merchant', 'Revenue', 'Success']} rows={groups.map((g) => [g.key, inr(g.revenue), rateText(g.successRate)])} />;
  // The named merchant stays in the list even when it ranks below the rows shown.
  const shown = named ? [...groups, ...all.filter((g) => named.includes(g.key) && !groups.includes(g))] : groups;
  return <RowFills grow={all.length > groups.length - extraRows(grow, 40)} header={['Merchant', variant === 'compact' ? 'Revenue' : 'Success · Net revenue']} items={shown.map((g) => ({
    key: g.key, label: <BrandName name={g.key} size={20} />, value: g.revenue, display: inr(g.revenue), color: !named || named.includes(g.key) ? 'var(--accent-fill)' : 'var(--t3)',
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
/** How an event names a value: "card payments", "UPI collect", "Kestrel", "Meridian Bank BINs", "Cobalt Gaming". */
const NAMED: Record<string, RegExp> = { Card: /\bcards?\b/i, UPI: /\bupi\b/i, NetBanking: /\bnet ?banking\b/i, Wallet: /\bwallets?\b/i };
const names = (text: string, v: string) => (NAMED[v] ?? new RegExp(`\\b${v.replace(/ Bank$/, '')}\\b`, 'i')).test(text);
/**
 * An event about other values of a filtered kind is left out: under "UPI", an alert about card payments is not
 * this view's. Events that name no value of that kind (a deploy, a disk alert) stay.
 */
const eventFits = (text: string, scope: Scope) => (Object.keys(ALL_VALUES) as FilterKey[]).every((k) => {
  const keep = scope[k] as string[] | undefined;
  if (!keep?.length || keep.length === ALL_VALUES[k].length) return true;
  const about = ALL_VALUES[k].filter((v) => names(text, v));
  return !about.length || about.some((v) => keep.includes(v));
});
export const alertsFeed: W = ({ db, intent, scope, variant, widen }) => {
  const from = Math.min(scope.from ?? db.now - DAY, db.now - DAY);
  const focus = EVENT_FOCUS[intent];
  const grow = useGrow();
  const text = (e: (typeof db.events)[number]) => `${e.title} ${e.detail} ${e.source}`;
  const any = db.events.filter((e) => (focus ? focus.test(text(e)) : e.ts >= from));
  const all = any.filter((e) => eventFits(text(e), scope));
  const list = all.slice(0, (variant === 'compact' ? 4 : 7) + extraRows(grow, 64));
  if (!all.length && any.length) {
    const keys = (Object.keys(ALL_VALUES) as FilterKey[]).filter((k) => scope[k]?.length);
    return <FilteredEmpty what={focus ? 'related events' : 'events'} scope={scope} widen={widen} keys={keys}
      label={filterText({ ...Object.fromEntries(keys.map((k) => [k, scope[k]])), exclude: scope.exclude })} outside={<>{plural(any.length, 'event')} outside your filter: {any.slice(0, 2).map((e) => e.title).join('; ')}{any.length > 2 ? '…' : ''}.</>} />;
  }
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
      ? [s.id, inr(shortOf(s)), <StatusPill s={s.status} />]
      : [s.id, dateOf(s.date), <BrandName name={s.gateway} />, inr(s.expected), s.status === 'pending' ? 'not yet' : inr(s.settled), shortOf(s) ? <span className="tone-bad">{inr(shortOf(s))}</span> : '—', <StatusPill s={s.status} />])} />;
};

export const refundsQueue: W = ({ db, scope, variant, openRecord, widen }) => {
  const rows = scopedRefunds(db, scope).sort((a, b) => Number(b.status === 'pending') - Number(a.status === 'pending') || a.requestedTs - b.requestedTs);
  // Nothing matches: say so, with what lies outside, rather than an empty table.
  if (!rows.length) {
    // Records in the states asked for that lie outside the other filters ("2 rejected refunds outside this scope").
    const states = refundStatesOf(scope);
    const word = states.length ? states.join(' or ') : 'pending';
    const elsewhere = db.refunds.filter((r) => (states.length ? states : ['pending']).includes(r.status)).length;
    const keys = [...activeFilters(scope).filter((k) => k !== 'refundStates'), ...(scope.timeDefault ? [] : TIME_KEYS)];
    return <FilteredEmpty what={states.length ? `${word} refunds` : 'refund requests'} label={refundScopeLabel({ ...scope, refundStates: undefined })} scope={scope} widen={widen} keys={keys}
      outside={elsewhere ? `${plural(elsewhere, `${word} refund`)} outside this scope.` : `No refunds are ${word} anywhere.`} />;
  }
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
