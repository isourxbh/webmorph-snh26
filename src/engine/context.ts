import type { Urgency } from './entities';

export type Device = 'mobile' | 'tablet' | 'desktop';
export type Density = 'compact' | 'comfortable' | 'spacious';

export interface A11yPrefs {
  largeText: boolean;
  highContrast: boolean;
  reducedMotion: boolean;
  /** Prefer text/table representations over visual charts. */
  screenReader: boolean;
}

/** Everything about the user's situation, besides the intent, that shapes the interface. */
export interface UIContext {
  device: Device;
  width: number;
  height: number;
  pointer: 'fine' | 'coarse';
  a11y: A11yPrefs;
  /** Set from the context simulator; overrides urgency detected in text. */
  urgencyOverride?: Urgency;
  densityOverride?: Density;
  /** Workflow presentation on larger screens: one step at a time (default) or every step on one scrolling page. */
  stepView?: 'step' | 'all';
}

export function deviceFor(width: number): Device {
  return width < 700 ? 'mobile' : width < 1180 ? 'tablet' : 'desktop';
}

export const DEFAULT_CONTEXT: UIContext = {
  device: 'desktop', width: 1440, height: 900, pointer: 'fine',
  a11y: { largeText: false, highContrast: false, reducedMotion: false, screenReader: false },
};

/** With Large text, charts and gauges are drawn this much larger than their base size, in step with the type. */
export const LARGE_TEXT_SCALE = 1.15;
