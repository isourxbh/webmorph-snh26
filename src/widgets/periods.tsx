import { useMemo, useState } from 'react';
import { CLOCK, LOCALE, filterWords, hasOutcome, inr, maxLabel, minLabel, pct, rateText, series, timeOf, type FilterKey, type Scope } from '../data/query';
import { comparePeriods, lower, periodDrivers, type Period, type PeriodComparison, type PeriodSide, type PeriodUnit, type Sides, type Driver } from '../data/periods';
import { segmentPair, segmentSides, type CompareDim } from '../data/scoped';
import type { Transaction } from '../data/types';
import { BrandName, Icon } from '../components/Icons';
import { DataTable, Empty, HatchBar, TrendRows } from './primitives';
import { smoothRate, StatusPill, SUCCESS_TARGET, type W } from './shared';
import { extraRows, useGrow } from './space';

/**
 * Two periods side by side ("today vs yesterday"), like for like: the running period against the same span of the
 * other one. Every rate is over payments with an outcome; the counts behind it are always shown, and the payments
 * themselves are one click away. With nothing settled on one side there is no difference, and none is printed.
 */

const HOUR = 3_600_000;
/** "+1.2 pts", "−0.4 pts", and "0.0 pts" when it rounds to nothing (never "−0.0"). */
const pts = (v: number) => (Math.abs(v) < 0.05 ? '0.0 pts' : `${v > 0 ? '+' : '−'}${Math.abs(v).toFixed(1)} pts`);
const n = (v: number) => v.toLocaleString('en-IN');

function useComparison(db: Parameters<W>[0]['db'], scope: Scope, pair: [Period, Period] | undefined): PeriodComparison | undefined {
  return useMemo(() => (pair ? comparePeriods(db, scope, pair) : undefined), [db, scope, pair]);
}

/** The filters both periods share: "Saffron Kitchen · Card · Meridian Bank". */
function filtersOf(s: Scope): string {
  const out = (['merchants', 'methods', 'gateways', 'banks', 'regions'] as FilterKey[]).flatMap((k) => s.exclude?.[k] ? [filterWords(s, k)!] : ((s[k] as string[] | undefined) ?? []).map((v) => filterWords({ [k]: [v] }, k)!));
  if (s.minAmount !== undefined) out.push(minLabel(s));
  if (s.maxAmount !== undefined) out.push(maxLabel(s));
  return out.length ? out.join(' · ') : 'All payments';
}

/** Why the finished period stops where it does: "Yesterday is counted up to 15:30, the time it is now." */
function cutNote(c: PeriodComparison): string | undefined {
  const cut = [c.a, c.b].find((x) => x.cut), run = [c.a, c.b].find((x) => x.current);
  if (!cut || !run) return undefined;
  // The point reached, in the period's own terms: 15:30 in a day, Sat 15:30 in a week, 5 Dec 15:30 in a month.
  const reached = (ts: number) => (cut.period.unit === 'day' ? timeOf(ts) : new Date(ts).toLocaleString(LOCALE, { weekday: cut.period.unit === 'week' ? 'short' : undefined, day: cut.period.unit === 'week' ? undefined : 'numeric', month: cut.period.unit === 'week' ? undefined : 'short', ...CLOCK }));
  if (cut.parts) {
    const runOf = lower(cut.label).replace(/^the (previous )?/, '');
    return cut.period.unit === 'day' ? `Each of the ${runOf} is counted up to ${reached(run.to)}, the point ${lower(run.label)} has reached, so both cover the same hours.`
      : `Each of the ${runOf} is counted up to the point ${lower(run.label)} has reached (${reached(run.to)}), so both cover the same span.`;
  }
  const at = reached(cut.to);
  return `${cut.label} is counted up to ${at}, the point ${lower(run.label)} has reached, so both cover the same ${cut.period.unit === 'day' ? 'hours' : 'span'}.`;
}

const KEY: Record<CompareDim, FilterKey> = { method: 'methods', merchant: 'merchants', gateway: 'gateways', region: 'regions', bank: 'banks' };

export const periodCompare: W = ({ db, scope, entities, variant, openRecord }) => {
  const c = useComparison(db, scope, entities.periods);
  const [open, setOpen] = useState<'a' | 'b' | null>(null);
  // "UPI vs card … today vs yesterday": each value's own two periods, like for like.
  const split = entities.split;
  const byValue = useMemo(() => (split && entities.periods ? split.values.map((v) => ({ v, c: comparePeriods(db, { ...scope, [KEY[split.dim]]: [v] }, entities.periods!) })) : []), [db, scope, split, entities.periods]);
  if (!c) return <Empty>Name two periods to compare, such as “today vs yesterday”.</Empty>;
  const { a, b, diff, ci } = c;
  const level = diff !== null && (Math.abs(diff) < 0.05 || rateText(a.s.successRate) === rateText(b.s.successRate));
  const none = [a, b].filter((x) => x.s.successRate === null);
  const headline = diff === null
    ? <>No difference to report: {none.length === 2 ? 'neither period has' : <>{lower(none[0].label)} has</>} no settled payments</>
    : level ? <>{a.label} and {lower(b.label)} are level at <span className="num">{rateText(a.s.successRate)}</span></>
      : <>{a.label} is <span className="num">{Math.abs(diff).toFixed(1)}</span> percentage points {diff < 0 ? 'below' : 'above'} {lower(b.label)}</>;
  const note = cutNote(c);
  const side = open === 'a' ? a : open === 'b' ? b : undefined;
  const tile = (x: PeriodSide, k: 'a' | 'b') => (
    <div key={k} className={`compare-tile ${x.s.successRate === null ? 'empty' : ''}`}>
      <div className="period-head"><strong>{x.label}</strong><span className="muted small num">{x.range}</span></div>
      <div className="compare-rate num">{rateText(x.s.successRate)}</div>
      <div className="act-row">
        <span className="muted small num act-text">{x.s.settled ? `${n(x.s.succeeded)} of ${n(x.s.settled)} settled payments went through` : 'No settled payments'}</span>
        {x.s.settled > 0 && (
          <button type="button" className={`btn ghost sm act ${open === k ? 'on' : ''}`} aria-pressed={open === k} onClick={() => setOpen(open === k ? null : k)}
            aria-label={`${open === k ? 'Hide' : 'Show'} the ${n(x.s.settled)} payments behind ${lower(x.label)}'s ${rateText(x.s.successRate)}`}>
            Payments <Icon name={open === k ? 'caretUp' : 'caretDown'} size={12} />
          </button>
        )}
      </div>
      {variant !== 'text' && x.s.successRate !== null && <HatchBar value={x.s.successRate} marker={SUCCESS_TARGET} caption="" label={`${x.label} success rate ${pct(x.s.successRate)} against the ${pct(SUCCESS_TARGET, 0)} target`} />}
    </div>
  );
  return (
    <div className="stack">
      <div className="compare-answer">
        <div className="eyebrow muted">Success rate · {filtersOf(scope)}</div>
        <div className="compare-headline">{headline}</div>
        {diff !== null && ci !== null && !level && (
          <div className={`compare-verdict ${Math.abs(diff) > ci ? 'real' : 'noise'}`}>
            <Icon name={Math.abs(diff) > ci ? 'check' : 'info'} size={13} />
            {Math.abs(diff) > ci ? <>A real change: larger than the ±{ci.toFixed(1)} pt margin at 95% confidence.</> : <>Within normal variation (±{ci.toFixed(1)} pts at 95%) — not a meaningful change yet.</>}
          </div>
        )}
        {(note || c.dataFrom) && <p className="small muted period-note">{note}{note && c.dataFrom ? ' ' : ''}{c.dataFrom ? `Payments are on record from ${new Date(c.dataFrom).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' })}.` : ''}</p>}
      </div>
      <div className="compare-tiles" style={{ '--n': 2 } as React.CSSProperties}>{tile(a, 'a')}{tile(b, 'b')}</div>
      {byValue.length > 0 && (
        <DataTable caption={`Success rate by ${split!.dim}, ${lower(a.label)} and ${lower(b.label)}`} columns={[`By ${split!.dim}`, a.label, b.label, 'Change']}
          rows={byValue.map(({ v, c: x }) => [
            <BrandName name={v} />,
            <span className="num">{x.a.s.settled ? `${rateText(x.a.s.successRate)} · ${n(x.a.s.settled)}` : '—'}</span>,
            <span className="num">{x.b.s.settled ? `${rateText(x.b.s.successRate)} · ${n(x.b.s.settled)}` : '—'}</span>,
            x.diff === null || x.ci === null ? <span className="muted">—</span>
              : <span className="num" title={`±${x.ci.toFixed(1)} pts at 95% confidence`}>{pts(x.diff)} <span className={`small ${Math.abs(x.diff) > x.ci ? '' : 'muted'}`}>{Math.abs(x.diff) > x.ci ? 'real change' : 'normal variation'}</span></span>,
          ])} />
      )}
      {side ? <Behind side={side} compact={variant === 'compact'} openRecord={openRecord} onClose={() => setOpen(null)} />
        : <DataTable columns={['', per(a), per(b), ...(variant === 'compact' ? [] : ['Change'])]} rows={([
          ['Payments', n(avg(a, a.s.count)), n(avg(b, b.s.count)), change(avg(a, a.s.count), avg(b, b.s.count))],
          ['Failed', n(avg(a, a.s.failed)), n(avg(b, b.s.failed)), change(avg(a, a.s.failed), avg(b, b.s.failed))],
          ['Pending (not counted)', n(avg(a, a.s.count - a.s.settled)), n(avg(b, b.s.count - b.s.settled)), change(avg(a, a.s.count - a.s.settled), avg(b, b.s.count - b.s.settled))],
          ['Revenue', inr(avg(a, a.s.revenue)), inr(avg(b, b.s.revenue)), change(avg(a, a.s.revenue), avg(b, b.s.revenue))],
          ['Avg latency', a.s.count ? `${Math.round(a.s.avgLatency)} ms` : '—', b.s.count ? `${Math.round(b.s.avgLatency)} ms` : '—', a.s.count && b.s.count ? signed(Math.round(a.s.avgLatency - b.s.avgLatency), ' ms') : '—'],
        ] as React.ReactNode[][]).map((r) => (variant === 'compact' ? r.slice(0, 3) : r))} />}
    </div>
  );
};

/** A run of several days (weeks…) is set against one by its average: "Previous 5 days, a day". */
const avg = (x: PeriodSide, v: number) => Math.round(v / (x.starts?.length ?? 1));
const per = (x: PeriodSide) => (x.starts ? `${x.label}, a ${x.period.unit}` : x.label);

/** "+12%", "−3%", or "—" when there is nothing to change from. */
const change = (x: number, y: number) => (y ? signed(Math.round(((x - y) / y) * 100), '%') : '—');
/** "+12%", "−3 ms", and a plain "0%" when it rounds to nothing (never "−0%"). */
const signed = (v: number, unit: string) => (v === 0 ? `0${unit}` : `${v > 0 ? '+' : '−'}${Math.abs(v)}${unit}`);

/** The payments behind one period's figure: the settled ones, failed first; each opens its record. */
function Behind({ side, compact, openRecord, onClose }: { side: PeriodSide; compact: boolean; openRecord: Parameters<W>[0]['openRecord']; onClose: () => void }) {
  const list = useMemo(() => {
    const settled = side.tx.filter(hasOutcome);
    return [...settled.filter((t) => t.status === 'failed'), ...settled.filter((t) => t.status !== 'failed')];
  }, [side]);
  const pending = side.s.count - side.s.settled;
  return (
    <div className="stack-sm period-behind">
      <div className="act-row">
        <span className="small act-text"><strong>{side.label}</strong> · the {n(list.length)} settled payments behind {rateText(side.s.successRate)}, failed first{pending ? ` · ${n(pending)} pending ones have no outcome yet and aren't counted` : ''}</span>
        <button type="button" className="btn ghost sm act" onClick={onClose}>Close</button>
      </div>
      <DataTable maxRows={6} caption={`Payments behind ${side.label}`} onRow={(i) => openRecord({ kind: 'tx', id: list[i].id })} rowLabel={(i) => `Open payment ${list[i].id}`}
        columns={compact ? ['Time', 'Amount', 'Status'] : ['Time', 'ID', 'Method', 'Bank', 'Amount', 'Status']}
        rows={list.map((t: Transaction) => compact ? [stamp(t.ts, side), inr(t.amount), <StatusPill s={t.status} />]
          : [stamp(t.ts, side), <code>{t.id}</code>, <BrandName name={t.method} />, t.bank, inr(t.amount), <StatusPill s={t.status} />])} />
    </div>
  );
}
const stamp = (ts: number, side: PeriodSide) => (side.period.unit === 'day' && !side.starts ? timeOf(ts) : `${new Date(ts).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' })}, ${timeOf(ts)}`);

/** Bucket size for each kind of period: hours of a day, quarter-days of a week, days of a month… */
const STEP: Record<PeriodUnit, number> = { day: HOUR, week: 6 * HOUR, month: 24 * HOUR, quarter: 7 * 24 * HOUR, year: 30 * 24 * HOUR };
const STEP_WORD: Record<PeriodUnit, string> = { day: 'hours', week: 'quarter-days', month: 'days', quarter: 'weeks', year: 'months' };

/** Both periods on one scale, from the start of each: is the change one bad hour, or all day? */
export const periodTrend: W = ({ db, scope, entities }) => {
  const c = useComparison(db, scope, entities.periods);
  if (!c) return <Empty>Name two periods to compare.</Empty>;
  const unit = c.a.period.unit;
  if (c.b.period.unit !== unit) return <Empty>Drawn for two periods of the same kind, such as two days or two weeks.</Empty>;
  const size = STEP[unit];
  // A run ("the previous 5 days") is laid over one of its units: hour by hour, all five days together.
  const unitSpan = (x: PeriodSide) => (x.parts ? x.parts[0][1] - x.parts[0][0] : x.starts ? (x.starts[1] ?? x.to + 1) - x.starts[0] : x.to - x.from);
  const span = Math.max(unitSpan(c.a), unitSpan(c.b));
  const count = Math.max(2, Math.ceil(span / size));
  const fold = (x: PeriodSide): Transaction[] => (x.starts ? x.tx.map((t) => {
    const st = x.starts!.reduce((a, b) => (b <= t.ts ? b : a), x.starts![0]);
    return { ...t, ts: x.from + (t.ts - st) };
  }) : x.tx);
  const rows = [c.a, c.b].map((x) => {
    const s = series(fold(x), x.from, x.from + count * size, count);
    const has = s.map((b) => b.settled > 0);
    const raw = smoothRate(s);
    let last = raw.find((_, i) => has[i]) ?? 1;
    return { x, has, rate: raw.map((v, i) => (has[i] ? (last = v) : last)) };
  }).filter((r) => r.x.s.settled > 0);
  if (!rows.length) return <Empty>No settled payments in either period.</Empty>;
  const at = (i: number) => {
    const from = new Date(c.a.from + i * size), to = new Date(c.a.from + (i + 1) * size);
    if (unit === 'day') return `${timeOf(+from)}–${timeOf(+to)}`;
    if (unit === 'week') return `${from.toLocaleDateString(LOCALE, { weekday: 'short' })} ${timeOf(+from)}–${timeOf(+to)}`;
    return `${unit === 'month' ? 'Day' : unit === 'quarter' ? 'Week' : 'Month'} ${i + 1}`;
  };
  const ticks = Array.from({ length: count }, (_, i) => at(i));
  const lo = Math.min(0.8, ...rows.flatMap((r) => r.rate)) - 0.02;
  const both = ticks.map((_, i) => rows.length === 2 && rows.every((r) => r.has[i]));
  const ahead = (k: number) => both.filter((ok, i) => ok && rows[k].rate[i] > rows[1 - k].rate[i]).length;
  const m = both.filter(Boolean).length;
  return (
    <TrendRows domain={[lo, 1]} ticks={ticks} format={(v) => rateText(v)} axis={[ticks[0].split('–')[0], `${Math.round(lo * 100)}–100 %`, ticks[count - 1].split('–').pop()!]} rows={rows.map((r, k) => {
      const low = r.rate.reduce((mi, v, i) => (v < r.rate[mi] ? i : mi), 0);
      return {
        key: r.x.label, name: <strong>{r.x.label}{r.x.starts ? <span className="muted small"> · each {unit} overlaid</span> : null}</strong>, values: r.rate,
        label: `${r.x.label}: success rate from the start of the period, lowest ${rateText(r.rate[low])} at ${ticks[low]}`,
        value: `low ${rateText(r.rate[low])}`, sub: rows.length === 2 ? `ahead in ${ahead(k)} of ${m} ${STEP_WORD[unit]}` : `at ${ticks[low]}`,
      };
    })} />
  );
};

const DIMS: [CompareDim, string, keyof Scope][] = [['gateway', 'gateway', 'gateways'], ['bank', 'bank', 'banks'], ['method', 'method', 'methods'], ['region', 'region', 'regions'], ['merchant', 'merchant', 'merchants']];

/**
 * Where the difference comes from, split every way at once (gateway, bank, method, region, merchant): each split's
 * rows add up to the change, so the split with one dominant row names the cause. Splits grow into spare height.
 */
export const periodDriversW: W = ({ db, scope, entities, variant }) => {
  const c = useComparison(db, scope, entities.periods);
  // A filter pinned to one value explains everything and nothing: it is not offered as a split. Values already set
  // side by side in the comparison ("UPI vs card") are not split again here.
  const dims = DIMS.filter(([d, , k]) => (scope[k] as string[] | undefined)?.length !== 1 && d !== entities.split?.dim);
  if (!c) return <Empty>Name two periods to compare.</Empty>;
  if (c.diff === null) {
    const none = [c.a, c.b].filter((x) => x.s.successRate === null).map((x) => lower(x.label));
    return <Empty>No change to explain: {none.join(' and ')} {none.length > 1 ? 'have' : 'has'} no settled payments.</Empty>;
  }
  return <DriverSplits c={c} diff={c.diff} dims={dims.map(([d, word]) => [d, word])} labels={[c.a.label, lower(c.b.label)]} gap="change" variant={variant} />;
};

/**
 * What explains the gap between two segments ("is Kestrel healthier than Aurora?", the worst and the best
 * merchants): the same splits as between two periods, plus error codes, each adding up to the gap. The values
 * compared are not split again, nor is a filter pinned to one value.
 */
export const segmentDriversW: W = ({ db, scope, entities, variant }) => {
  const cmp = entities.compare;
  const c = useMemo(() => { const pair = segmentPair(db, scope, cmp); return pair && cmp ? segmentSides(db, scope, cmp.dim, pair) : undefined; }, [db, scope, cmp]);
  if (!c || !cmp) return <Empty>Shows once two values are compared.</Empty>;
  if (c.diff === null) {
    const none = [c.a, c.b].filter((x) => x.s.successRate === null).map((x) => x.label);
    return <Empty>No gap to explain: {none.join(' and ')} {none.length > 1 ? 'have' : 'has'} no settled payments.</Empty>;
  }
  const dims: [CompareDim | 'errorCode', string][] = [['errorCode', 'error code'],
    ...DIMS.filter(([d, , k]) => d !== cmp.dim && (scope[k] as string[] | undefined)?.length !== 1).map(([d, word]): [CompareDim, string] => [d, word])];
  return <DriverSplits c={c} diff={c.diff} dims={dims} labels={[c.a.label, c.b.label]} gap="gap" variant={variant} />;
};

function DriverSplits({ c, diff, dims, labels, gap, variant }: {
  c: Sides; diff: number; dims: [CompareDim | 'errorCode', string][]; labels: [string, string]; gap: 'change' | 'gap'; variant: Parameters<W>[0]['variant'];
}) {
  const grow = useGrow();
  // Splits opened to every row ("Show 4 more").
  const [open, setOpen] = useState<string[]>([]);
  const splits = useMemo(() => dims.map(([d, word]) => ({ d, word, rows: periodDrivers(c, d) })).filter((x) => x.rows.length), [c, dims.map(([d]) => d).join()]);
  if (!splits.length) return <Empty>No settled payments to split.</Empty>;
  // The split whose largest row in the difference's own direction leads (a row that offsets it explains nothing);
  // with no difference, the largest shift either way.
  const dir = Math.abs(diff) < 0.05 ? 0 : Math.sign(diff);
  const lead = (rows: Driver[]) => rows.reduce((a, r) => ((dir ? r.effect * dir : Math.abs(r.effect)) > (dir ? a.effect * dir : Math.abs(a.effect)) ? r : a));
  const ranked = [...splits].sort((x, y) => (dir ? lead(y.rows).effect * dir - lead(x.rows).effect * dir : Math.abs(lead(y.rows).effect) - Math.abs(lead(x.rows).effect)));
  const top = lead(ranked[0].rows);
  const rest = diff - top.effect;
  const per = Math.max(3, Math.min(8, (variant === 'compact' ? 3 : 4) + extraRows(grow / Math.ceil(ranked.length / 2), 34)));
  const rate = (x: { failed: number; settled: number }) => (x.settled ? `${pct(1 - x.failed / x.settled)} · ${n(x.settled)}` : '—');
  const name = (d: string, v: string) => (d === 'errorCode' ? <code>{v}</code> : <BrandName name={v} />);
  const between = gap === 'gap' ? ` between ${labels[0]} and ${labels[1]}` : '';
  return (
    <div className="stack">
      <div className="compare-sub">
        {Math.abs(diff) < 0.05
          ? <>The rate is level; the largest {gap === 'gap' ? 'difference' : 'shift'} is <strong>{name(ranked[0].d, top.value)}</strong> at <span className="num">{pts(top.effect)}</span>.</>
          : Math.abs(top.effect) > Math.abs(diff) && Math.abs(rest) >= Math.max(0.1, Math.abs(diff) / 10)
            // More than all of it, and the rest pull back by a real amount: say so.
            ? <><strong>{name(ranked[0].d, top.value)}</strong> accounts for <span className="num">{pts(top.effect)}</span> and the rest offset <span className="num">{pts(rest)}</span>, leaving a {gap} of <span className="num">{pts(diff)}</span> in success rate{between}.</>
            : <><strong>{name(ranked[0].d, top.value)}</strong> accounts for <span className="num">{pts(top.effect)}</span> of the <span className="num">{pts(diff)}</span> {gap} in success rate{between}.</>}
      </div>
      <div className="period-splits" data-grow>
        {ranked.map(({ d, word, rows }) => {
          // One row left over is shown, never folded; more are folded into one line with their total share, and open.
          const all = open.includes(d) || rows.length <= per + 1;
          const shown = all ? rows : rows.slice(0, per), rest = rows.slice(shown.length);
          const toggle = () => setOpen(open.includes(d) ? open.filter((x) => x !== d) : [...open, d]);
          const cell = d === 'errorCode' ? (x: { failed: number }) => (x.failed ? `${n(x.failed)} failed` : '—') : rate;
          return (
            <section key={d} className="period-split" aria-label={`The ${gap} by ${word}`}>
              <h4>By {word}</h4>
              <DataTable columns={['', labels[0][0].toUpperCase() + labels[0].slice(1), labels[1][0].toUpperCase() + labels[1].slice(1), 'Share']} rowClass={(i) => (shown[i] === top ? 'row-mark' : undefined)}
                caption={`${labels[0]} and ${labels[1]} by ${word}: ${d === 'errorCode' ? 'failed payments' : 'success rate, settled payments'}, and each one's share of the ${gap}`}
                rows={[...shown.map((r) => [name(d, r.value), cell(r.a), cell(r.b), <span className="num">{pts(r.effect)}</span>]),
                  ...(rest.length ? [[<button type="button" className="table-more" aria-expanded={false} onClick={toggle}>Show {rest.length} more <Icon name="caretDown" size={12} /></button>, '', '', <span className="num muted" title={`The ${rest.length} rows not shown, together`}>{pts(rest.reduce((s, r) => s + r.effect, 0))}</span>]] : [])]} />
              {open.includes(d) && <button type="button" className="table-more" aria-expanded onClick={toggle}>Show fewer <Icon name="caretUp" size={12} /></button>}
            </section>
          );
        })}
      </div>
      <p className="small muted">Each cell: success rate · settled payments{dims.some(([d]) => d === 'errorCode') ? ' (by error code: failed payments)' : ''}. Share: a row's failures as a share of all settled payments {gap === 'gap' ? 'on each side' : 'in each period'}, so each split adds up to the {pts(diff)} {gap}.</p>
    </div>
  );
}
