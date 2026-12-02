import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { LayoutPlan, PlannedWidget } from '../engine/planner';
import type { WidgetProps } from '../widgets/registry';
import { GrowContext } from '../widgets/space';
import { WidgetFrame, type FrameHandlers } from './WidgetFrame';
import { Icon } from './Icons';

export type StepView = 'step' | 'all';

interface CanvasProps {
  plan: LayoutPlan;
  widgetProps: Omit<WidgetProps, 'variant'>;
  handlers: FrameHandlers;
  ratings: Record<string, number>;
  activeStage: number;
  completed: string[];
  setStage: (i: number) => void;
  completeStage: (id: string) => void;
  reducedMotion: boolean;
}

/** Task-specific navigation: the workflow's stages replace a generic site menu. */
export function WorkflowNav({ plan, activeStage, completed, setStage, position, stepView, setStepView }: Pick<CanvasProps, 'plan' | 'activeStage' | 'completed' | 'setStage'> & {
  position: 'top' | 'bottom'; stepView?: StepView; setStepView?: (v: StepView) => void;
}) {
  const n = plan.stages.length;
  return (
    <nav className={`workflow-nav nav-${position}`} aria-label={`${plan.label} workflow`}>
      {position === 'bottom' && <button className="btn ghost sm" disabled={activeStage === 0} onClick={() => setStage(activeStage - 1)} aria-label="Previous step"><Icon name="chevronLeft" /></button>}
      <ol>
        {plan.stages.map((s, i) => {
          const done = completed.includes(s.id);
          return (
            <li key={s.id} className={`${i === activeStage ? 'active' : ''} ${done ? 'done' : ''}`}>
              <button onClick={() => setStage(i)} aria-current={i === activeStage ? 'step' : undefined}>
                <span className="step-dot" aria-hidden>{done ? <Icon name="check" size={12} /> : i + 1}</span>
                <span className={`step-label ${position === 'bottom' && i !== activeStage ? 'sr-only' : ''}`}>{s.label}</span>
              </button>
              {i < n - 1 && position === 'top' && <span className="step-arrow" aria-hidden><Icon name="chevronRight" size={14} /></span>}
            </li>
          );
        })}
      </ol>
      {position === 'bottom' && <button className="btn ghost sm" disabled={activeStage === n - 1} onClick={() => setStage(activeStage + 1)} aria-label="Next step"><Icon name="chevronRight" /></button>}
      {position === 'top' && stepView && setStepView && (
        <div className="view-toggle" role="group" aria-label="Workflow layout">
          <button className={stepView === 'step' ? 'on' : ''} aria-pressed={stepView === 'step'} onClick={() => setStepView('step')} title="Show one step at a time">
            <Icon name="square" size={13} /> Step view
          </button>
          <button className={stepView === 'all' ? 'on' : ''} aria-pressed={stepView === 'all'} onClick={() => setStepView('all')} title="Show every step on one scrolling page">
            <Icon name="rows" size={13} /> All steps
          </button>
        </div>
      )}
    </nav>
  );
}

// ------------------------------------------------------------------ layout blocks

/** A 12-track grid: 1–4 planner columns, paired halves and KPI cards sharing a row all land on whole tracks. */
const tracks = (w: PlannedWidget, cols: number) => (w.share ? Math.round(12 * w.share) : w.half ? 6 : (Math.min(w.span, cols) * 12) / cols);

type Block = { kind: 'rows'; rows: PlannedWidget[][] } | { kind: 'masonry'; ws: PlannedWidget[] };

/**
 * Splits a packed widget list back into rows, then groups them: runs of two-card "half" rows become a
 * masonry block (two independent columns, so a short card is followed by the next one instead of a hole);
 * everything else stays a grid row (KPI strips, full-width cards, single pairs that stretch to equal height).
 */
function toBlocks(ws: PlannedWidget[], cols: number): Block[] {
  const rows: PlannedWidget[][] = [];
  let cur: PlannedWidget[] = [], used = 0;
  for (const w of ws) {
    const t = tracks(w, cols);
    if (cur.length && used + t > 12) { rows.push(cur); cur = []; used = 0; }
    cur.push(w); used += t;
    if (used >= 12) { rows.push(cur); cur = []; used = 0; }
  }
  if (cur.length) rows.push(cur);
  const isPair = (r: PlannedWidget[]) => r.length === 2 && r.every((w) => w.kind !== 'kpi' && tracks(w, cols) === 6);
  const out: Block[] = [];
  for (let i = 0; i < rows.length;) {
    let j = i;
    while (j < rows.length && isPair(rows[j])) j++;
    if (j - i >= 2) { out.push({ kind: 'masonry', ws: rows.slice(i, j).flat() }); i = j; continue; }
    const last = out[out.length - 1];
    if (last?.kind === 'rows') last.rows.push(rows[i]); else out.push({ kind: 'rows', rows: [rows[i]] });
    i++;
  }
  return out;
}

/** First-frame height guesses for masonry; replaced by measured heights right after layout. */
const GUESS: Record<string, number> = {
  gateway_status: 230, failure_trend: 300, volume_trend: 290, alerts_feed: 480, error_codes: 340, recent_tx: 480,
  top_merchants: 390, method_mix: 330, region_breakdown: 340, settlements_table: 470, refunds_queue: 430, disputes_table: 430,
};
const guess = (w: PlannedWidget) => GUESS[w.id] ?? (w.kind === 'kpi' ? 140 : w.kind === 'table' || w.kind === 'timeline' ? 420 : 320);

/** Greedy masonry: each card goes to the shorter column, in priority order, so the top of the page keeps the best cards. */
function assign(ws: PlannedWidget[], height: (w: PlannedWidget) => number): [string[], string[]] {
  const cols: [string[], string[]] = [[], []];
  const h = [0, 0];
  for (const w of ws) { const c = h[1] < h[0] ? 1 : 0; cols[c].push(w.id); h[c] += height(w) + 14; }
  return cols;
}

function Masonry({ ws, render }: { ws: PlannedWidget[]; render: (w: PlannedWidget) => ReactNode }) {
  const key = ws.map((w) => w.id).join(',');
  const [layout, setLayout] = useState<{ key: string; cols: [string[], string[]]; measured: boolean }>({ key, cols: assign(ws, guess), measured: false });
  const ref = useRef<HTMLDivElement>(null);
  const current = layout.key === key ? layout : { key, cols: assign(ws, guess), measured: false };
  // Once per set of widgets: measure the real card heights and rebalance. Later growth (e.g. "Show all")
  // only lengthens that card's own column; nothing else moves or stretches.
  useLayoutEffect(() => {
    if (layout.key === key && layout.measured) return;
    const el = ref.current;
    if (!el) return;
    const heights = new Map([...el.querySelectorAll<HTMLElement>('[data-wid]')].map((n) => [n.dataset.wid!, n.offsetHeight]));
    setLayout({ key, cols: assign(ws, (w) => heights.get(w.id) ?? guess(w)), measured: true });
  });
  const byId = new Map(ws.map((w) => [w.id, w]));
  return (
    <div className="masonry" ref={ref}>
      {current.cols.map((col, i) => <div key={i} className="masonry-col">{col.map((id) => byId.get(id) && render(byId.get(id)!))}</div>)}
    </div>
  );
}

/**
 * Grid rows. KPI-only rows keep equal heights (comparable cards). In other rows with several cards, a shorter
 * card is evened out ONCE per layout to the row's height, and it fills that space with real content: charts
 * and KPI sparklines (marked data-fill) grow into it, tables and timelines show more rows. KPI cells never
 * stretch, and because the measurement happens once per layout, a neighbour expanding later ("Show all")
 * never stretches anything.
 */
function GridRows({ rows, cols, layoutKey, render }: {
  rows: PlannedWidget[][]; cols: number; layoutKey: string;
  render: (w: PlannedWidget, opts: { stretch?: boolean; minHeight?: number; extra?: number }) => ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const key = `${layoutKey}|${cols}|${rows.map((r) => r.map((w) => w.id).join('+')).join('/')}`;
  const [even, setEven] = useState<{ key: string; min: Record<string, number>; extra: Record<string, number> }>({ key: '', min: {}, extra: {} });
  useLayoutEffect(() => {
    if (even.key === key) return;
    const el = ref.current;
    if (!el) return;
    const min: Record<string, number> = {}, extra: Record<string, number> = {};
    for (const r of rows) {
      if (r.length < 2 || r.every((w) => w.kind === 'kpi')) continue;
      const cards = r.map((w) => el.querySelector<HTMLElement>(`[data-wid="${w.id}"]`)).filter((c): c is HTMLElement => !!c);
      const tallest = Math.max(...cards.map((c) => c.offsetHeight));
      for (const c of cards) {
        const gap = tallest - c.offsetHeight;
        if (gap <= 8) continue;
        min[c.dataset.wid!] = tallest;
        // Without a growable chart, the spare height becomes extra table / timeline rows (if there are any).
        if (!c.querySelector('[data-fill]')) extra[c.dataset.wid!] = gap;
      }
    }
    setEven({ key, min, extra });
  });
  const cur = even.key === key ? even : { min: {} as Record<string, number>, extra: {} as Record<string, number> };
  return (
    <div className="grid" ref={ref}>
      {rows.flatMap((r) => r.map((w) => render(w, {
        stretch: r.length > 1 && r.every((x) => x.kind === 'kpi'),
        minHeight: cur.min[w.id],
        extra: cur.extra[w.id],
      })))}
    </div>
  );
}

const PINS_KEY = 'webmorph.pins.open';

/** Puts a step's heading just below the sticky step bar when it is out of view (or at `keepTop` if given). */
export function anchorStage(stageId: string, keepTop?: number) {
  const head = document.getElementById(`stage-${stageId}`)?.closest('.stage') as HTMLElement | null;
  if (!head) return;
  const nav = document.querySelector<HTMLElement>('.nav-top');
  const below = (nav ? nav.getBoundingClientRect().bottom : 0) + 8;
  const top = head.getBoundingClientRect().top;
  if (keepTop !== undefined) { window.scrollBy({ top: top - Math.max(below, keepTop), behavior: 'instant' as ScrollBehavior }); return; }
  if (top < below || top > window.innerHeight * 0.6) window.scrollBy({ top: top - below, behavior: 'instant' as ScrollBehavior });
}

export function Canvas({ plan, widgetProps, handlers, ratings, activeStage, completed, setStage, completeStage, reducedMotion }: CanvasProps) {
  const refs = useRef<(HTMLElement | null)[]>([]);
  const mainRef = useRef<HTMLElement>(null);
  const railRef = useRef<HTMLElement>(null);
  const lastStage = useRef({ stage: activeStage, step: plan.oneStageAtATime, intent: plan.intent });
  /** Set when a click inside a step selects it: that must highlight the step, not scroll the page. */
  const quiet = useRef(false);
  const [pinsOpen, setPinsOpen] = useState(() => localStorage.getItem(PINS_KEY) !== '0');
  const togglePins = () => setPinsOpen((o) => { try { localStorage.setItem(PINS_KEY, o ? '0' : '1'); } catch { /* ignore */ } return !o; });
  const [viewport, setViewport] = useState({ w: window.innerWidth, h: window.innerHeight });
  useEffect(() => {
    const on = () => setViewport({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);

  // All-steps page: picking a step scrolls to it. (Step view anchors inside the morph itself, so it never scrolls mid-animation.)
  useEffect(() => {
    const prev = lastStage.current;
    lastStage.current = { stage: activeStage, step: plan.oneStageAtATime, intent: plan.intent };
    if (quiet.current) { quiet.current = false; return; }
    if (plan.oneStageAtATime || prev.step !== plan.oneStageAtATime || prev.intent !== plan.intent || prev.stage === activeStage) return;
    refs.current[activeStage]?.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' });
  }, [activeStage, plan.oneStageAtATime, plan.intent, reducedMotion]);

  // ---- fit to the screen (workflows): trim the rail to the main column, then let a short step grow to fill ----
  const fitKey = [plan.intent, plan.stages.map((s) => s.widgets.map((w) => w.id).join('+')).join('/'), plan.supporting.map((w) => w.id).join(','),
    plan.pinned.map((w) => w.id).join(','), activeStage, plan.oneStageAtATime, plan.density, plan.columns, viewport.w, viewport.h, pinsOpen].join('|');
  const [fit, setFit] = useState({ key: '', phase: 'measure' as 'measure' | 'done', rail: Infinity, grow: 0, more: false });
  const live = fit.key === fitKey ? fit : { key: fitKey, phase: 'measure' as const, rail: Infinity, grow: 0, more: false };
  useLayoutEffect(() => {
    if (plan.mode !== 'workflow') return;
    if (fit.key !== fitKey) { setFit(live); return; }
    if (fit.phase !== 'measure') return;
    const main = mainRef.current;
    if (!main) return;
    const stageEl = main.querySelector<HTMLElement>('.stage.active') ?? main;
    const mainTop = main.getBoundingClientRect().top + window.scrollY;
    const avail = window.innerHeight - mainTop - 20;
    // The step itself (pins below the step controls are extra and never count as content to stretch).
    const mainH = plan.oneStageAtATime ? stageEl.offsetHeight : main.offsetHeight;
    // Rows that can use free height (charts, long tables, timelines).
    const rows = new Set([...stageEl.querySelectorAll<HTMLElement>('[data-grow]')].map((n) => (n.closest('[data-wid]') as HTMLElement | null)?.offsetTop ?? -1));
    rows.delete(-1);
    const canGrow = plan.oneStageAtATime && rows.size > 0;
    // Rail: keep the ranked cards that fit beside the main column — or the first screen when the step can grow to meet it.
    let rail = Infinity, railH = 0;
    const railEl = railRef.current;
    if (railEl) {
      const top = railEl.getBoundingClientRect().top;
      const cards = [...railEl.querySelectorAll<HTMLElement>('[data-wid]')];
      const limit = (canGrow ? Math.max(mainH, avail) : main.offsetHeight) + 32;
      rail = 0;
      for (const c of cards) {
        const bottom = c.getBoundingClientRect().bottom - top;
        if (rail > 0 && bottom > limit) break;
        rail++; railH = bottom;
      }
    }
    // Grow: share the free height between those rows.
    const extra = Math.max(avail, railH) - mainH;
    const grow = canGrow && extra > 24 ? Math.min(380, Math.floor(extra / rows.size)) : 0;
    setFit({ ...fit, phase: 'done', rail, grow });
  });
  const layoutKey = `${live.grow}|${viewport.w}|${plan.density}`;

  const frame = (w: PlannedWidget, cols: number, opts: { stretch?: boolean; hero?: boolean; minHeight?: number; extra?: number } = {}) => (
    <WidgetFrame key={w.id} w={w} span={tracks(w, cols)} stretch={opts.stretch} hero={opts.hero} minHeight={opts.minHeight} extra={opts.extra}
      props={{ ...widgetProps, variant: w.variant }} handlers={handlers} rated={ratings[w.id]} />
  );
  /** Renders a packed widget list as grid rows and masonry blocks. */
  const layout = (ws: PlannedWidget[], cols: number, heroFirst = false) => toBlocks(ws, cols).map((b, i) => b.kind === 'masonry'
    ? <Masonry key={`m${i}`} ws={b.ws} render={(w) => frame(w, cols)} />
    : <GridRows key={`g${i}`} rows={b.rows} cols={cols} layoutKey={layoutKey}
      render={(w, o) => frame(w, cols, { ...o, hero: heroFirst && w === ws[0] && w.kind === 'kpi' })} />);

  if (plan.mode !== 'workflow') {
    return <main id="main" className="canvas"><div className="blocks">{layout(plan.stages[0].widgets, plan.columns, true)}</div></main>;
  }

  const n = plan.stages.length;
  const stages = plan.oneStageAtATime ? [plan.stages[activeStage]].filter(Boolean) : plan.stages;
  const bottomNav = plan.navigation === 'stepper-bottom';
  const rail = plan.supporting.slice(0, live.more ? undefined : live.rail);
  // Your pins live in one persistent, collapsible section after the step controls, so the step and its action come first.
  const pinnedBlock = plan.pinned.length > 0 && (
    <section className="pinned-block" aria-label="Pinned for this task">
      <button type="button" className="pinned-toggle" aria-expanded={pinsOpen} onClick={togglePins}>
        <Icon name="pin" size={13} /> Pinned for this task <span className="count num">{plan.pinned.length}</span>
        <span className="muted small">{pinsOpen ? 'brought back by you · hide' : 'show'}</span>
        <Icon name={pinsOpen ? 'caretUp' : 'caretDown'} size={12} />
      </button>
      {pinsOpen && <div className="blocks">{layout(plan.pinned, plan.columns)}</div>}
    </section>
  );
  return (
    <div className={`workspace ${plan.supporting.length ? 'with-rail' : ''}`}>
      <GrowContext.Provider value={live.grow}>
        <main id="main" ref={mainRef} className={`canvas ${plan.oneStageAtATime ? 'step-mode' : ''}`}>
          {stages.map((s) => {
            const i = plan.stages.indexOf(s);
            const done = completed.includes(s.id);
            const next = plan.stages[i + 1];
            const prev = plan.stages[i - 1];
            return (
              <section key={s.id} ref={(el) => { refs.current[i] = el; }} className={`stage ${i === activeStage ? 'active' : ''} ${done ? 'done' : ''} ${s.actionable ? 'actionable' : ''}`}
                aria-labelledby={`stage-${s.id}`} onPointerDownCapture={() => { if (i !== activeStage && !plan.oneStageAtATime) { quiet.current = true; setStage(i); } }}>
                <header className="stage-head">
                  <span className="stage-num" aria-hidden>{done ? <Icon name="check" size={14} /> : i + 1}</span>
                  <div className="grow">
                    {plan.oneStageAtATime && <div className="stage-count small num">Step {i + 1} of {n}</div>}
                    <h2 id={`stage-${s.id}`} tabIndex={-1}>{s.label}</h2>
                    <p className="muted small">{s.hint}</p>
                  </div>
                  {next && !plan.oneStageAtATime && (
                    <button className="btn ghost sm" onClick={() => { if (!s.actionable) completeStage(s.id); setStage(i + 1); }}>{done || s.actionable ? 'Next' : 'Mark done'}: {next.label} <Icon name="arrowRight" size={14} /></button>
                  )}
                </header>
                <div className="blocks">{layout(s.widgets, plan.columns)}</div>
                {plan.oneStageAtATime && bottomNav && next && (
                  <button className="btn wide" onClick={() => { if (!s.actionable) completeStage(s.id); setStage(i + 1); }}>Continue to {next.label} <Icon name="arrowRight" size={14} /></button>
                )}
                {plan.oneStageAtATime && !bottomNav && (
                  <footer className="step-footer">
                    <button className="btn ghost" disabled={!prev} onClick={() => setStage(i - 1)}>
                      <Icon name="arrowLeft" size={14} /> Previous step
                    </button>
                    <span className="step-footer-mid muted small">
                      {prev ? <>Back to <strong>{prev.label}</strong></> : 'First step'}{' · '}{next ? <>then <strong>{next.label}</strong></> : 'last step'}
                    </span>
                    {next
                      ? <button className="btn" onClick={() => { if (!s.actionable) completeStage(s.id); setStage(i + 1); }}>Next step <Icon name="arrowRight" size={14} /></button>
                      : <span className={`pill ${done ? 'tone-good' : 'tone-neutral'}`}><span className="pill-dot" aria-hidden />{done ? 'Workflow complete' : 'Final step'}</span>}
                  </footer>
                )}
              </section>
            );
          })}
          {pinnedBlock}
        </main>
      </GrowContext.Provider>
      {plan.supporting.length > 0 && (
        <aside className="rail" ref={railRef} aria-label="Supporting context">
          <div className="rail-title muted small">Supporting context · ranked for this task</div>
          <div className="grid">
            {rail.map((w) => frame({ ...w, span: 1, half: false, share: undefined, variant: w.variant === 'text' ? 'text' : w.kind === 'kpi' ? 'full' : 'compact' }, 1))}
          </div>
          {rail.length < plan.supporting.length && (
            <button type="button" className="table-more" onClick={() => setFit({ ...live, more: true })}>
              Show {plan.supporting.length - rail.length} more ranked widget{plan.supporting.length - rail.length > 1 ? 's' : ''} <Icon name="caretDown" size={12} />
            </button>
          )}
        </aside>
      )}
    </div>
  );
}
