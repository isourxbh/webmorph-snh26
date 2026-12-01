import { useId, useState, type ReactNode } from 'react';

export type Tone = 'neutral' | 'good' | 'bad' | 'warn' | 'accent';

export function Kpi({ label, value, sub, delta, tone = 'neutral', invert = false }: {
  label: string; value: string; sub?: string; delta?: number; tone?: Tone; invert?: boolean;
}) {
  const dTone = delta === undefined || Math.abs(delta) < 0.005 ? 'neutral' : (delta > 0) !== invert ? 'good' : 'bad';
  return (
    <div className={`kpi tone-${tone}`}>
      <div className="kpi-label">{label}</div>
      <div className="kpi-value">{value}</div>
      <div className="kpi-sub">
        {delta !== undefined && (
          <span className={`delta tone-${dTone}`} aria-label={`${delta >= 0 ? 'up' : 'down'} ${Math.abs(delta * 100).toFixed(1)} percent vs previous period`}>
            {delta >= 0 ? '▲' : '▼'} {Math.abs(delta * 100).toFixed(1)}%
          </span>
        )}
        {sub && <span>{sub}</span>}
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
          <div className="barlist-head"><span>{i.label}</span><strong>{i.display ?? i.value}</strong></div>
          <div className="bar" role="presentation"><div className={`bar-fill tone-${i.tone ?? 'accent'}`} style={{ width: `${(i.value / m) * 100}%` }} /></div>
          {i.note && <div className="muted small">{i.note}</div>}
        </li>
      ))}
    </ul>
  );
}

/** Lightweight SVG line/area chart. `text` variant renders an accessible table instead. */
export function LineChart({ values, labels, format = (v) => v.toFixed(0), marker, tone = 'accent', height = 120, text, title }: {
  values: number[]; labels: string[]; format?: (v: number) => string; marker?: { index: number; label: string };
  tone?: Tone; height?: number; text?: boolean; title: string;
}) {
  const gid = useId().replace(/:/g, '');
  if (text || values.length < 2) {
    return <DataTable caption={title} columns={['Time', 'Value']} rows={values.map((v, i) => [labels[i], format(v)])} maxRows={12} />;
  }
  const W = 600, H = height, P = 4;
  const max = Math.max(...values) * 1.1 || 1;
  const x = (i: number) => P + (i / (values.length - 1)) * (W - 2 * P);
  const y = (v: number) => H - P - (v / max) * (H - 2 * P - 14);
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const last = values[values.length - 1];
  return (
    <figure className="linechart">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`${title}: latest ${format(last)}, peak ${format(Math.max(...values))}`}>
        <defs>
          <linearGradient id={gid} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" className={`stop-${tone}`} stopOpacity="0.28" />
            <stop offset="1" className={`stop-${tone}`} stopOpacity="0" />
          </linearGradient>
        </defs>
        {marker && (
          <g className="chart-marker">
            <rect x={x(marker.index)} y={0} width={W - x(marker.index)} height={H} />
            <line x1={x(marker.index)} x2={x(marker.index)} y1={0} y2={H} />
          </g>
        )}
        <path d={`${d} L${x(values.length - 1)},${H} L${x(0)},${H} Z`} fill={`url(#${gid})`} />
        <path d={d} className={`line tone-${tone}`} vectorEffect="non-scaling-stroke" />
      </svg>
      <figcaption className="chart-axis">
        <span>{labels[0]}</span>
        {marker && <span className="marker-label">▸ {marker.label}</span>}
        <span>{labels[labels.length - 1]} · <strong>{format(last)}</strong></span>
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
        <thead><tr>{columns.map((c) => <th key={c} scope="col">{c}</th>)}</tr></thead>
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
        <button type="button" className="table-more linkish small" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? 'Show less' : `Show all (+${hidden} more)`}
        </button>
      )}
    </div>
  );
}

export function Pill({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`pill tone-${tone}`}>{children}</span>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}
