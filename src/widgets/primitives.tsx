import { useId, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { Icon } from '../components/Icons';

export type Tone = 'neutral' | 'good' | 'bad' | 'warn' | 'accent';

export function Kpi({ label, value, sub, delta, tone = 'neutral', invert = false }: {
  label: string; value: string; sub?: string; delta?: number; tone?: Tone; invert?: boolean;
}) {
  const flat = delta === undefined || Math.abs(delta) < 0.005;
  const dTone = flat ? 'neutral' : (delta! > 0) !== invert ? 'good' : 'bad';
  return (
    <div className={`kpi tone-${tone}`}>
      <div className="kpi-label">{label}</div>
      <div className="kpi-value num">{value}</div>
      <div className="kpi-sub">
        {delta !== undefined && (
          <span className={`delta tone-${dTone}`} aria-label={`${delta >= 0 ? 'up' : 'down'} ${Math.abs(delta * 100).toFixed(1)} percent vs previous period`}>
            <Icon name={delta >= 0 ? 'caretUp' : 'caretDown'} size={12} />
            <span className="num">{Math.abs(delta * 100).toFixed(1)}%</span>
          </span>
        )}
        {sub && <span className="num">{sub}</span>}
        {delta !== undefined && <span className="vs">vs prev.</span>}
      </div>
    </div>
  );
}

export function KpiRow({ children }: { children: ReactNode }) {
  return <div className="kpi-row">{children}</div>;
}

export interface BarItem { label: string; value: number; display?: string; tone?: Tone; note?: string }

export function BarList({ items, max, text }: { items: BarItem[]; max?: number; text?: boolean }) {
  const m = max ?? Math.max(1, ...items.map((i) => i.value));
  if (text) return <DataTable columns={['Item', 'Value']} rows={items.map((i) => [i.label, i.display ?? String(i.value)])} />;
  return (
    <ul className="barlist">
      {items.map((i) => (
        <li key={i.label}>
          <div className="barlist-head"><span className="barlist-label">{i.label}</span><strong className="num">{i.display ?? i.value}</strong></div>
          <div className="bar" role="presentation"><div className={`bar-fill tone-${i.tone ?? 'accent'}`} style={{ width: `${Math.max(1.5, (i.value / m) * 100)}%` }} /></div>
          {i.note && <div className="muted small">{i.note}</div>}
        </li>
      ))}
    </ul>
  );
}

/**
 * SVG area chart with gridlines, gradient fill and a hover / keyboard crosshair tooltip
 * (exact bucket time + value). `text` renders an accessible table instead.
 */
export function LineChart({ values, labels, tips, format = (v) => v.toFixed(0), marker, tone = 'accent', height = 120, text, title }: {
  values: number[]; labels: string[]; tips?: string[]; format?: (v: number) => string; marker?: { index: number; label: string };
  tone?: Tone; height?: number; text?: boolean; title: string;
}) {
  const gid = useId().replace(/:/g, '');
  const [hover, setHover] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  if (text || values.length < 2) {
    return <DataTable caption={title} columns={['Time', 'Value']} rows={values.map((v, i) => [tips?.[i] ?? labels[i], format(v)])} maxRows={12} />;
  }
  const W = 600, H = height, PX = 2, PT = 10, PB = 4;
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
    <figure className={`linechart tone-${tone}`}>
      <div className="chart-meta">
        <span className="muted small">peak <span className="num">{format(peak)}</span></span>
        <span className="small">now <strong className="num">{format(last)}</strong></span>
      </div>
      <div
        ref={ref} className="chart-plot" style={{ height: H }} tabIndex={0}
        role="img" aria-label={`${title}: latest ${format(last)}, peak ${format(peak)}. Use arrow keys to inspect points.`}
        onPointerMove={pick} onPointerDown={pick} onPointerLeave={() => setHover(null)} onKeyDown={onKey} onBlur={() => setHover(null)}
      >
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden>
          <defs>
            <linearGradient id={gid} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" className="chart-stop" stopOpacity="0.32" />
              <stop offset="0.7" className="chart-stop" stopOpacity="0.06" />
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
            <div className={`chart-tip ${hx > 60 ? 'flip' : ''}`} style={{ left: `${hx}%` }} role="status">
              <div className="chart-tip-time">{tips?.[hover] ?? labels[hover]}</div>
              <div className="chart-tip-value num">{format(values[hover])}</div>
            </div>
          </>
        )}
      </div>
      <figcaption className="chart-axis">
        <span className="num">{labels[0]}</span>
        {marker && <span className="marker-label">{marker.label}</span>}
        <span className="num">{labels[n - 1]}</span>
      </figcaption>
    </figure>
  );
}

export function DataTable({ columns, rows, maxRows, caption, onRow }: {
  columns: string[]; rows: ReactNode[][]; maxRows?: number; caption?: string; onRow?: (i: number) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const collapsible = !!maxRows && rows.length > maxRows;
  const shown = collapsible && !expanded ? rows.slice(0, maxRows) : rows;
  const hidden = collapsible ? rows.length - maxRows! : 0;
  return (
    <div className="table-wrap">
      <table>
        {caption && <caption className="sr-only">{caption}</caption>}
        <thead><tr>{columns.map((c, i) => <th key={c + i} scope="col">{c}</th>)}</tr></thead>
        <tbody>
          {shown.map((r, i) => (
            <tr key={i} onClick={onRow ? () => onRow(i) : undefined} className={onRow ? 'clickable' : undefined}>
              {r.map((c, j) => <td key={j}>{c}</td>)}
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
    </div>
  );
}

export function Pill({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`pill tone-${tone}`}><span className="pill-dot" aria-hidden />{children}</span>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}
