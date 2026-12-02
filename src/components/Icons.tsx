import type { CSSProperties } from 'react';

/**
 * One consistent icon set: 16×16 grid, 1.5px stroke, `currentColor`, so every icon
 * inherits text colour and adapts to dark / light / high-contrast themes automatically.
 */
const PATHS: Record<string, string> = {
  check: 'M3.5 8.5l3 3 6-7',
  x: 'M4.5 4.5l7 7M11.5 4.5l-7 7',
  thumbUp: 'M5 7.5v6H2.75a.75.75 0 0 1-.75-.75v-4.5a.75.75 0 0 1 .75-.75H5zM5 7.5 7.6 2.6a1.3 1.3 0 0 1 2.4.7V6h2.7a1.3 1.3 0 0 1 1.27 1.57l-1.06 4.9a1.3 1.3 0 0 1-1.27 1.03H5',
  thumbDown: 'M11 8.5v-6h2.25a.75.75 0 0 1 .75.75v4.5a.75.75 0 0 1-.75.75H11zM11 8.5l-2.6 4.9a1.3 1.3 0 0 1-2.4-.7V10H3.3a1.3 1.3 0 0 1-1.27-1.57l1.06-4.9A1.3 1.3 0 0 1 4.36 2.5H11',
  pin: 'M10 2.5l3.5 3.5-1.75 1-2.5 2.5.25 2.75-1 1L3.25 8l1-1L7 7.25l2.5-2.5zM5.6 10.4 2.5 13.5',
  help: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM6.4 6.3a1.7 1.7 0 1 1 2.35 1.57c-.45.2-.75.62-.75 1.1v.33M8 11.2v.05',
  mic: 'M8 10.5a2.25 2.25 0 0 0 2.25-2.25v-3.5a2.25 2.25 0 1 0-4.5 0v3.5A2.25 2.25 0 0 0 8 10.5zM3.75 8a4.25 4.25 0 0 0 8.5 0M8 12.25v1.75',
  stop: 'M5 4.5h6a.5.5 0 0 1 .5.5v6a.5.5 0 0 1-.5.5H5a.5.5 0 0 1-.5-.5V5a.5.5 0 0 1 .5-.5z',
  sun: 'M8 10.75a2.75 2.75 0 1 0 0-5.5 2.75 2.75 0 0 0 0 5.5zM8 1.5v1.25M8 13.25v1.25M1.5 8h1.25M13.25 8h1.25M3.4 3.4l.9.9M11.7 11.7l.9.9M3.4 12.6l.9-.9M11.7 4.3l.9-.9',
  moon: 'M13.25 9.6A5.5 5.5 0 0 1 6.4 2.75a5.5 5.5 0 1 0 6.85 6.85z',
  sliders: 'M2.5 4.5h6.75M12.25 4.5h1.25M2.5 11.5h1.25M6.75 11.5h6.75M10.75 6a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM5.25 13a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z',
  tray: 'M2.5 9.5l1.55-5.17A1.2 1.2 0 0 1 5.2 3.5h5.6a1.2 1.2 0 0 1 1.15.83L13.5 9.5v3a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-3zM2.5 9.5h3l1 1.5h3l1-1.5h3',
  arrowRight: 'M3 8h10M9 4l4 4-4 4',
  arrowLeft: 'M13 8H3M7 4 3 8l4 4',
  chevronLeft: 'M10 3.5 5.5 8l4.5 4.5',
  chevronRight: 'M6 3.5 10.5 8 6 12.5',
  caretUp: 'M4.5 10l3.5-4 3.5 4',
  caretDown: 'M4.5 6l3.5 4 3.5-4',
  sparkle: 'M8 1.75l1.3 3.8a1 1 0 0 0 .63.63L13.75 7.5l-3.82 1.32a1 1 0 0 0-.63.62L8 13.25l-1.3-3.81a1 1 0 0 0-.63-.62L2.25 7.5l3.82-1.32a1 1 0 0 0 .63-.63z',
  search: 'M7 11.75a4.75 4.75 0 1 0 0-9.5 4.75 4.75 0 0 0 0 9.5zM10.5 10.5l3 3',
  alert: 'M7.13 2.75 1.9 11.9A1 1 0 0 0 2.77 13.4h10.46a1 1 0 0 0 .87-1.5L8.87 2.75a1 1 0 0 0-1.74 0zM8 6.25v3M8 11.25v.05',
  info: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM8 7.5v3.5M8 5.2v.05',
  star: 'M8 2.25l1.75 3.6 3.95.55-2.87 2.77.7 3.93L8 11.25 4.47 13.1l.7-3.93L2.3 6.4l3.95-.55z',
  retry: 'M13.25 8A5.25 5.25 0 1 1 11.7 4.3M13.25 2.25v3h-3',
  undo: 'M2.75 8A5.25 5.25 0 1 0 4.3 4.3M2.75 2.25v3h3',
  circle: 'M8 13a5 5 0 1 0 0-10 5 5 0 0 0 0 10z',
  download: 'M8 2.5v8M4.5 7 8 10.5 11.5 7M3 13.5h10',
  copy: 'M5.5 5.5V3.75A1.25 1.25 0 0 1 6.75 2.5h5.5a1.25 1.25 0 0 1 1.25 1.25v5.5a1.25 1.25 0 0 1-1.25 1.25H10.5M3.75 5.5h5.5a1.25 1.25 0 0 1 1.25 1.25v5.5a1.25 1.25 0 0 1-1.25 1.25h-5.5A1.25 1.25 0 0 1 2.5 12.25v-5.5A1.25 1.25 0 0 1 3.75 5.5z',
  pause: 'M5.5 3.5v9M10.5 3.5v9',
  play: 'M5 3.25v9.5L12.5 8z',
  plus: 'M8 3.5v9M3.5 8h9',
  layers: 'M8 2 14.5 5.25 8 8.5 1.5 5.25zM1.5 8 8 11.25 14.5 8M1.5 10.75 8 14l6.5-3.25',
  trendUp: 'M2 11.5 6 7.5l2.5 2.5 5.5-5.5M10 4.5h4v4',
  trendDown: 'M2 4.5 6 8.5 8.5 6 14 11.5M10 11.5h4v-4',
  square: 'M3.5 3.5h9v9h-9z',
  rows: 'M3 3h10v4H3zM3 9h10v4H3z',
  receipt: 'M4 2.25h8v11.5l-1.6-1.1-1.2 1.1-1.2-1.1-1.2 1.1-1.2-1.1-1.6 1.1zM6 5.5h4M6 8h4M6 10.5h2.5',
  bookmark: 'M4.25 2.5h7.5v11L8 10.75 4.25 13.5z',
  clock: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM8 4.75V8l2.25 1.5',
  flag: 'M3.75 14V2.5M3.75 3h8.5L10.5 6l1.75 3h-8.5',
  panel: 'M2.5 3.5h11v9h-11zM9.5 3.5v9',
  lock: 'M4.5 7.25h7a1 1 0 0 1 1 1v4.25a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1V8.25a1 1 0 0 1 1-1zM5.75 7.25V5.5a2.25 2.25 0 0 1 4.5 0v1.75',
  more: 'M3.25 8h1M7.5 8h1M11.75 8h1',
  // intent icons
  grid: 'M2.5 2.5h4.5V7H2.5zM9 2.5h4.5V7H9zM2.5 9h4.5v4.5H2.5zM9 9h4.5v4.5H9z',
  swap: 'M2.5 5.5h10.5M10.5 3 13 5.5 10.5 8M13.5 10.5H3M5.5 8 3 10.5 5.5 13',
  trend: 'M2 12l4-4.25 2.75 2.75L14 5M10.25 5H14v3.75',
  scale: 'M8 2.5v11M4.5 13.5h7M3 4.75h10M3 4.75 1.5 9a1.5 1.5 0 0 0 3 0zM13 4.75 11.5 9a1.5 1.5 0 0 0 3 0z',
  shield: 'M8 1.75l5 1.9v4.1c0 3.05-2.15 5.45-5 6.5-2.85-1.05-5-3.45-5-6.5v-4.1z',
  store: 'M2.5 6.5 3.4 3h9.2l.9 3.5M2.5 6.5a1.85 1.85 0 0 0 3.67 0 1.85 1.85 0 0 0 3.66 0 1.85 1.85 0 0 0 3.67 0M3.25 8v5.5h9.5V8M6.5 13.5v-3h3v3',
  server: 'M3 2.75h10a.75.75 0 0 1 .75.75v2.75a.75.75 0 0 1-.75.75H3a.75.75 0 0 1-.75-.75V3.5A.75.75 0 0 1 3 2.75zM3 9h10a.75.75 0 0 1 .75.75v2.75a.75.75 0 0 1-.75.75H3a.75.75 0 0 1-.75-.75V9.75A.75.75 0 0 1 3 9zM5 4.9h.05M5 11.1h.05',
  columns: 'M3 13.5V8M6.5 13.5v-11M9.5 13.5V6M13 13.5V4',
};

export type IconName = keyof typeof PATHS;

/**
 * Bespoke brand marks for the fictional merchants, payment methods and gateways: a 16-grid
 * emblem on a tonal tile in the active accent. Identity comes from the emblem's shape and the
 * name beside it, so the badges stay calm (no rainbow) and follow the accent switcher.
 */
export const BRANDS: Record<string, { path: string }> = {
  // merchants (ordered by typical revenue rank so neighbours stay distinct)
  'Saffron Kitchen': { path: 'M8 14a3.75 3.75 0 0 1-3.75-3.75c0-2.6 2.4-3.9 2.9-7.25 1.7 1.15 2.6 2.75 2.6 4.25.55-.35.95-.95 1.1-1.75 1.15 1.15 1.9 2.85 1.9 4.75A3.75 3.75 0 0 1 8 14z' },
  'Lumen Books': { path: 'M8 4.5C6.8 3.6 5 3.25 2.5 3.5v8.75c2.5-.25 4.3.1 5.5 1 1.2-.9 3-1.25 5.5-1V3.5C11 3.25 9.2 3.6 8 4.5zM8 4.5v8.75' },
  'Orbit Electronics': { path: 'M1.75 8a6.25 2.5 0 0 1 12.5 0 6.25 2.5 0 0 1-12.5 0zM8 9.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM12 3.5h.01' },
  'Peak Fitness': { path: 'M1.75 13 6.25 5l2.5 4.25L10.75 6.5 14.25 13z' },
  'Monsoon Travels': { path: 'M4.75 9.75a2.75 2.75 0 0 1-.2-5.49A3.75 3.75 0 0 1 11.7 5.1a2.35 2.35 0 0 1-.2 4.65zM5.5 12l-.75 1.5M8.5 12l-.75 1.5M11.5 12l-.75 1.5' },
  'Quill Stationery': { path: 'M13.5 2.5C8 3 4.5 6.5 4 12l-1.5 1.5M4 12c3.5 0 6.5-1.75 7.75-5.25M5.5 9c2.25-.25 4.5-1.25 6-3' },
  'Verde Grocers': { path: 'M3 13c0-6.25 3.5-9.75 10.25-10.25C12.75 9.5 9.25 13 3 13zM3 13l5.5-5.5' },
  'Nova Pharmacy': { path: 'M6.5 2.75h3v3.75h3.75v3h-3.75v3.75h-3v-3.75H2.75v-3H6.5z' },
  'Cobalt Gaming': { path: 'M5.25 5h5.5a3.25 3.25 0 0 1 3.25 3.25v1.1a1.9 1.9 0 0 1-3.4 1.15L9.75 9.5h-3.5l-.85 1A1.9 1.9 0 0 1 2 9.35v-1.1A3.25 3.25 0 0 1 5.25 5zM5.25 6.75v2M4.25 7.75h2M10.75 7.25h.01M11.5 8.5h.01' },
  'Tara Fashion': { path: 'M8 1.75l1.3 3.8a1 1 0 0 0 .63.63L13.75 7.5l-3.82 1.32a1 1 0 0 0-.63.62L8 13.25l-1.3-3.81a1 1 0 0 0-.63-.62L2.25 7.5l3.82-1.32a1 1 0 0 0 .63-.63z' },
  // payment methods
  UPI: { path: 'M4 3.5 8.5 8 4 12.5M8 3.5 12.5 8 8 12.5' },
  Card: { path: 'M2.75 4h10.5a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H2.75a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM1.75 6.75h12.5M4.25 9.5h2.5' },
  NetBanking: { path: 'M2 6.25 8 3l6 3.25zM3.75 7.5v4.25M6.5 7.5v4.25M9.5 7.5v4.25M12.25 7.5v4.25M2 13.25h12' },
  Wallet: { path: 'M12.5 5.5V4.25a1 1 0 0 0-1-1H3.25a1.25 1.25 0 0 0 0 2.5h9.5a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H3.25A1.25 1.25 0 0 1 2 12.5V4.5M11 9.5h.01' },
  // gateways
  Kestrel: { path: 'M1.5 6.5C4 6 6.5 6.75 8 9c1.5-2.25 4-3 6.5-2.5M8 9l-1.25 3.5M8 9l1.25 3.5' },
  Nimbus: { path: 'M4.75 12.25a3 3 0 0 1-.35-5.98 4 4 0 0 1 7.75-.52 3.25 3.25 0 0 1-.4 6.5z' },
  Aurora: { path: 'M2 12a6 6 0 0 1 12 0M5 12a3 3 0 0 1 6 0M8 12h.01' },
};

/** A small brand tile (decorative — the name always sits beside it). */
export function BrandMark({ name, size = 18 }: { name: string; size?: number }) {
  const b = BRANDS[name];
  if (!b) return null;
  const glyph = Math.round(size * 0.68);
  return (
    <span className="brand-badge" style={{ width: size, height: size, borderRadius: Math.max(4, size * 0.28) }} aria-hidden>
      <svg width={glyph} height={glyph} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" focusable="false">
        <path d={b.path} />
      </svg>
    </span>
  );
}

/** Badge + name, for table cells, cards and rows. */
export function BrandName({ name, size }: { name: string; size?: number }) {
  return <span className="brand-name"><BrandMark name={name} size={size} /><span className="brand-text">{name}</span></span>;
}

export function Icon({ name, size = 16, className, style, label }: { name: IconName | string; size?: number; className?: string; style?: CSSProperties; label?: string }) {
  return (
    <svg
      width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5}
      strokeLinecap="round" strokeLinejoin="round" className={`icon ${className ?? ''}`} style={style}
      role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} focusable="false"
    >
      <path d={PATHS[name] ?? PATHS.circle} />
    </svg>
  );
}

/**
 * WebMorph mark: a solid hexagon in the active accent with a morphing zig-zag cut out of it.
 * The cut-out is drawn in the page background colour so it reads as negative space in both themes.
 */
export function LogoMark({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden focusable="false" className="logo-mark">
      <path d="M12 1.6 21.2 6.8v10.4L12 22.4 2.8 17.2V6.8z" fill="var(--accent-fill)" />
      <path d="M6.9 9.1l2.3 5.9 2.8-4.6 2.8 4.6 2.3-5.9" fill="none" stroke="var(--bg)" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
