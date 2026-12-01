import { useEffect, useRef } from 'react';
import type { LayoutPlan } from '../engine/planner';
import type { WidgetProps } from '../widgets/registry';
import { WidgetFrame, type FrameHandlers } from './WidgetFrame';
import { Icon } from './Icons';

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
export function WorkflowNav({ plan, activeStage, completed, setStage, position }: Pick<CanvasProps, 'plan' | 'activeStage' | 'completed' | 'setStage'> & { position: 'top' | 'bottom' }) {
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
    </nav>
  );
}

export function Canvas({ plan, widgetProps, handlers, ratings, activeStage, completed, setStage, completeStage, reducedMotion }: CanvasProps) {
  const refs = useRef<(HTMLElement | null)[]>([]);
  const first = useRef(true);
  const skipScroll = useRef(false);
  const select = (i: number, scroll: boolean) => { skipScroll.current = !scroll; setStage(i); };

  // Scroll the active step into view when the user navigates (not on first render).
  useEffect(() => {
    if (first.current || skipScroll.current) { first.current = false; skipScroll.current = false; return; }
    if (!plan.oneStageAtATime) refs.current[activeStage]?.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' });
  }, [activeStage, plan.oneStageAtATime, reducedMotion]);

  const grid = (ws: LayoutPlan['supporting'], cols: number) => (
    <div className="grid" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
      {ws.map((w) => <WidgetFrame key={w.id} w={w} props={{ ...widgetProps, variant: w.variant }} handlers={handlers} rated={ratings[w.id]} />)}
    </div>
  );

  if (plan.mode === 'dashboard') {
    return <main id="main" className="canvas">{grid(plan.stages[0].widgets, plan.columns)}</main>;
  }

  const stages = plan.oneStageAtATime ? [plan.stages[activeStage]].filter(Boolean) : plan.stages;
  return (
    <div className={`workspace ${plan.supporting.length ? 'with-rail' : ''}`}>
      <main id="main" className="canvas">
        {stages.map((s) => {
          const i = plan.stages.indexOf(s);
          const done = completed.includes(s.id);
          const next = plan.stages[i + 1];
          return (
            <section key={s.id} ref={(el) => { refs.current[i] = el; }} className={`stage ${i === activeStage ? 'active' : ''} ${done ? 'done' : ''} ${s.actionable ? 'actionable' : ''}`}
              aria-labelledby={`stage-${s.id}`} style={{ viewTransitionName: `stage-${i}` } as React.CSSProperties} onPointerDownCapture={() => i !== activeStage && select(i, false)}>
              <header className="stage-head">
                <span className="stage-num" aria-hidden>{done ? <Icon name="check" size={14} /> : i + 1}</span>
                <div className="grow">
                  <h2 id={`stage-${s.id}`}>{s.label}</h2>
                  <p className="muted small">{s.hint}</p>
                </div>
                {next && !plan.oneStageAtATime && (
                  <button className="btn ghost sm" onClick={() => { completeStage(s.id); setStage(i + 1); }}>{done ? 'Next' : 'Mark done'}: {next.label} <Icon name="arrowRight" size={14} /></button>
                )}
              </header>
              {grid(s.widgets, plan.columns)}
              {plan.oneStageAtATime && next && (
                <button className="btn wide" onClick={() => { completeStage(s.id); setStage(i + 1); }}>Continue to {next.label} <Icon name="arrowRight" size={14} /></button>
              )}
            </section>
          );
        })}
      </main>
      {plan.supporting.length > 0 && (
        <aside className="rail" aria-label="Supporting context">
          <div className="rail-title muted small">Supporting context · ranked for this task</div>
          {grid(plan.supporting.map((w) => ({ ...w, span: 1, variant: w.variant === 'text' ? 'text' : w.kind === 'kpi' ? 'full' : 'compact' })), 1)}
        </aside>
      )}
    </div>
  );
}
