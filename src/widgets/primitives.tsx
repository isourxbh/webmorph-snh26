import { useEffect, useId, useRef, useState, type CSSProperties, type HTMLAttributes, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { BrandMark, BrandName, Icon } from '../components/Icons';
import { healthColor } from './palette';
import { extraRows, useGrow, useScale } from './space';

export type Tone = 'neutral' | 'good' | 'bad' | 'warn' | 'accent';

const pctText = (v: number, d = 1) => `${(v * 100).toFixed(d)}%`;

// ---------------------------------------------------------------- tooltip

export interface TipRow { label: string; value: string; color?: string }

/** One tooltip style for every chart: heading + swatch rows, values right-aligned in tabular figures. */
function VizTip({ head, note, rows, style }: { head: ReactNode; note?: string; rows: TipRow[]; style: CSSProperties }) {
  return (
    <div className="viz-tip" style={style} role="status">
      <div className="viz-tip-head">{head}</div>
      {note && <div className="viz-tip-note">{note}</div>}
      {rows.map((r) => (
        <div key={r.label} className="viz-tip-row">
          {r.color ? <span className="viz-swatch" style={{ background: r.color }} /> : <span className="viz-swatch blank" />}
          <span className="viz-tip-label">{r.label}</span>
          <span className="viz-tip-value num">{r.value}</span>
        </div>
      ))}
    </div>
  );
}

/** Places a tooltip beside an anchor point, flipping to the other side near the right edge. */
function besides(x: number, y: number, width: number, gap = 14, tipW = 200): CSSProperties {
  return x + gap + tipW > width && x - gap - tipW > -12
    ? { right: width - x + gap, top: y }
    : { left: Math.max(-8, x + gap), top: y };
}

// ---------------------------------------------------------------- KPIs

export function TrendPill({ delta, invert = false }: { delta: number; invert?: boolean }) {
  const flat = Math.abs(delta) < 0.0005;
  const tone = flat ? 'neutral' : (delta > 0) !== invert ? 'good' : 'bad';
  if (flat) return <span className="trend-pill tone-neutral" aria-label="flat vs previous period"><Icon name="arrowRight" size={12} /><span className="num">0.0%</span></span>;
  return (
    <span className={`trend-pill tone-${tone}`} aria-label={`${delta >= 0 ? 'up' : 'down'} ${Math.abs(delta * 100).toFixed(1)} percent vs previous period`}>
      <Icon name={delta >= 0 ? 'trendUp' : 'trendDown'} size={12} />
      <span className="num">{delta >= 0 ? '+' : '−'}{Math.abs(delta * 100).toFixed(1)}%</span>
    </span>
  );
}

/** A KPI's hatched progress bar: fill 0..1, an optional marker (target or previous period) and a caption. */
export interface KpiProgress { value: number; marker?: number; caption: string; warn?: boolean; label: string }

export function Kpi({ label, value, sub, delta, tone = 'neutral', invert = false, progress, spark, answer }: {
  label: string; value: string; sub?: string; delta?: number; tone?: Tone; invert?: boolean; progress?: KpiProgress;
  /** Trend over the window. Takes no space by default; fills the card when its row gives it spare height. */
  spark?: { values: number[]; label: string };
  /** This figure answers the question asked ("how many open disputes"). */
  answer?: boolean;
}) {
  return (
    <div className={`kpi tone-${tone}${answer ? ' is-answer' : ''}`}>
      <div className="kpi-label">{label}{answer && <span className="lead-tag">Answer</span>}</div>
      <div className="kpi-top">
        <div className="kpi-value num">{value}</div>
        {delta !== undefined && <TrendPill delta={delta} invert={invert} />}
      </div>
      {progress && <HatchBar {...progress} />}
      {(sub || delta !== undefined || progress) && (
        <div className="kpi-sub">
          {progress && <span className="num">{progress.caption}</span>}
          {sub && <span className="num">{sub}</span>}
          {delta !== undefined && !progress && <span className="vs">vs previous period</span>}
        </div>
      )}
      {spark && <Sparkline values={spark.values} label={spark.label} />}
    </div>
  );
}

/**
 * A small area trend with no axes. It has no height of its own: when its card is evened out with a taller
 * neighbour it grows into the spare space (and hides when that space is too small to read).
 */
export function Sparkline({ values, label, color = 'var(--accent-fill)', always, domain }: {
  values: number[]; label: string; color?: string; always?: boolean;
  /** Fixed value range (e.g. 80–100 % for success rates, so healthy lines sit calmly near the top). */
  domain?: [number, number];
}) {
  const gid = useId().replace(/:/g, '');
  if (values.length < 2) return null;
  const W = 300, H = 60;
  const lo = domain ? domain[0] : 0;
  const max = domain ? domain[1] - domain[0] || 1 : Math.max(...values) * 1.1 || 1;
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * W).toFixed(1)},${(H - ((v - lo) / max) * (H - 4)).toFixed(1)}`);
  return (
    <div className={`sparkline ${always ? 'always' : ''}`} data-fill role="img" aria-label={label} style={{ '--series': color } as CSSProperties}>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden>
        <defs><linearGradient id={gid} x1="0" x2="0" y1="0" y2="1"><stop offset="0" className="chart-stop" stopOpacity="0.3" /><stop offset="1" className="chart-stop" stopOpacity="0" /></linearGradient></defs>
        <path d={`M${pts.join(' L')} L${W},${H} L0,${H} Z`} fill={`url(#${gid})`} />
        <path d={`M${pts.join(' L')}`} className="line" vectorEffect="non-scaling-stroke" />
      </svg>
    </div>
  );
}

/**
 * A sparkline you can read: pointing at it marks the moment on the line (a dashed cursor and a dot). The value
 * and time are printed by the parent below the line, never over it, so a parent can keep several lines on the
 * same moment and print the time once.
 */
export function ReadableSpark({ values, domain, label, color, at, onAt }: {
  values: number[]; domain?: [number, number]; label: string; color?: string; at: number | null; onAt: (i: number | null) => void;
}) {
  const n = values.length;
  if (n < 2) return null;
  const [lo, hi] = domain ?? [0, Math.max(...values) * 1.1 || 1];
  const pick = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    onAt(Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left) / r.width) * (n - 1)))));
  };
  return (
    <div className="read-spark" onPointerMove={pick} onPointerDown={pick} onPointerLeave={() => onAt(null)}>
      <Sparkline always values={values} domain={domain} label={label} color={color} />
      {at !== null && at < n && (
        <span className="trend-cursor" aria-hidden style={{ left: `${(at / (n - 1)) * 100}%` }}>
          <span className="trend-dot" style={{ top: `${((60 - ((values[at] - lo) / (hi - lo || 1)) * 56) / 60) * 100}%` }} />
        </span>
      )}
    </div>
  );
}

/** Diagonal-hatched progress bar (texture without noise) with an optional target / previous marker. */
export function HatchBar({ value, marker, warn, label }: KpiProgress) {
  const v = Math.max(0, Math.min(1, value));
  return (
    <div className="hatch" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v * 100)}>
      <div className="hatch-track"><div className={`hatch-fill ${warn ? 'warn' : ''}`} style={{ width: `${(v * 100).toFixed(1)}%` }} /></div>
      {marker !== undefined && <span className="hatch-marker" style={{ left: `${(Math.max(0, Math.min(1, marker)) * 100).toFixed(1)}%` }} aria-hidden />}
    </div>
  );
}

export function KpiRow({ children }: { children: ReactNode }) {
  return <div className="kpi-row">{children}</div>;
}

// ---------------------------------------------------------------- bars & rows

export interface BarItem { label: string; value: number; display?: string; tone?: Tone; color?: string; note?: string }

export function BarList({ items, max, text }: { items: BarItem[]; max?: number; text?: boolean }) {
  const m = max ?? Math.max(1, ...items.map((i) => i.value));
  if (text) return <DataTable columns={['Item', 'Value']} rows={items.map((i) => [i.label, i.display ?? String(i.value)])} />;
  return (
    <ul className="barlist">
      {items.map((i) => (
        <li key={i.label}>
          <div className="barlist-head"><span className="barlist-label">{i.label}</span><strong className="num">{i.display ?? i.value}</strong></div>
          <div className="bar" role="presentation">
            <div className={`bar-fill tone-${i.tone ?? 'accent'}`} style={{ width: `${Math.max(1.5, (i.value / m) * 100)}%`, ...(i.color ? { background: i.color } : {}) }} />
          </div>
          {i.note && <div className="muted small">{i.note}</div>}
        </li>
      ))}
    </ul>
  );
}

export interface RowFillItem { key: string; label: ReactNode; value: number; display: string; secondary?: string; color: string; onClick?: () => void; title?: string }

/** Ranked rows with a translucent proportional fill behind each one (label left, value right). */
export function RowFills({ items, header, grow }: { items: RowFillItem[]; header?: [string, string]; /** More rows are available if the step has room. */ grow?: boolean }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <div className="rowfills" {...(grow ? { 'data-grow': '' } : {})}>
      {header && <div className="rowfills-head"><span>{header[0]}</span><span>{header[1]}</span></div>}
      <ul>
        {items.map((i) => {
          const inner = (
            <>
              <span className="rowfill-bar" style={{ width: `${Math.max(3, (i.value / max) * 100)}%`, '--fill': i.color } as CSSProperties} aria-hidden />
              <span className="rowfill-label">{i.label}</span>
              {i.secondary && <span className="rowfill-secondary num">{i.secondary}</span>}
              <span className="rowfill-value num">{i.display}</span>
            </>
          );
          return (
            <li key={i.key}>
              {i.onClick ? <button type="button" className="rowfill" onClick={i.onClick} title={i.title}>{inner}</button> : <div className="rowfill">{inner}</div>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------- line chart

/**
 * SVG area chart with gridlines, gradient fill and a hover / keyboard crosshair tooltip
 * (exact bucket time + value). `text` renders an accessible table instead.
 */
export function LineChart({ values, labels, tips, format = (v) => v.toFixed(0), marker, color = 'var(--accent-fill)', height = 120, text, title }: {
  values: number[]; labels: string[]; tips?: string[]; format?: (v: number) => string; marker?: { index: number; label: string };
  color?: string; height?: number; text?: boolean; title: string;
}) {
  const gid = useId().replace(/:/g, '');
  const [hover, setHover] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const grow = useGrow(), scale = useScale();
  if (text || values.length < 2) {
    return <DataTable caption={title} columns={['Time', 'Value']} rows={values.map((v, i) => [tips?.[i] ?? labels[i], format(v)])} maxRows={12} />;
  }
  const W = 600, H = Math.round(height * scale) + grow, PX = 2, PT = 10, PB = 4;
  const peak = Math.max(...values);
  const max = peak > 0 ? peak * 1.15 : 1;
  const n = values.length;
  const x = (i: number) => PX + (i / (n - 1)) * (W - 2 * PX);
  const y = (v: number) => H - PB - (v / max) * (H - PT - PB);
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const last = values[n - 1];

  const pick = (e: PointerEvent<HTMLDivElement>) => {
    const r = ref.current!.getBoundingClientRect();
    const fx = ((e.clientX - r.left) / r.width) * W;
    setHover(Math.max(0, Math.min(n - 1, Math.round(((fx - PX) / (W - 2 * PX)) * (n - 1)))));
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowRight') { e.preventDefault(); setHover((h) => Math.min(n - 1, (h ?? n - 1) + 1)); }
    if (e.key === 'ArrowLeft') { e.preventDefault(); setHover((h) => Math.max(0, (h ?? n - 1) - 1)); }
    if (e.key === 'Escape') setHover(null);
  };
  const hx = hover !== null ? (x(hover) / W) * 100 : 0;
  const hy = hover !== null ? (y(values[hover]) / H) * 100 : 0;

  return (
    <figure className="linechart" data-grow data-fill style={{ '--series': color } as CSSProperties}>
      <div className="chart-meta">
        <span className="muted small">peak <span className="num">{format(peak)}</span></span>
        <span className="small">now <strong className="num">{format(last)}</strong></span>
      </div>
      <div
        ref={ref} className="chart-plot" style={{ '--plot-h': `${H}px` } as CSSProperties} tabIndex={0}
        role="img" aria-label={`${title}: latest ${format(last)}, peak ${format(peak)}. Use arrow keys to inspect points.`}
        onPointerMove={pick} onPointerDown={pick} onPointerLeave={() => setHover(null)} onKeyDown={onKey} onBlur={() => setHover(null)}
      >
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden>
          <defs>
            <linearGradient id={gid} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" className="chart-stop" stopOpacity="0.34" />
              <stop offset="0.7" className="chart-stop" stopOpacity="0.07" />
              <stop offset="1" className="chart-stop" stopOpacity="0" />
            </linearGradient>
          </defs>
          {[0.25, 0.5, 0.75].map((f) => <line key={f} className="gridline" x1={0} x2={W} y1={PT + (H - PT - PB) * f} y2={PT + (H - PT - PB) * f} vectorEffect="non-scaling-stroke" />)}
          <line className="baseline" x1={0} x2={W} y1={H - PB} y2={H - PB} vectorEffect="non-scaling-stroke" />
          {marker && (
            <g className="chart-marker">
              <rect x={x(marker.index)} y={0} width={W - x(marker.index)} height={H} />
              <line x1={x(marker.index)} x2={x(marker.index)} y1={0} y2={H} vectorEffect="non-scaling-stroke" />
            </g>
          )}
          <path d={`${d} L${x(n - 1)},${H - PB} L${x(0)},${H - PB} Z`} fill={`url(#${gid})`} />
          <path d={d} className="line" vectorEffect="non-scaling-stroke" />
        </svg>
        {hover !== null && (
          <>
            <div className="crosshair" style={{ left: `${hx}%` }} />
            <div className="chart-dot" style={{ left: `${hx}%`, top: `${hy}%` }} />
          </>
        )}
      </div>
      {/* The reading sits under the plot, in the axis row, so it never covers the line it reads. */}
      <figcaption className={`chart-axis ${hover !== null ? 'reading' : ''}`}>
        <span className="num">{labels[0]}</span>
        {marker && <span className="marker-label">{marker.label}</span>}
        <span className="num">{labels[n - 1]}</span>
        {hover !== null && (
          <span className="axis-read num" role="status" style={{ left: `${hx}%`, transform: `translateX(-${hx}%)` }}>
            <strong>{format(values[hover])}</strong> {tips?.[hover] ?? labels[hover]}
          </span>
        )}
      </figcaption>
    </figure>
  );
}

// ---------------------------------------------------------------- donut

export interface DonutSlice { key: string; label: string; value: number; color: string; brand?: boolean; note?: string; rows: TipRow[] }

/** Annular sector, angles in radians clockwise from 12 o'clock, centred on (0,0). */
function sector(r0: number, r1: number, a0: number, a1: number) {
  const span = Math.min(a1 - a0, Math.PI * 2 - 1e-4);
  const e = a0 + span;
  const p = (r: number, a: number) => `${(r * Math.sin(a)).toFixed(2)} ${(-r * Math.cos(a)).toFixed(2)}`;
  const large = span > Math.PI ? 1 : 0;
  return `M${p(r1, a0)} A${r1} ${r1} 0 ${large} 1 ${p(r1, e)} L${p(r0, e)} A${r0} ${r0} 0 ${large} 0 ${p(r0, a0)} Z`;
}

/**
 * Interactive donut: hovering, focusing or clicking a slice (or its legend row) pops it outward
 * with an accent ring, dims the rest, swaps the centre metric and shows an exact tooltip.
 */
export function DonutChart({ slices, title, centerValue, centerLabel, format = (v) => v.toLocaleString('en-IN'), labelHeader = 'Segment', valueHeader = 'Value', extra = [], text, size = 196 }: {
  slices: DonutSlice[]; title: string; centerValue: string; centerLabel: string; format?: (v: number) => string;
  labelHeader?: string; valueHeader?: string; /** Tooltip rows also shown as legend columns when the card is wide. */ extra?: string[];
  text?: boolean; size?: number;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const [locked, setLocked] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  const figRef = useRef<HTMLElement>(null);
  const grow = useGrow(), scale = useScale();
  const sum = slices.reduce((s, x) => s + x.value, 0) || 1;
  if (text || !slices.length) {
    return <DataTable caption={title} columns={['Segment', valueHeader, 'Share']} rows={slices.map((s) => [s.label, format(s.value), pctText(s.value / sum)])} />;
  }
  const R = 84, r = 57;
  // With room to spare, a narrow card puts the legend under the donut (CSS decides "narrow") instead of
  // squeezing it beside a bigger ring; the legend's height comes out of the spare room first.
  const tall = grow >= 220;
  const room = tall ? grow - 220 : grow;
  size = Math.round(size * scale + Math.min(room, 150) * 0.6);
  let acc = 0;
  const arcs = slices.map((s) => {
    const a0 = (acc / sum) * Math.PI * 2;
    acc += s.value;
    const a1 = (acc / sum) * Math.PI * 2;
    return { ...s, a0, a1, mid: (a0 + a1) / 2 };
  });
  const activeKey = hover ?? locked;
  const active = arcs.find((a) => a.key === activeKey);

  // The floating tooltip follows the pointer over slices; legend rows already show their numbers inline.
  const fromPointer = (e: PointerEvent) => {
    const f = figRef.current!.getBoundingClientRect();
    setAnchor({ x: e.clientX - f.left, y: e.clientY - f.top });
  };
  const enter = (key: string, e?: PointerEvent) => { setHover(key); if (e) fromPointer(e); else setAnchor(null); };
  const leave = () => { setHover(null); setAnchor(null); };
  const toggle = (key: string) => { setLocked(locked === key ? null : key); };
  const value = (a: DonutSlice, label: string) => a.rows.find((r) => r.label === label)?.value ?? '';

  return (
    <figure ref={figRef} className={`donut viz ${tall ? 'tall' : ''}`} data-grow style={{ '--ds': `${size}px`, minHeight: 220 + Math.min(room, 150) * 0.6 } as CSSProperties} aria-label={`${title}: ${arcs.map((a) => `${a.label} ${pctText(a.value / sum)}`).join(', ')}`}>
      <div className="donut-plot" style={{ width: size, height: size }} onPointerLeave={leave}>
        <svg viewBox="-100 -100 200 200" width={size} height={size} aria-hidden>
          {arcs.map((a) => {
            const on = a.key === activeKey;
            const d = sector(r, on ? R + 6 : R, a.a0, a.a1);
            const shift = on ? 3 : 0;
            return (
              <path key={a.key} d={d} className={`donut-slice ${on ? 'on' : activeKey ? 'dim' : ''}`}
                style={{ fill: a.color, transform: `translate(${(Math.sin(a.mid) * shift).toFixed(2)}px, ${(-Math.cos(a.mid) * shift).toFixed(2)}px)` }}
                onPointerEnter={(e) => enter(a.key, e)} onPointerMove={fromPointer} onClick={() => toggle(a.key)} />
            );
          })}
          {active && <path d={sector(R + 10, R + 13.5, active.a0, active.a1)} className="donut-ring" style={{ fill: active.color }} />}
        </svg>
        <div className="donut-center" aria-hidden>
          <span className={`donut-value num ${!active && centerValue.length > 6 ? 'long' : ''}`}>{active ? pctText(active.value / sum) : centerValue}</span>
          <span className="donut-label">{active ? active.label : centerLabel}</span>
        </div>
      </div>
      <div className="donut-legend">
        <div className="legend-head" aria-hidden>
          <span className="legend-label">{labelHeader}</span><span className="legend-value">{valueHeader}</span><span className="legend-share">Share</span>
          {extra.map((e) => <span key={e} className="legend-extra">{e}</span>)}
        </div>
        <ul>
          {arcs.map((a) => (
            <li key={a.key}>
              <button type="button" className={`legend-item ${a.key === activeKey ? 'on' : activeKey ? 'dim' : ''}`} aria-pressed={locked === a.key}
                onPointerEnter={() => enter(a.key)} onPointerLeave={leave} onFocus={() => enter(a.key)} onBlur={leave} onClick={() => toggle(a.key)}>
                <span className="legend-label">
                  {a.brand ? <BrandName name={a.label} size={16} /> : <><span className="viz-swatch" style={{ background: a.color }} />{a.label}</>}
                </span>
                <span className="legend-value num">{format(a.value)}</span>
                <span className="legend-share num">{pctText(a.value / sum, 0)}</span>
                {extra.map((e) => <span key={e} className="legend-extra num">{value(a, e)}</span>)}
              </button>
            </li>
          ))}
        </ul>
      </div>
      {active && anchor && figRef.current && (
        <VizTip head={<><span className="viz-swatch" style={{ background: active.color }} />{active.label}</>} note={active.note} rows={active.rows}
          style={{ ...besides(anchor.x, anchor.y, figRef.current.clientWidth), transform: anchor.y > 120 ? 'translateY(calc(-100% - 12px))' : 'translateY(16px)' }} />
      )}
    </figure>
  );
}

// ---------------------------------------------------------------- vertical bars

export interface ColumnItem { key: string; label: string; value: number; display: string; color: string; head?: string; note?: string; brand?: boolean; rows: TipRow[]; /** Click / Enter opens this (e.g. the merchant's health). */ open?: { run: () => void; label: string } }

/** Thick rounded-top columns with value labels on the caps and a rich hover / focus tooltip. */
export function VerticalBarChart({ items, title, valueHeader = 'Value', text, height = 220 }: {
  items: ColumnItem[]; title: string; valueHeader?: string; text?: boolean; height?: number;
}) {
  const [hover, setHover] = useState<{ key: string; x: number; y: number; w: number } | null>(null);
  const plotRef = useRef<HTMLDivElement>(null);
  height = Math.round(height * useScale()) + useGrow();
  if (text || !items.length) return <DataTable caption={title} columns={['Segment', valueHeader]} rows={items.map((i) => [i.label, i.display])} />;
  const max = Math.max(...items.map((i) => i.value)) || 1;
  const show = (key: string, el: HTMLElement) => {
    const p = plotRef.current!.getBoundingClientRect();
    const bar = el.querySelector('.vbar-bar')!.getBoundingClientRect();
    setHover({ key, x: bar.left - p.left + bar.width / 2, y: bar.top - p.top, w: bar.width });
  };
  const item = hover && items.find((i) => i.key === hover.key);
  const plotW = plotRef.current?.clientWidth ?? 0;
  return (
    <figure className="vbar viz" data-grow data-fill aria-label={`${title}: ${items.map((i) => `${i.label} ${i.display}`).join(', ')}`}>
      <div ref={plotRef} className="vbar-plot" style={{ '--plot-h': `${height}px` } as CSSProperties} onPointerLeave={() => setHover(null)}>
        <div className="vbar-grid" aria-hidden><span /><span /><span /><span /></div>
        {items.map((i) => {
          const h = Math.max(1.5, (i.value / max) * 100);
          return (
            <div key={i.key} className={`vbar-col ${hover ? (hover.key === i.key ? 'on' : 'dim') : ''} ${i.open ? 'opens' : ''}`} tabIndex={0} role={i.open ? 'button' : 'img'}
              aria-label={`${i.head ?? i.label}: ${i.display || `no ${valueHeader.toLowerCase()}`}${i.open ? `. ${i.open.label}` : ''}`} onPointerEnter={(e) => show(i.key, e.currentTarget)} onFocus={(e) => show(i.key, e.currentTarget)} onBlur={() => setHover(null)}
              {...(i.open ? { onClick: i.open.run, onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); i.open!.run(); } } } : {})}>
              <span className="vbar-value num" style={{ bottom: `calc(${h}% + 5px)` }}>{i.display}</span>
              <span className="vbar-bar" style={{ height: `${h}%`, background: i.color }} />
            </div>
          );
        })}
        {item && hover && (
          <VizTip head={<><span className="viz-swatch" style={{ background: item.color }} />{item.head ?? item.label}</>} note={item.note} rows={item.rows}
            style={columnTip(hover, plotW, height)} />
        )}
      </div>
      <div className="vbar-labels" aria-hidden>
        {items.map((i) => <span key={i.key}>{i.brand && <BrandMark name={i.label} size={14} />}<span>{i.label}</span></span>)}
      </div>
    </figure>
  );
}

/** Tooltip beside the hovered column: right of the bar when it fits, otherwise left of it. */
function columnTip(h: { x: number; y: number; w: number }, plotW: number, plotH: number): CSSProperties {
  const top = Math.max(0, Math.min(h.y - 8, plotH - 96));
  const right = h.x + h.w / 2 + 8, left = h.x - h.w / 2 - 8;
  return right + 210 <= plotW || left < 210 ? { left: right, top } : { right: plotW - left, top };
}

// ---------------------------------------------------------------- radial gauge

/** Arc gauge in accent tones by health (quiet when healthy, vivid when failing) with a tabular value in the middle. */
export function RadialGauge({ value, size = 72, sweep = 270, thickness = 9, display, label, color }: {
  value: number; size?: number; sweep?: 270 | 180; thickness?: number; display: string; label?: string; color?: string;
}) {
  const v = Math.max(0, Math.min(1, value));
  const R = 50 - thickness / 2 - 1;
  const pt = (deg: number) => `${(50 + R * Math.sin((deg * Math.PI) / 180)).toFixed(2)} ${(50 - R * Math.cos((deg * Math.PI) / 180)).toFixed(2)}`;
  const d = `M${pt(-sweep / 2)} A${R} ${R} 0 ${sweep > 180 ? 1 : 0} 1 ${pt(sweep / 2)}`;
  const vbH = sweep === 180 ? 50 + thickness / 2 + 1 : 100;
  return (
    <div className={`gauge sweep-${sweep}`} role="img" aria-label={`${label ?? 'Value'} ${display}`}
      style={{ width: size, height: (size * vbH) / 100, '--g': color ?? healthColor(value), '--gs': `${size}px` } as CSSProperties}>
      <svg viewBox={`0 0 100 ${vbH}`} width={size} height={(size * vbH) / 100} aria-hidden>
        <path d={d} className="gauge-track" strokeWidth={thickness} pathLength={100} />
        <path d={d} className="gauge-fill" strokeWidth={thickness} pathLength={100} strokeDasharray={`${(v * 100).toFixed(2)} 100`} />
      </svg>
      <div className="gauge-center" aria-hidden>
        <span className="gauge-value num">{display}</span>
        {label && <span className="gauge-label">{label}</span>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- tables & bits

/**
 * The box around a table. On a narrow screen it scrolls sideways; while it does, it is a named, focusable region so
 * keyboard users can reach the hidden columns with the arrow keys (named after the card's heading).
 */
export function TableWrap({ children, ...rest }: HTMLAttributes<HTMLDivElement>) {
  const ref = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState<{ label?: string } | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const check = () => setScroll((cur) => {
      if (el.scrollWidth <= el.clientWidth + 1) return null;
      const label = el.closest('[data-wid]')?.querySelector('h3[id]')?.id;
      return cur && cur.label === label ? cur : { label };
    });
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={ref} className="table-wrap" {...rest}
      {...(scroll ? { tabIndex: 0, role: 'region', ...(scroll.label ? { 'aria-labelledby': scroll.label } : { 'aria-label': 'Table' }) } : {})}>
      {children}
    </div>
  );
}

export function DataTable({ columns, rows, maxRows, caption, onRow, rowLabel, rowClass }: {
  columns: string[]; rows: ReactNode[][]; maxRows?: number; caption?: string;
  /** Marks a row (e.g. the one you asked about). */ rowClass?: (i: number) => string | undefined;
  /** Opens the row's record; the first cell becomes a button so keyboard users can reach it too. */
  onRow?: (i: number) => void; rowLabel?: (i: number) => string;
}) {
  const [expanded, setExpanded] = useState(false);
  // In a short step the table fills the free space with more rows before asking you to expand.
  const grow = useGrow();
  if (maxRows) maxRows += extraRows(grow);
  const collapsible = !!maxRows && rows.length > maxRows;
  const shown = collapsible && !expanded ? rows.slice(0, maxRows) : rows;
  const hidden = collapsible ? rows.length - maxRows! : 0;
  return (
    <TableWrap {...(maxRows && rows.length > maxRows - extraRows(grow) ? { 'data-grow': '' } : {})}>
      <table>
        {caption && <caption className="sr-only">{caption}</caption>}
        <thead><tr>{columns.map((c, i) => <th key={c + i} scope="col">{c}</th>)}</tr></thead>
        <tbody>
          {shown.map((r, i) => (
            <tr key={i} onClick={onRow ? () => onRow(i) : undefined} className={[onRow ? 'clickable' : '', rowClass?.(i) ?? ''].join(' ').trim() || undefined}>
              {r.map((c, j) => (
                <td key={j}>{onRow && j === 0
                  ? <button type="button" className="row-open" aria-label={rowLabel?.(i) ?? 'Open details'} onClick={(e) => { e.stopPropagation(); onRow(i); }}>{c}</button>
                  : c}</td>
              ))}
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={columns.length} className="muted">Nothing here — all clear.</td></tr>}
        </tbody>
      </table>
      {collapsible && (
        <button type="button" className="table-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? 'Show less' : `Show all (+${hidden} more)`}
          <Icon name={expanded ? 'caretUp' : 'caretDown'} size={12} />
        </button>
      )}
    </TableWrap>
  );
}

export function Pill({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`pill tone-${tone}`}><span className="pill-dot" aria-hidden />{children}</span>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

/**
 * Nothing to add beside the step's other widgets, whose own empty state already says so ("No customers to review
 * for UPI" with Show all): the card steps aside instead of saying it again.
 */
export const Gone = () => <span className="widget-gone" hidden />;

// ---------------------------------------------------------------- trend rows (small multiples)

export interface TrendRowItem { key: string; name: ReactNode; values: number[]; label: string; value: ReactNode; sub?: ReactNode; bad?: boolean }

/**
 * Small multiples: one line per segment on one shared scale, so heights compare; name left, reading right.
 * The lines get taller when the step has spare height, so a short step fills with the same chart, not padding.
 * With `ticks` and `format`, pointing at any line (or the arrow keys) reads every row at that moment.
 */
export function TrendRows({ rows, domain, axis, ticks, format }: {
  rows: TrendRowItem[]; domain: [number, number];
  /** first label, scale, last label */ axis?: [string, string, string];
  /** One label per point ("2 Dec · 14:00–15:00") and how to print a value: enables the hover reading. */
  ticks?: string[]; format?: (v: number) => string;
}) {
  const grow = useGrow();
  const [at, setAt] = useState<number | null>(null);
  const scale = useScale();
  const h = Math.min(Math.round(180 * scale), Math.round(44 * scale) + Math.floor(grow / Math.max(1, rows.length)));
  const n = Math.max(0, ...rows.map((r) => r.values.length));
  const live = !!(ticks && format && n > 1);
  const pick = (e: PointerEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setAt(Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left) / r.width) * (n - 1)))));
  };
  const onKey = (e: KeyboardEvent<HTMLUListElement>) => {
    if (e.key === 'ArrowRight') { e.preventDefault(); setAt((i) => Math.min(n - 1, (i ?? n - 1) + 1)); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); setAt((i) => Math.max(0, (i ?? n) - 1)); }
    else if (e.key === 'Escape') setAt(null);
  };
  const [lo, hi] = domain;
  const yAt = (v: number) => ((60 - ((v - lo) / (hi - lo || 1)) * 56) / 60) * 100;
  return (
    <ul className={`trend-rows ${live ? 'readable' : ''}`} data-grow style={{ '--spark-h': `${h}px` } as CSSProperties}
      {...(live ? { tabIndex: 0, 'aria-label': 'Trend lines. Use the left and right arrow keys to read each line at one moment.', onKeyDown: onKey, onBlur: () => setAt(null) } : {})}>
      {rows.map((r) => {
        const v = at !== null ? r.values[at] : undefined;
        return (
          <li key={r.key} className="trend-row">
            <span className="trend-name">{r.name}</span>
            <div className="trend-plot" {...(live ? { onPointerMove: pick, onPointerDown: pick, onPointerLeave: () => setAt(null) } : {})}>
              <Sparkline always values={r.values} domain={domain} label={r.label} color={r.bad ? 'var(--bad)' : 'var(--t3)'} />
              {v !== undefined && (
                <span className="trend-cursor" aria-hidden style={{ left: `${(at! / (n - 1)) * 100}%` }}>
                  <span className="trend-dot" style={{ top: `${yAt(v)}%` }} />
                </span>
              )}
            </div>
            <span className="trend-now" aria-live={v !== undefined ? 'polite' : undefined}>
              {v !== undefined
                ? <><strong className="num">{format!(v)}</strong><span className="muted small num">{ticks![at!]}</span></>
                : <><strong className={`num ${r.bad ? 'tone-bad' : ''}`}>{r.value}</strong>{r.sub && <span className="muted small num">{r.sub}</span>}</>}
            </span>
          </li>
        );
      })}
      {axis && <li className="trend-row trend-axis small muted" aria-hidden><span /><span className="trend-ends num"><span>{axis[0]}</span><span>{axis[1]}</span><span>{axis[2]}</span></span><span /></li>}
    </ul>
  );
}
