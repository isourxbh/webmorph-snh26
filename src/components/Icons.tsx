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
