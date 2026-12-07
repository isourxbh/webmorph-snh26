import { createContext, useContext } from 'react';

/**
 * Extra height (px) each growable row may use so a short step fills the screen.
 * Canvas measures the free space after layout and provides it; charts get taller,
 * tables show more rows and timelines show more events. Outside step view it is 0.
 */
export const GrowContext = createContext(0);
export const useGrow = () => useContext(GrowContext);

/**
 * How much larger charts, gauges and trend lines are drawn than their base size: 1, or LARGE_TEXT_SCALE with
 * Large text on, so visuals grow with the type instead of giving it their room. Applies to base sizes only;
 * spare height (`useGrow`) is added on top as is.
 */
export const ScaleContext = createContext(1);
export const useScale = () => useContext(ScaleContext);

/** True when the current step already displays its region chart. */
export const HasRegionBreakdownContext = createContext(false);

/** Rows a table or list can add for a given amount of extra height. */
export const extraRows = (grow: number, rowHeight = 40) => Math.max(0, Math.floor(grow / rowHeight));
