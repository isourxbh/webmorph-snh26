import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { LayoutPlan, PlannedWidget } from '../engine/planner';
import type { WidgetProps } from '../widgets/registry';
import { GrowContext, HasRegionBreakdownContext } from '../widgets/space';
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

/** Compact step picker: the current step's name; opens the list of steps for direct access. */
function StepPicker({ plan, activeStage, completed, setStage }: Pick<CanvasProps, 'plan' | 'activeStage' | 'completed' | 'setStage'>) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const s = plan.stages[activeStage];
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  const pick = (i: number) => { setOpen(false); if (i !== activeStage) setStage(i); ref.current?.querySelector<HTMLButtonElement>('.step-current')?.focus(); };
  const onKey = (e: React.KeyboardEvent) => {
    const items = [...(ref.current?.querySelectorAll<HTMLButtonElement>('.step-menu button') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape') { setOpen(false); ref.current?.querySelector<HTMLButtonElement>('.step-current')?.focus(); }
    else if (e.key === 'ArrowDown' && items.length) { e.preventDefault(); items[(at + 1) % items.length].focus(); }
    else if (e.key === 'ArrowUp' && items.length) { e.preventDefault(); items[(at - 1 + items.length) % items.length].focus(); }
  };
  return (
    <div className="step-picker" ref={ref} onKeyDown={onKey}>
      <button type="button" className="step-current" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}
        onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); requestAnimationFrame(() => ref.current?.querySelector<HTMLButtonElement>('.step-menu button')?.focus()); } }}>
        <span className="step-of num">{activeStage + 1}<span className="muted">/{plan.stages.length}</span></span>
        <span className="step-name">{s.label}</span>
        <Icon name={open ? 'caretUp' : 'caretDown'} size={14} />
      </button>
      {open && (
        <div className="step-menu" role="menu" aria-label="Go to step">
          {plan.stages.map((st, i) => (
            <button key={st.id} role="menuitem" className={i === activeStage ? 'on' : ''} onClick={() => pick(i)}>
              <span className="step-dot" aria-hidden>{completed.includes(st.id) ? <Icon name="check" size={12} /> : i + 1}</span>
              <span className="grow"><strong>{st.label}</strong><span className="muted small">{st.hint}</span></span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Task-specific navigation: the workflow's stages replace a generic site menu. On desktop it is one sticky bar in
 * both views — Previous, the current step (a picker for direct access), Next — instead of a pill strip above the
 * step headings. In All steps the bar follows the step you are reading and its buttons scroll. Phones use the bottom bar.
 */
export function WorkflowNav({ plan, activeStage, completed, setStage, position, stepView, setStepView, completeStage, onSave }: Pick<CanvasProps, 'plan' | 'activeStage' | 'completed' | 'setStage'> & {
  position: 'top' | 'bottom'; stepView?: StepView; setStepView?: (v: StepView) => void; completeStage?: (id: string) => void; onSave?: () => void;
}) {
  const n = plan.stages.length;
  const toggle = position === 'top' && stepView && setStepView && (
    <div className="nav-end">
    {/* The workflow's only Save: the bar is sticky, so it stays reachable while you read any step (it saves the step you are on). */}
    {onSave && <button className="btn ghost sm" onClick={onSave} aria-label={`Save this view (${plan.stages[activeStage]?.label})`} title="Save this view"><Icon name="bookmark" size={14} /> <span className="hide-tab" aria-hidden>Save</span></button>}
    {n > 1 && <div className="view-toggle" role="group" aria-label="Workflow layout">
      <button className={stepView === 'step' ? 'on' : ''} aria-pressed={stepView === 'step'} onClick={() => setStepView('step')} title="Show one step at a time">
        <Icon name="square" size={13} /> Step view
      </button>
      <button className={stepView === 'all' ? 'on' : ''} aria-pressed={stepView === 'all'} onClick={() => setStepView('all')} title="Show every step on one scrolling page">
        <Icon name="rows" size={13} /> All steps
      </button>
    </div>}
    </div>
  );
  if (position === 'top') {
    const s = plan.stages[activeStage];
    const prev = plan.stages[activeStage - 1], next = plan.stages[activeStage + 1];
    const done = completed.includes(s.id);
    return (
      <nav className={`workflow-nav nav-top step-bar ${s.actionable ? 'actionable' : ''}`} aria-label={`${plan.label} workflow`}>
        {n === 1
          // One step: no Previous, picker or "last step" marker to read past — just what this step is.
          ? <div className="step-controls"><span className="step-solo">{s.label}</span></div>
          : <div className="step-controls">
          <button className="btn ghost step-prev" disabled={!prev} onClick={() => setStage(activeStage - 1)} aria-label={prev ? `Previous step: ${prev.label}` : 'Previous step'}>
            <Icon name="arrowLeft" size={15} /> <span className="hide-tab">Previous</span>
          </button>
          <StepPicker plan={plan} activeStage={activeStage} completed={completed} setStage={setStage} />
          {next
            ? <button className="btn step-next" onClick={() => { if (!s.actionable) completeStage?.(s.id); setStage(activeStage + 1); }} aria-label={`Next step: ${next.label}`}>
                <span className="hide-tab">Next:</span> {next.label} <Icon name="arrowRight" size={15} />
              </button>
            : <span className={`pill step-end ${done ? 'tone-good' : 'tone-neutral'}`}><span className="pill-dot" aria-hidden />{done ? 'Workflow complete' : 'Last step'}</span>}
        </div>}
        <p className="step-hint muted hide-tab">{s.hint}</p>
        {toggle}
      </nav>
    );
  }
  // Phones: the bottom bar, Previous / the steps (current one named) / Next.
  return (
    <nav className="workflow-nav nav-bottom" aria-label={`${plan.label} workflow`}>
      <button className="btn ghost sm" disabled={activeStage === 0} onClick={() => setStage(activeStage - 1)} aria-label="Previous step"><Icon name="chevronLeft" /></button>
      <ol>
        {plan.stages.map((s, i) => {
          const done = completed.includes(s.id);
          return (
            <li key={s.id} className={`${i === activeStage ? 'active' : ''} ${done ? 'done' : ''}`}>
              <button onClick={() => setStage(i)} aria-current={i === activeStage ? 'step' : undefined}>
                <span className="step-dot" aria-hidden>{done ? <Icon name="check" size={12} /> : i + 1}</span>
                <span className={`step-label ${i !== activeStage ? 'sr-only' : ''}`}>{s.label}</span>
              </button>
            </li>
          );
        })}
      </ol>
      <button className="btn ghost sm" disabled={activeStage === n - 1} onClick={() => setStage(activeStage + 1)} aria-label="Next step"><Icon name="chevronRight" /></button>
    </nav>
  );
}

/** A widget whose title only repeats its step's name ("Root cause analysis" in step "Root Cause") hides it. */
const stem = (w: string) => w.replace(/(ing|ed|es|s)$/, '');
const words = (t: string) => t.toLowerCase().replace(/[^a-z]+/g, ' ').trim().split(' ').map(stem);
function repeatsStage(stage: string, title: string) {
  const sw = words(stage), tw = words(title);
  return sw.length > 0 && sw.every((w) => tw.some((t) => t.startsWith(w) || w.startsWith(t)));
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

/**
 * Scrolls so `find()` sits just below the sticky step bar (or at `keepTop`). Repeated over the next two frames:
 * the page can still be growing (charts measuring, rows evening out), and an early scroll would stop short.
 */
export function anchorTo(find: () => HTMLElement | null, opts: { keepTop?: number; onlyIfHidden?: boolean } = {}) {
  const once = () => {
    const el = find();
    if (!el) return;
    const below = (document.querySelector<HTMLElement>('.nav-top')?.getBoundingClientRect().bottom ?? 0) + 8;
    const top = el.getBoundingClientRect().top;
    if (opts.onlyIfHidden && opts.keepTop === undefined && top >= below && top <= window.innerHeight * 0.6) return;
    window.scrollBy({ top: top - Math.max(below, opts.keepTop ?? below), behavior: 'instant' as ScrollBehavior });
  };
  once();
  requestAnimationFrame(() => { once(); requestAnimationFrame(once); });
}

/** Puts a step's heading just below the sticky step bar when it is out of view (or at `keepTop` if given). */
export function anchorStage(stageId: string, keepTop?: number) {
  anchorTo(() => document.getElementById(`stage-${stageId}`)?.closest('.stage') as HTMLElement | null, { keepTop, onlyIfHidden: true });
}

export function Canvas({ plan, widgetProps, handlers, ratings, activeStage, completed, setStage, completeStage, reducedMotion }: CanvasProps) {
  const refs = useRef<(HTMLElement | null)[]>([]);
  const mainRef = useRef<HTMLElement>(null);
  const railRef = useRef<HTMLElement>(null);
  const railInfo = useRef(new Map<string, { h: number; spark: boolean }>());
  const lastStage = useRef({ stage: activeStage, step: plan.oneStageAtATime, intent: plan.intent });
  /** Set when a click inside a step selects it: that must highlight the step, not scroll the page. */
  const quiet = useRef(false);
  const [pinsOpen, setPinsOpen] = useState(() => {
    try { return localStorage.getItem(PINS_KEY) !== '0'; }
    catch { return true; }
  });
  const togglePins = () => setPinsOpen((o) => { try { localStorage.setItem(PINS_KEY, o ? '0' : '1'); } catch { /* ignore */ } return !o; });
  const [viewport, setViewport] = useState({ w: window.innerWidth, h: window.innerHeight });
  useEffect(() => {
    const on = () => setViewport({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);

  // All-steps page: the step you are reading becomes the active one (so saving, or switching to step view,
  // keeps your place). Picking a step scrolls to it.
  useEffect(() => {
    if (plan.oneStageAtATime || plan.mode !== 'workflow') return;
    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const line = (document.querySelector<HTMLElement>('.nav-top')?.getBoundingClientRect().bottom ?? 0) + 120;
        let at = 0;
        refs.current.forEach((el, i) => { if (el && el.getBoundingClientRect().top <= line) at = i; });
        if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) at = plan.stages.length - 1;
        if (at !== lastStage.current.stage) { quiet.current = true; lastStage.current = { ...lastStage.current, stage: at }; setStage(at); }
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => { window.removeEventListener('scroll', onScroll); cancelAnimationFrame(raf); };
  }, [plan.oneStageAtATime, plan.mode, plan.stages.length, setStage]);

  // (Step view anchors inside the morph itself, so it never scrolls mid-animation.)
  useEffect(() => {
    const prev = lastStage.current;
    lastStage.current = { stage: activeStage, step: plan.oneStageAtATime, intent: plan.intent };
    if (quiet.current) { quiet.current = false; return; }
    if (plan.oneStageAtATime || prev.step !== plan.oneStageAtATime || prev.intent !== plan.intent || prev.stage === activeStage) return;
    refs.current[activeStage]?.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' });
  }, [activeStage, plan.oneStageAtATime, plan.intent, reducedMotion]);

  // ---- fit to the screen (workflows): trim the rail to the main column, then let a short step grow to fill ----
  const fitKey = [plan.intent, plan.stages.map((s) => s.widgets.map((w) => w.id).join('+')).join('/'), plan.supporting.map((w) => w.id).join(','),
    plan.pinned.map((w) => w.id).join(','), activeStage, plan.oneStageAtATime, plan.density, plan.columns, viewport.w, viewport.h, pinsOpen, plan.scale,
    // Your actions change a step's own height (a receipt appears, the playbook unlocks): measure again after each one,
    // but not on every live tick.
    widgetProps.db.receipts.length, widgetProps.db.incident?.confirmedAt ?? 0, widgetProps.db.incident?.actions.length ?? 0].join('|');
  const [fit, setFit] = useState({ key: '', phase: 'measure' as 'measure' | 'trim' | 'done', rail: null as string[] | null, grow: 0, spark: 0, more: false });
  const live = fit.key === fitKey ? fit : { key: fitKey, phase: 'measure' as const, rail: null as string[] | null, grow: 0, spark: 0, more: false };
  useLayoutEffect(() => {
    if (plan.mode !== 'workflow') return;
    if (fit.key !== fitKey) { setFit(live); return; }
    const main = mainRef.current;
    if (!main || fit.phase === 'done') return;
    if (fit.phase === 'trim') {
      // Some content can't use all of its share (a table with only ten rows): drop trailing rail cards that now
      // hang below the step and past the first screen; then let the side cards' sparklines meet the step's real end.
      const railEl = railRef.current, kept = fit.rail, info = railInfo.current;
      if (railEl && kept && !fit.more) {
        const step = ((plan.oneStageAtATime && main.querySelector<HTMLElement>('.stage.active')) || main).getBoundingClientRect().bottom;
        const end = Math.max(step, window.innerHeight - 20 - window.scrollY) + 48;
        const cards = [...railEl.querySelectorAll<HTMLElement>('[data-wid]')];
        const button = (n: number) => (n < info.size ? 40 : 0); // the "Show more" line under a trimmed rail
        const sparkFor = (ids: string[], spare: number, base = 0) => {
          const n = ids.filter((id) => info.get(id)?.spark).length;
          return plan.oneStageAtATime && n && Math.abs(spare) > 40 ? Math.max(0, Math.min(84, base + Math.floor(spare / n))) : base;
        };
        if (cards.length > 1 && cards[cards.length - 1].getBoundingClientRect().bottom > end) {
          // Refit in rank order to the step's real end (heights from the first pass, which saw every card),
          // skipping a card too tall for the space left.
          const gap = cards[1].getBoundingClientRect().top - cards[0].getBoundingClientRect().bottom;
          let y = cards[0].getBoundingClientRect().top;
          const keep: string[] = [];
          for (const [id, { h }] of info) {
            if (keep.length && y + h > end) continue;
            keep.push(id); y += h + gap;
          }
          setFit({ ...fit, phase: 'done', rail: keep, spark: Math.max(0, sparkFor(keep, step - (y - gap) - button(keep.length))) });
          return;
        }
        if (cards.length) {
          const spark = sparkFor(kept, step - cards[cards.length - 1].getBoundingClientRect().bottom - button(kept.length), fit.spark);
          if (spark !== fit.spark) { setFit({ ...fit, phase: 'done', spark }); return; }
        }
      }
      setFit({ ...fit, phase: 'done' });
      return;
    }
    const stageEl = main.querySelector<HTMLElement>('.stage.active') ?? main;
    const mainTop = main.getBoundingClientRect().top + window.scrollY;
    // With Large text everything is drawn larger, so the step and the rail may run past the screen by as much
    // (the screen counts as that much taller), and charts and gauges never shrink to make room for the type.
    const avail = (window.innerHeight - mainTop - 20) * plan.scale;
    // The step itself (pins below the step controls are extra and never count as content to stretch).
    const mainH = plan.oneStageAtATime ? stageEl.offsetHeight : main.offsetHeight;
    // Rows that can use free height (charts, long tables, timelines).
    const rows = new Set([...stageEl.querySelectorAll<HTMLElement>('[data-grow]')].map((n) => (n.closest('[data-wid]') as HTMLElement | null)?.offsetTop ?? -1));
    rows.delete(-1);
    const canGrow = plan.oneStageAtATime && rows.size > 0;
    // Rail: keep the ranked cards that fit beside the main column — or the first screen when the step can grow to meet it.
    let rail: string[] | null = null, railH = 0;
    const railEl = railRef.current;
    if (railEl) {
      const top = railEl.getBoundingClientRect().top;
      const cards = [...railEl.querySelectorAll<HTMLElement>('[data-wid]')];
      // Never past the first screen unless the main column is longer; a short main column still lets the rail fill that screen.
      // A step that can grow will meet the rail's end, so the rail may run a little past the first screen (the step grows
      // to end level with it). Cards go in rank order; one too tall for the space left is skipped for a smaller one
      // after it, so the rail ends near the step instead of stopping early (skipped ones stay under "Show more").
      const cap = Math.max((canGrow ? mainH : main.offsetHeight) + 32, avail) + (canGrow ? 160 : 0);
      const gap = cards.length > 1 ? cards[1].getBoundingClientRect().top - cards[0].getBoundingClientRect().bottom : 10;
      let y = cards.length ? cards[0].getBoundingClientRect().top - top : 0;
      rail = [];
      railInfo.current = new Map(cards.map((c) => [c.dataset.wid!, { h: c.offsetHeight, spark: !!c.querySelector('.kind-kpi .kpi > .sparkline') || (c.matches('.kind-kpi') && !!c.querySelector('.kpi > .sparkline')) }]));
      for (const c of cards) {
        if (rail.length && y + c.offsetHeight > cap) continue;
        rail.push(c.dataset.wid!); railH = y + c.offsetHeight; y = railH + gap;
      }
    }
    // Grow: share the free height between those rows. Step view shows only this step's own widgets: each short
    // step carries a chart or list of its own that takes the spare height (never the next step's widgets).
    const extra = Math.max(avail, railH) - mainH;
    const grow = canGrow && extra > 24 ? Math.min(640, Math.floor(extra / rows.size)) : 0;
    // A task with only a few side cards leaves the rail short of the step: their sparklines take the rest.
    let spark = 0;
    if (railEl && rail && plan.oneStageAtATime) {
      const end = Math.max(avail, railH, canGrow ? mainH : main.offsetHeight) - (rail.length < railInfo.current.size ? 40 : 0);
      const sparks = rail.filter((id) => railInfo.current.get(id)?.spark).length;
      if (sparks && end - railH > 40) spark = Math.min(84, Math.floor((end - railH) / sparks));
    }
    setFit({ ...fit, phase: 'trim', rail, grow, spark });
  });
  const layoutKey = `${live.grow}|${viewport.w}|${plan.density}`;

  const frame = (w: PlannedWidget, cols: number, opts: { stretch?: boolean; hero?: boolean; minHeight?: number; extra?: number; hideTitle?: boolean } = {}) => (
    <WidgetFrame key={w.id} w={w} span={tracks(w, cols)} stretch={opts.stretch} hero={opts.hero} minHeight={opts.minHeight} extra={opts.extra} hideTitle={opts.hideTitle}
      props={{ ...widgetProps, variant: w.variant, wide: cols >= 3 && tracks(w, cols) === 12 }} handlers={handlers} rated={ratings[w.id]} />
  );
  /** Renders a packed widget list as grid rows and masonry blocks. */
  const layout = (ws: PlannedWidget[], cols: number, heroFirst = false, stageLabel?: string) => {
    const quietTitle = (w: PlannedWidget) => !!stageLabel && w === ws[0] && repeatsStage(stageLabel, w.title);
    return toBlocks(ws, cols).map((b, i) => b.kind === 'masonry'
      ? <Masonry key={`m${i}`} ws={b.ws} render={(w) => frame(w, cols, { hideTitle: quietTitle(w) })} />
      : <GridRows key={`g${i}`} rows={b.rows} cols={cols} layoutKey={layoutKey}
        render={(w, o) => frame(w, cols, { ...o, hero: heroFirst && w === ws[0] && w.kind === 'kpi', hideTitle: quietTitle(w) })} />);
  };

  if (plan.mode !== 'workflow') {
    return <main id="main" className="canvas"><div className="blocks">{layout(plan.stages[0].widgets, plan.columns, true)}</div></main>;
  }

  const n = plan.stages.length;
  const stages = plan.oneStageAtATime ? [plan.stages[activeStage]].filter(Boolean) : plan.stages;
  const bottomNav = plan.navigation === 'stepper-bottom';
  /** Desktop step view: the sticky step bar carries the step's name, hint and Previous / Next. */
  const barNav = plan.oneStageAtATime && !bottomNav;
  const rail = live.more || !live.rail ? plan.supporting : plan.supporting.filter((w) => live.rail!.includes(w.id));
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
            return (
              <section key={s.id} ref={(el) => { refs.current[i] = el; }} className={`stage ${i === activeStage ? 'active' : ''} ${done ? 'done' : ''} ${s.actionable ? 'actionable' : ''} ${barNav ? 'in-bar' : ''}`}
                aria-labelledby={`stage-${s.id}`} onPointerDownCapture={() => { if (i !== activeStage && !plan.oneStageAtATime) { quiet.current = true; setStage(i); } }}>
                {barNav
                  // Step view: the sticky step bar is this step's heading; the h2 stays for screen readers and focus.
                  ? <h2 id={`stage-${s.id}`} tabIndex={-1} className="sr-only">Step {i + 1} of {n}: {s.label}</h2>
                  : (
                    <header className="stage-head">
                      <span className="stage-num" aria-hidden>{done ? <Icon name="check" size={14} /> : i + 1}</span>
                      <div className="grow">
                        {plan.oneStageAtATime && <div className="stage-count small num">Step {i + 1} of {n}</div>}
                        <h2 id={`stage-${s.id}`} tabIndex={-1}>{s.label}</h2>
                        <p className="muted small">{s.hint}</p>
                      </div>
                    </header>
                  )}
                <HasRegionBreakdownContext.Provider value={s.widgets.some((w) => w.id === 'region_breakdown')}>
                  <div className="blocks">{layout(s.widgets, plan.columns, false, s.label)}</div>
                </HasRegionBreakdownContext.Provider>
                {plan.oneStageAtATime && bottomNav && next && (
                  <button className="btn wide" onClick={() => { if (!s.actionable) completeStage(s.id); setStage(i + 1); }}>Continue to {next.label} <Icon name="arrowRight" size={14} /></button>
                )}
              </section>
            );
          })}
          {pinnedBlock}
        </main>
      </GrowContext.Provider>
      {plan.supporting.length > 0 && (
        <aside className="rail" ref={railRef} aria-label="Supporting context" style={live.spark && !live.more ? { '--rail-spark': `${38 + live.spark}px` } as CSSProperties : undefined}>
          <div className="rail-title muted small" title="Ranked for this task">Supporting context</div>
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
