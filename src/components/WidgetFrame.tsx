import { useState } from 'react';
import type { PlannedWidget } from '../engine/planner';
import { WIDGETS, type WidgetProps } from '../widgets/registry';
import { META } from '../engine/catalog';
import { Icon } from './Icons';
import { GrowContext, useGrow } from '../widgets/space';

export interface FrameHandlers {
  onInteract: (id: string) => void;
  onPin: (id: string) => void;
  onHide: (id: string) => void;
  onRate: (id: string, delta: number) => void;
}

/**
 * `stretch`: KPI cards in a row of KPIs keep equal heights. `minHeight`: set once per layout when a shorter
 * card with growable content shares a row with a taller one (its chart / sparkline takes the extra space).
 */
export function WidgetFrame({ w, span, stretch, hero, minHeight, extra = 0, hideTitle, props, handlers, rated }: { w: PlannedWidget; span: number; stretch?: boolean; hero?: boolean; minHeight?: number; extra?: number; hideTitle?: boolean; props: WidgetProps; handlers: FrameHandlers; rated?: number }) {
  const [why, setWhy] = useState(false);
  const [tools, setTools] = useState(false);
  const grow = useGrow();
  const Body = WIDGETS[w.id];
  const top = [...w.reasons].sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)).slice(0, 5);
  const sub = w.sub ?? META[w.id]?.sub;
  const timed = META[w.id]?.timed && props.scope.timeLabel;
  return (
    <section
      className={`widget kind-${w.kind} ${w.kind === 'kpi' && w.id !== 'impact_summary' && w.id !== 'merchant_profile' ? 'lift' : ''} ${w.primary ? 'primary' : ''} ${w.pinned ? 'pinned' : ''} ${w.half ? 'half' : ''} ${stretch ? 'stretch' : ''} ${minHeight ? 'filled' : ''} ${hero ? 'hero' : ''} ${hideTitle ? 'no-title' : ''}`} data-wid={w.id}
      style={{ gridColumn: `span ${span}`, viewTransitionName: `w-${w.id}`, ...(minHeight ? { minHeight } : {}) } as React.CSSProperties}
      aria-labelledby={`h-${w.id}`}
      // Passive signal for implicit-intent suggestions only; it does not affect this widget's priority.
      onPointerDownCapture={() => handlers.onInteract(w.id)}
    >
      <header className="widget-head">
        <div className={`widget-titles ${hideTitle ? 'sr-only' : ''}`}>
          <h3 id={`h-${w.id}`} tabIndex={-1}>{w.title}</h3>
          {sub && props.variant !== 'compact' && <div className="widget-sub">{sub}{timed ? ` · ${timed}` : ''}</div>}
        </div>
        <div className={`widget-tools ${tools ? 'open' : ''}`} role="toolbar" aria-label={`${w.title} options`}>
          <button className="tool tool-more" onClick={() => setTools(!tools)} aria-expanded={tools} aria-label={`${w.title} actions`} title="Actions"><Icon name={tools ? 'x' : 'more'} /></button>
          <button className={`tool ${why ? 'on' : ''}`} onClick={() => setWhy(!why)} aria-expanded={why} title="Why is this here?" aria-label="Why is this here?"><Icon name="help" /></button>
          <button className={`tool ${rated && rated > 0 ? 'on' : ''}`} onClick={() => handlers.onRate(w.id, 1)} title="More useful for this task" aria-label="Rate useful"><Icon name="thumbUp" /></button>
          <button className={`tool ${rated && rated < 0 ? 'on' : ''}`} onClick={() => handlers.onRate(w.id, -1)} title="Less useful for this task" aria-label="Rate not useful"><Icon name="thumbDown" /></button>
          <button className={`tool ${w.pinned ? 'on' : ''}`} onClick={() => handlers.onPin(w.id)} title={w.pinned ? 'Unpin' : 'Always show for this task'} aria-pressed={w.pinned} aria-label="Pin"><Icon name="pin" /></button>
          <button className="tool" onClick={() => handlers.onHide(w.id)} title="Hide for this task (moves to Hidden)" aria-label="Hide"><Icon name="x" /></button>
        </div>
      </header>
      {why && (
        <div className="why">
          <div className="small"><strong>Relevance score {w.score.toFixed(1)}</strong>{w.primary ? ' · primary in this step' : ''} · {w.half ? 'paired, half row' : `span ${w.span}`} · {w.variant} view</div>
          <ul>{top.map((r) => <li key={r.label} className="small"><span className={r.delta >= 0 ? 'tone-good' : 'tone-bad'}>{r.delta >= 0 ? '+' : ''}{r.delta}</span> {r.label}</li>)}</ul>
        </div>
      )}
      <div className="widget-body">
        {/* Extra height from evening out a row turns into more table / timeline rows for this card only. */}
        <GrowContext.Provider value={grow + extra}>{Body ? <Body {...props} /> : <em>Unknown widget</em>}</GrowContext.Provider>
      </div>
    </section>
  );
}
