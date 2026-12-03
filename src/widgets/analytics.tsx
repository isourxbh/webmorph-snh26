import { useState } from 'react';
import { ago, applyScope, dateOf, groupBy, inr, pct, plural, rateText, summarize, timeOf, type Summary } from '../data/query';
import { api } from '../data/store';
import { BANKS, GATEWAYS, METHODS, REGIONS } from '../data/generate';
import { copyText, useFlash } from '../components/clipboard';
import { compareSegments, isOpenDispute, scopedDisputes, scopedRefunds, type CompareDim } from '../data/scoped';
import { BrandMark, BrandName, Icon } from '../components/Icons';
import { DataTable, DonutChart, HatchBar, Kpi, KpiRow, LineChart, RowFills, type DonutSlice } from './primitives';
import { OTHER, seriesColor } from './palette';
import {
  DAY, SUCCESS_TARGET, StatusPill, actionScope, change, dataStart, downloadCsv, latestReceipt, previousWindow, segRows, useScoped, useSeries, type W,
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

/** The report step: period, headline figures, the summary sentence, the exports and what the CSV contains — together. */
export const reportExport: W = ({ db, scope, variant }) => {
  const at = actionScope(scope, { time: true, empty: 'All payments' });
  const tx = useScoped(db, scope);
  const s = summarize(tx);
  const prev = previousWindow(db, scope);
  const p = prev && summarize(prev);
  const merchants = groupBy(tx, (t) => t.merchant).sort((a, b) => b.revenue - a.revenue);
  const from = Math.max(scope.from ?? dataStart(db), dataStart(db));
  const range = `${dateOf(from)} – ${dateOf(scope.to ?? db.now)}`;
  const summary = `Revenue report (${at.scope}, ${range}): ${inr(s.revenue)} net revenue from ${s.count.toLocaleString('en-IN')} payments, ${rateText(s.successRate)} success rate. Top merchant: ${merchants[0]?.key ?? '—'}.`;
  const last = latestReceipt(db, 'report', at.scopeKey);
  // "Copied" / "Downloaded" clear themselves, so both buttons work again at once. A refused copy stays explained
  // (and the sentence selectable) until the next try.
  const [copy, setCopy] = useState<'idle' | 'failed'>('idle');
  const [done, flash] = useFlash<'copied' | 'downloaded'>();
  return (
    <div className="stack">
      <div className="report-head">
        <div>
          <div className="eyebrow muted">Period</div>
          <div className="report-period"><strong>{scope.timeLabel ?? 'All time'}</strong> <span className="muted num">{range}</span></div>
        </div>
        <div className="row gap wrap">
          <button className="btn" onClick={async () => {
            const ok = await copyText(summary);
            setCopy(ok ? 'idle' : 'failed');
            flash(ok ? 'copied' : null);
            if (ok) api.recordReport(at, 'Copied the revenue summary');
          }}>
            <Icon name={done === 'copied' ? 'check' : 'copy'} size={14} /> {done === 'copied' ? 'Copied' : copy === 'failed' ? 'Copy failed — select the text below' : 'Copy summary'}
          </button>
          <button className="btn ghost" onClick={() => {
            downloadCsv('revenue-by-merchant.csv', [['merchant', 'revenue', 'payments', 'success_rate'], ...merchants.map((g) => [g.key, g.revenue, g.count, g.successRate === null ? '' : g.successRate.toFixed(4)])]);
            api.recordReport(at, `Downloaded revenue by merchant (${merchants.length} rows)`);
            flash('downloaded');
          }}><Icon name={done === 'downloaded' ? 'check' : 'download'} size={14} /> {done === 'downloaded' ? 'Downloaded' : 'Download CSV'}</button>
        </div>
      </div>
      <KpiRow>
        <Kpi label="Net revenue" value={inr(s.revenue)} delta={change(s.revenue, p?.revenue)} />
        <Kpi label="Payments" value={s.count.toLocaleString('en-IN')} delta={change(s.count, p?.count)} />
        <Kpi label="Success rate" value={rateText(s.successRate)} />
        <Kpi label="Top merchant" value={merchants[0]?.key ?? '—'} sub={merchants[0] ? inr(merchants[0].revenue) : undefined} />
      </KpiRow>
      <p className="summary-text" tabIndex={copy === 'failed' ? 0 : undefined}>{summary}</p>
      {variant !== 'compact' && (
        <div>
          <div className="eyebrow muted">In the CSV · {merchants.length} merchants</div>
          <DataTable maxRows={5} columns={['Merchant', 'Net revenue', 'Payments', 'Success']}
            rows={merchants.map((g) => [<BrandName name={g.key} />, inr(g.revenue), g.count.toLocaleString('en-IN'), rateText(g.successRate)])} />
        </div>
      )}
      {last && <div className="muted small"><Icon name="check" size={12} /> {last.detail} · {timeOf(last.ts)}</div>}
    </div>
  );
};

// ---------- Compare ----------

/**
 * Leads with the answer ("UPI leads Card by 0.6 percentage points"), then each segment's rate and sample
 * size, then the detail table. Only the compared dimension's filter is lifted; empty groups never win.
 */
const NOUN: Record<CompareDim, string> = { method: 'method', merchant: 'merchant', gateway: 'gateway', region: 'region', bank: 'bank' };

/** "Card vs Card", "Cash vs Cash", "Saffron Kitchen vs Acme": say why, offer pairs that work. */
function CompareIssue({ db, scope, entities, goIntent }: Pick<Parameters<W>[0], 'db' | 'scope' | 'entities' | 'goIntent'>) {
  const iss = entities.compareIssue!;
  const noun = NOUN[iss.dim];
  const pool: string[] = iss.dim === 'method' ? METHODS : iss.dim === 'merchant'
    ? groupBy(applyScope(db.transactions, { ...scope, merchants: undefined }, { ignoreStatus: true }), (t) => t.merchant).sort((a, b) => b.revenue - a.revenue).map((g) => g.key)
    : iss.dim === 'gateway' ? [...GATEWAYS] : iss.dim === 'region' ? REGIONS : [...BANKS];
  const first = iss.known[0];
  const pairs = [[pool[0], pool[1]], [pool[0], pool[2]], [pool[1], pool[3] ?? pool[2]]];
  const when = entities.timeExplicit && scope.timeLabel ? ` ${scope.timeLabel.toLowerCase()}` : '';
  // How each option stands right now, so the next pick is an informed one: against the value you did name when there is one.
  const r = compareSegments(db, scope, { dim: iss.dim, values: first ? [first, ...pool.filter((v) => v !== first).slice(0, 7)] : pool.slice(0, 8) });
  const base = first ? r.rows.find((x) => x.v === first) : undefined;
  const gap = (s: Summary) => (base && base.s.successRate !== null && s.successRate !== null ? (s.successRate - base.s.successRate) * 100 : undefined);
  const signed = (pts: number) => `${pts >= 0.05 ? '+' : pts <= -0.05 ? '−' : '±'}${Math.abs(pts).toFixed(1)} pts`;
  const others = r.rows.filter((x) => x.v !== first);
  const head = iss.kind === 'duplicate' ? `Choose a different second ${noun}`
    : iss.kind === 'unsupported' ? `${iss.terms.map((t) => t[0].toUpperCase() + t.slice(1)).join(' and ')} isn't a payment method we track`
      : `Compare ${first} with which ${noun}?`;
  const why = iss.kind === 'duplicate' ? `“${first} vs ${first}” compares a ${noun} with itself.`
    : iss.kind === 'unsupported' ? 'Tracked methods: UPI, Card, NetBanking and Wallet.' : `Only one ${noun} in your request was recognised.`;
  return (
    <div className="compare-issue" role="status">
      <div className="eyebrow muted">Nothing to compare yet</div>
      <div className="compare-headline">{head}</div>
      <p className="muted">{why}</p>
      {!base && (
        <div className="chips">
          {pairs.map(([a, b]) => <button key={`${a}-${b}`} className="chip on" onClick={() => goIntent('compare', `Compare ${a} vs ${b}${when}`)}>{a} vs {b}</button>)}
        </div>
      )}
      <div className="compare-options">
        <div className="eyebrow muted">{base ? `${first} against each ${noun}` : `Each ${noun}`}{scope.timeLabel ? ` · ${scope.timeLabel}` : ''}</div>
        <DataTable maxRows={6} columns={base ? [noun[0].toUpperCase() + noun.slice(1), 'Success rate', `vs ${first}`, 'Payments', ''] : [noun[0].toUpperCase() + noun.slice(1), 'Success rate', 'Payments']}
          rows={others.map(({ v, s }) => {
            const g = gap(s);
            return base
              ? [<BrandName name={v} />, rateText(s.successRate), g === undefined ? '—' : <span className={g < -0.05 ? 'tone-bad' : undefined}>{signed(g)}</span>, s.count.toLocaleString('en-IN'),
                <button className="btn sm" aria-label={`Compare ${first} vs ${v}`} onClick={() => goIntent('compare', `Compare ${first} vs ${v}${when}`)}>Compare <Icon name="arrowRight" size={13} /></button>]
              : [<BrandName name={v} />, rateText(s.successRate), s.count.toLocaleString('en-IN')];
          })} />
        <div className="row between wrap gap muted small">
          {base ? <span className="num">{first} itself: {rateText(base.s.successRate)} · {plural(base.s.count, 'payment')}</span> : <span />}
          {iss.dim === 'method' && <button className="chip" onClick={() => goIntent('compare', `Compare all payment methods${when}`)}>All four methods</button>}
        </div>
      </div>
    </div>
  );
}

export const comparison: W = ({ db, scope, entities, variant, goIntent }) => {
  if (entities.compareIssue) return <CompareIssue db={db} scope={scope} entities={entities} goIntent={goIntent} />;
  const cmp = entities.compare ?? { dim: 'method' as CompareDim, values: METHODS as string[] };
  if (cmp.values.length > 4 || cmp.focus) return <CompareField db={db} scope={scope} cmp={cmp} variant={variant} />;
  const r = compareSegments(db, scope, cmp);
  const withData = r.rows.filter((x) => x.s.count);
  const best = (f: (s: (typeof r.rows)[0]['s']) => number, hi = true) => (withData.length ? withData.reduce((a, b) => ((f(b.s) > f(a.s)) === hi ? b : a)).v : undefined);
  const bestVol = best((s) => s.volume), bestLat = best((s) => s.avgLatency, false);
  const mark = (v: string, w?: string) => (v === w ? <Icon name="star" size={12} className="inline-icon tone-accent" label="best" /> : null);
  // A tie is what the reader sees: rates that display the same (or within a twentieth of a point) are "level",
  // never "leads by 0.1" over two cards that both say 97.2%.
  const level = !!r.gap && !!r.leader && !!r.runner && (r.gap.pts < 0.05 || rateText(r.leader.s.successRate) === rateText(r.runner.s.successRate));
  const headline = r.leader && r.runner
    ? level ? <>{r.leader.v} and {r.runner.v} are level at <span className="num">{rateText(r.leader.s.successRate)}</span></>
      : <>{r.leader.v} leads {r.runner.v} by <span className="num">{r.gap!.pts.toFixed(1)}</span> percentage points</>
    : r.leader ? <>Only {r.leader.v} has settled payments here</> : <>No settled payments to compare</>;
  return (
    <div className="stack">
      <div className="compare-answer">
        <div className="eyebrow muted">Success rate{r.kept ? ` · ${r.kept}` : ''}</div>
        <div className="compare-headline">{headline}</div>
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
            <div key={v} className={`compare-tile ${v === r.leader?.v && !level ? 'lead' : ''} ${s.successRate === null ? 'empty' : ''}`}>
              <div className="row between"><BrandName name={v} size={18} />{v === r.leader?.v && r.runner && !level && <span className="lead-tag">leads</span>}</div>
              <div className="compare-rate num">{rateText(s.successRate)}</div>
              <div className="muted small num">{s.successRate === null ? 'No settled payments' : `${s.settled.toLocaleString('en-IN')} settled of ${s.count.toLocaleString('en-IN')}`}</div>
              {s.successRate !== null && <HatchBar value={s.successRate} marker={SUCCESS_TARGET} caption="" label={`${v} success rate ${pct(s.successRate)} against the ${pct(SUCCESS_TARGET, 0)} target`} />}
            </div>
          ))}
        </div>
      )}
      <DataTable columns={['', 'Payments', 'Volume', 'Success rate', 'Avg latency', 'Avg ticket']}
        rows={r.rows.map(({ v, s }) => [<strong><BrandName name={v} /></strong>, s.count.toLocaleString('en-IN'), <>{inr(s.volume)}{mark(v, bestVol)}</>,
          <>{rateText(s.successRate)}{!level && mark(v, r.leader?.v)}</>, s.count ? <>{Math.round(s.avgLatency)} ms{mark(v, bestLat)}</> : '—', s.count ? inr(s.volume / s.count) : '—'])} />
    </div>
  );
};

const ORD = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
const KIND: Record<CompareDim, [string, string]> = { method: ['method', 'methods'], merchant: ['merchant', 'merchants'], gateway: ['gateway', 'gateways'], region: ['region', 'regions'], bank: ['bank', 'banks'] };

/**
 * One value against all the others ("Lumen Books vs all merchants"), or a whole field ("compare merchants"):
 * where it ranks, how far it is from the leader, and every value in one ranked table with yours marked.
 */
function CompareField({ db, scope, cmp, variant }: { db: Parameters<W>[0]['db']; scope: Parameters<W>[0]['scope']; cmp: { dim: CompareDim; values: string[]; focus?: string }; variant: Parameters<W>[0]['variant'] }) {
  const r = compareSegments(db, scope, cmp);
  const ranked = r.ranked, idle = r.rows.filter((x) => x.s.successRate === null);
  const [one, many] = KIND[cmp.dim];
  const all = summarize(applyScope(db.transactions, { ...scope, [r.lifted]: undefined }, { ignoreStatus: true }).filter((t) => cmp.values.includes(String(t[cmp.dim]))));
  const me = cmp.focus ? ranked.find((x) => x.v === cmp.focus) : undefined;
  const pos = me ? ranked.indexOf(me) + 1 : 0;
  const rival = me ? (pos === 1 ? ranked[1] : ranked[0]) : ranked[1];
  const top = ranked[0];
  const vs = (a?: typeof top, b?: typeof top) => {
    if (!a || !b) return undefined;
    const p1 = a.s.successRate!, p2 = b.s.successRate!;
    const ci = 1.96 * Math.sqrt((p1 * (1 - p1)) / a.s.settled + (p2 * (1 - p2)) / b.s.settled) * 100;
    const pts = Math.abs(p1 - p2) * 100;
    return { pts, ci, real: pts > ci };
  };
  const gap = me ? vs(me, rival) : vs(top, rival);
  const rankOf = (f: (s: Summary) => number, hi = true) => {
    const list = r.rows.filter((x) => x.s.count).sort((a, b) => (hi ? f(b.s) - f(a.s) : f(a.s) - f(b.s)));
    const i = list.findIndex((x) => x.v === cmp.focus);
    return i >= 0 ? ORD(i + 1) : '—';
  };
  const headline = !top ? <>No settled payments to compare</>
    : me ? pos === 1 ? <>{me.v} leads all {ranked.length} {many} on success rate</> : <>{me.v} ranks {ORD(pos)} of {ranked.length} {many} on success rate</>
      : cmp.focus ? <>{cmp.focus} has no settled payments here</> : <>{top.v} leads {ranked.length} {many} on success rate</>;
  const tiles = [me, me ? rival : top, me ? undefined : rival].filter((x): x is NonNullable<typeof x> => !!x);
  return (
    <div className="stack">
      <div className="compare-answer">
        <div className="eyebrow muted">Success rate{r.kept ? ` · ${r.kept}` : ''}</div>
        <div className="compare-headline">{headline}</div>
        {me && <div className="small muted">{rankOf((s) => s.volume)} on volume · {rankOf((s) => s.avgLatency, false)} on speed</div>}
        {gap && rival && (
          <div className={`compare-verdict ${gap.real ? 'real' : 'noise'}`}>
            <Icon name={gap.real ? 'check' : 'info'} size={13} />
            {rateText((me ?? top).s.successRate) === rateText(rival.s.successRate)
              ? <>{(me ?? top).v} level with {rival.v} at <span className="num">{rateText(rival.s.successRate)}</span>: within normal variation.</>
              : <>{(me ?? top).v} {pos === 1 || !me ? 'ahead of' : 'behind'} {rival.v} by <span className="num">{gap.pts.toFixed(1)}</span> pts: {gap.real ? <>a real gap (±{gap.ci.toFixed(1)} at 95%).</> : <>within normal variation (±{gap.ci.toFixed(1)} at 95%).</>}</>}
          </div>
        )}
      </div>
      {variant !== 'text' && (
        <div className="compare-tiles" style={{ '--n': tiles.length + 1 } as React.CSSProperties}>
          {tiles.map(({ v, s }) => (
            <div key={v} className={`compare-tile ${v === cmp.focus || (!cmp.focus && v === top?.v) ? 'lead' : ''}`}>
              <div className="row between"><BrandName name={v} size={18} /><span className="lead-tag">{v === cmp.focus ? 'yours' : v === top?.v ? `1st of ${ranked.length}` : ORD(ranked.findIndex((x) => x.v === v) + 1)}</span></div>
              <div className="compare-rate num">{rateText(s.successRate)}</div>
              <div className="muted small num">{s.settled.toLocaleString('en-IN')} settled of {s.count.toLocaleString('en-IN')}</div>
              <HatchBar value={s.successRate ?? 0} marker={SUCCESS_TARGET} caption="" label={`${v} success rate ${pct(s.successRate ?? 0)} against the ${pct(SUCCESS_TARGET, 0)} target`} />
            </div>
          ))}
          <div className="compare-tile">
            <div className="row between"><strong>All {cmp.values.length} {many}</strong></div>
            <div className="compare-rate num">{rateText(all.successRate)}</div>
            <div className="muted small num">{all.settled.toLocaleString('en-IN')} settled of {all.count.toLocaleString('en-IN')}</div>
            {all.successRate !== null && <HatchBar value={all.successRate} marker={SUCCESS_TARGET} caption="" label={`All ${many}: success rate ${pct(all.successRate)} against the ${pct(SUCCESS_TARGET, 0)} target`} />}
          </div>
        </div>
      )}
      <DataTable caption={`${many[0].toUpperCase()}${many.slice(1)} ranked by success rate`} columns={['#', one[0].toUpperCase() + one.slice(1), 'Success rate', 'Payments', 'Volume', 'Avg latency', 'Avg ticket']}
        rowClass={(i) => ([...ranked, ...idle][i]?.v === cmp.focus ? 'row-mark' : undefined)}
        rows={[...ranked, ...idle].map(({ v, s }, i) => [<span className="num muted">{s.successRate === null ? '—' : i + 1}</span>, <strong><BrandName name={v} /></strong>, rateText(s.successRate),
          s.count.toLocaleString('en-IN'), inr(s.volume), s.count ? `${Math.round(s.avgLatency)} ms` : '—', s.count ? inr(s.volume / s.count) : '—'])} />
    </div>
  );
}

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
  const paid = cur.count - cur.failed, prevPaid = p ? p.count - p.failed : 0;
  return (
    <KpiRow>
      <Kpi label="Net revenue" value={inr(cur.revenue)} delta={change(cur.revenue, p?.revenue)} />
      <Kpi label="Payment volume" value={inr(cur.volume)} delta={change(cur.volume, p?.volume)} />
      <Kpi label="Payments" value={cur.count.toLocaleString('en-IN')} delta={change(cur.count, p?.count)} />
      <Kpi label="Avg ticket" value={inr(paid ? cur.revenue / paid : 0)} delta={change(paid ? cur.revenue / paid : null, prevPaid ? p!.revenue / prevPaid : null)} />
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
    // No merchant named: rank them all so the choice itself is informative.
    const groups = groupBy(tx, (t) => t.merchant).sort((a, b) => b.revenue - a.revenue);
    return (
      <div className="stack">
        <div className="eyebrow muted">Pick a merchant · {scope.timeLabel ?? 'all time'}</div>
        <RowFills header={['Merchant', 'Success · Net revenue']} items={groups.map((g) => ({
          key: g.key, label: <BrandName name={g.key} size={20} />, value: g.revenue, display: inr(g.revenue), color: 'var(--accent-fill)',
          secondary: rateText(g.successRate), title: `Show ${g.key}`, onClick: () => refine({ merchants: [g.key] }),
        }))} />
      </div>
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

/** Merchant health · Profile: what just happened for this merchant (all merchants until one is picked). Rows open the payment. */
export const merchantActivity: W = ({ db, scope, variant, openRecord }) => {
  const m = scope.merchants?.[0];
  const mine = m ? db.transactions.filter((t) => t.merchant === m) : db.transactions;
  const list = mine.slice(0, 40);
  // Counted over every payment in the last hour, not just the rows on screen.
  const hour = mine.filter((t) => db.now - t.ts < 3_600_000);
  return (
    <div className="stack">
      <div className="activity-head small muted">
        <span><strong className="num">{hour.length.toLocaleString('en-IN')}</strong> payments in the last hour{m ? '' : ' · all merchants'}</span>
        <span><strong className="num">{hour.filter((t) => t.status === 'failed').length}</strong> failed</span>
      </div>
      <DataTable maxRows={variant === 'compact' ? 4 : 7} columns={m ? ['Time', 'Method', 'Amount', 'Status'] : ['Time', 'Merchant', 'Amount', 'Status']}
        onRow={(i) => openRecord({ kind: 'tx', id: list[i].id })} rowLabel={(i) => `Open payment ${list[i].id}`}
        rows={list.map((t) => [timeOf(t.ts), <BrandName name={m ? t.method : t.merchant} />, inr(t.amount), <StatusPill s={t.status} />])} />
    </div>
  );
};
