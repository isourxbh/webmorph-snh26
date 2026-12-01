import { useEffect, useRef } from 'react';
import type { LayoutPlan } from '../engine/planner';
import type { WidgetProps } from '../widgets/registry';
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

export function Canvas({ plan, widgetProps, handlers, ratings, activeStage, completed, setStage, completeStage, reducedMotion }: CanvasProps) {
  const refs = useRef<(HTMLElement | null)[]>([]);
  const mainRef = useRef<HTMLElement>(null);
  const first = useRef(true);
  const skipScroll = useRef(false);
  const select = (i: number, scroll: boolean) => { skipScroll.current = !scroll; setStage(i); };

  // Navigating steps: scroll the step into view (all-steps), or back to the top of the canvas (step view).
  useEffect(() => {
    if (first.current || skipScroll.current) { first.current = false; skipScroll.current = false; return; }
    const behavior = reducedMotion ? 'auto' : 'smooth';
    if (!plan.oneStageAtATime) { refs.current[activeStage]?.scrollIntoView({ behavior, block: 'start' }); return; }
    const top = mainRef.current?.getBoundingClientRect().top ?? 0;
    if (top < 0) window.scrollTo({ top: window.scrollY + top - 72, behavior });
  }, [activeStage, plan.oneStageAtATime, reducedMotion]);

  // A 12-track grid: 1–4 planner columns, paired halves and KPI cards sharing a row evenly all land on whole tracks.
  const tracks = (w: LayoutPlan['supporting'][number], cols: number) =>
    w.share ? Math.round(12 * w.share) : w.half ? 6 : (Math.min(w.span, cols) * 12) / cols;
  const grid = (ws: LayoutPlan['supporting'], cols: number) => (
    <div className="grid">
      {ws.map((w) => <WidgetFrame key={w.id} w={w} span={tracks(w, cols)} stretch={w.kind === 'kpi' && (plan.mode === 'dashboard' || !!w.share)}
        props={{ ...widgetProps, variant: w.variant }} handlers={handlers} rated={ratings[w.id]} />)}
    </div>
  );

  if (plan.mode !== 'workflow') {
    return <main id="main" className="canvas">{grid(plan.stages[0].widgets, plan.columns)}</main>;
  }

  const n = plan.stages.length;
  const stages = plan.oneStageAtATime ? [plan.stages[activeStage]].filter(Boolean) : plan.stages;
  const bottomNav = plan.navigation === 'stepper-bottom';
  return (
    <div className={`workspace ${plan.supporting.length ? 'with-rail' : ''}`}>
      <main id="main" ref={mainRef} className={`canvas ${plan.oneStageAtATime ? 'step-mode' : ''}`}>
        {stages.map((s) => {
          const i = plan.stages.indexOf(s);
          const done = completed.includes(s.id);
          const next = plan.stages[i + 1];
          const prev = plan.stages[i - 1];
          return (
            <section key={s.id} ref={(el) => { refs.current[i] = el; }} className={`stage ${i === activeStage ? 'active' : ''} ${done ? 'done' : ''} ${s.actionable ? 'actionable' : ''}`}
              aria-labelledby={`stage-${s.id}`} style={{ viewTransitionName: `stage-${i}` } as React.CSSProperties} onPointerDownCapture={() => i !== activeStage && select(i, false)}>
              <header className="stage-head">
                <span className="stage-num" aria-hidden>{done ? <Icon name="check" size={14} /> : i + 1}</span>
                <div className="grow">
                  {plan.oneStageAtATime && <div className="stage-count small num">Step {i + 1} of {n}</div>}
                  <h2 id={`stage-${s.id}`}>{s.label}</h2>
                  <p className="muted small">{s.hint}</p>
                </div>
                {next && !plan.oneStageAtATime && (
                  <button className="btn ghost sm" onClick={() => { completeStage(s.id); setStage(i + 1); }}>{done ? 'Next' : 'Mark done'}: {next.label} <Icon name="arrowRight" size={14} /></button>
                )}
              </header>
              {grid(s.widgets, plan.columns)}
              {plan.oneStageAtATime && bottomNav && next && (
                <button className="btn wide" onClick={() => { completeStage(s.id); setStage(i + 1); }}>Continue to {next.label} <Icon name="arrowRight" size={14} /></button>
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
                    ? <button className="btn" onClick={() => { completeStage(s.id); setStage(i + 1); }}>Next step <Icon name="arrowRight" size={14} /></button>
                    : <span className={`pill ${done ? 'tone-good' : 'tone-neutral'}`}><span className="pill-dot" aria-hidden />{done ? 'Workflow complete' : 'Final step'}</span>}
                </footer>
              )}
            </section>
          );
        })}
      </main>
      {plan.supporting.length > 0 && (
        <aside className="rail" aria-label="Supporting context">
          <div className="rail-title muted small">Supporting context · ranked for this task</div>
          {grid(plan.supporting.map((w) => ({ ...w, span: 1, half: false, variant: w.variant === 'text' ? 'text' : w.kind === 'kpi' ? 'full' : 'compact' })), 1)}
        </aside>
      )}
    </div>
  );
}
