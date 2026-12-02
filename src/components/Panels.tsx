import { useState, type ReactNode } from 'react';
import type { IntentResult } from '../engine/detect';
import { INTENTS, INTENT_LIST, type IntentId } from '../engine/intents';
import type { LayoutPlan, PlannedWidget } from '../engine/planner';
import type { A11yPrefs, Density, Device, UIContext } from '../engine/context';
import type { Entities, Urgency } from '../engine/entities';
import { Icon } from './Icons';

export type Theme = 'dark' | 'light';
export type Accent = 'amber' | 'emerald' | 'indigo';
export const ACCENTS: [Accent, string][] = [['amber', 'Amber'], ['emerald', 'Emerald'], ['indigo', 'Indigo']];

export function Drawer({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside className="drawer" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === 'Escape' && onClose()}>
        <header className="drawer-head"><h2>{title}</h2><button className="icon-btn" onClick={onClose} aria-label="Close" autoFocus><Icon name="x" /></button></header>
        <div className="drawer-body">{children}</div>
      </aside>
    </div>
  );
}

/** "Why this layout?" — full transparency into detection, context and prioritisation. */
export function ExplainPanel({ result, plan, ctx, onClose }: { result: IntentResult | null; plan: LayoutPlan; ctx: UIContext; onClose: () => void }) {
  const max = Math.max(1, ...(result?.ranked.map((r) => r.score) ?? [1]));
  const placed: [string, PlannedWidget][] = [
    ...plan.stages.flatMap((s) => s.widgets.map((w) => [s.label, w] as [string, PlannedWidget])),
    ...plan.supporting.map((w) => ['Supporting', w] as [string, PlannedWidget]),
    ...plan.pinned.map((w) => ['Pinned (main canvas)', w] as [string, PlannedWidget]),
    ...plan.tray.map((w) => [w.hiddenBy === 'user' ? 'Hidden by you' : 'Auto-hidden', w] as [string, PlannedWidget]),
  ];
  return (
    <Drawer title="Why this layout?" onClose={onClose}>
      <h3>1 · Intent detection</h3>
      {result ? (
        <>
          <p className="small">Request: <q>{result.query}</q> → <strong>{INTENTS[plan.intent].label}</strong> ({(result.confidence * 100).toFixed(0)}% confidence)</p>
          <ul className="explain-rank">
            {result.ranked.slice(0, 5).map((r) => (
              <li key={r.intent}>
                <div className="row between small"><span className="row gap"><Icon name={INTENTS[r.intent].icon} size={14} /> {INTENTS[r.intent].label}</span><span className="mono">{r.score.toFixed(1)}</span></div>
                <div className="bar"><div className={`bar-fill tone-${r.intent === plan.intent ? 'accent' : 'neutral'}`} style={{ width: `${(r.score / max) * 100}%` }} /></div>
                <div className="muted small">{r.evidence.map((e) => `${e.term} (+${e.weight.toFixed(1)})`).join(' · ')}</div>
              </li>
            ))}
          </ul>
        </>
      ) : <p className="small muted">No request yet — showing the default dashboard.</p>}

      <h3>2 · Context signals</h3>
      <ul className="kv small">
        <li><span>Device</span><strong>{ctx.device} · {ctx.width}px · {ctx.pointer} pointer</strong></li>
        <li><span>Urgency</span><strong>{['calm', 'elevated', 'critical'][plan.urgency]}{result?.entities.urgencyTerms.length ? ` (“${result.entities.urgencyTerms.join('”, “')}”)` : ''}</strong></li>
        <li><span>Accessibility</span><strong>{Object.entries(ctx.a11y).filter(([, v]) => v).map(([k]) => k).join(', ') || 'defaults'}</strong></li>
        <li><span>Layout</span><strong>{plan.columns} columns · {plan.density} density · {plan.navigation}</strong></li>
      </ul>

      <h3>3 · Decisions</h3>
      <ol className="small decisions">{plan.decisions.map((d) => <li key={d}>{d}</li>)}</ol>

      <h3>4 · Component prioritisation</h3>
      <div className="table-wrap">
        <table className="small">
          <thead><tr><th>Widget</th><th>Placed in</th><th>Score</th><th>Strongest reasons</th></tr></thead>
          <tbody>
            {placed.map(([where, w]) => (
              <tr key={where + w.id} className={w.hiddenBy ? 'muted' : ''}>
                <td>{w.title}</td><td>{w.half ? `${where} · ½ row` : w.share ? `${where} · shares row` : where}</td><td className="mono">{w.score.toFixed(1)}</td>
                <td>{[...w.reasons].sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)).slice(0, 2).map((r) => `${r.delta > 0 ? '+' : ''}${r.delta} ${r.label}`).join('; ')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Drawer>
  );
}

export interface SimState {
  device: 'auto' | Device;
  urgency: 'auto' | Urgency;
  density: 'auto' | Density;
  a11y: Partial<A11yPrefs>;
}

export function SimulatorPanel({ sim, setSim, env, theme, setTheme, accent, setAccent, onResetLearning, onResetData, onClose }: {
  sim: SimState; setSim: (s: SimState) => void; env: UIContext; theme: Theme; setTheme: (t: Theme) => void;
  accent: Accent; setAccent: (a: Accent) => void; onResetLearning: () => void; onResetData: () => void; onClose: () => void;
}) {
  const seg = <T extends string | number>(label: string, value: T, options: [T, ReactNode][], on: (v: T) => void) => (
    <fieldset className="seg">
      <legend>{label}</legend>
      <div className="seg-opts">
        {options.map(([v, l]) => <button key={String(v)} className={value === v ? 'on' : ''} aria-pressed={value === v} onClick={() => on(v)}>{l}</button>)}
      </div>
    </fieldset>
  );
  const a11y = (k: keyof A11yPrefs, label: string, hint: string) => (
    <label className="toggle-row">
      <input type="checkbox" checked={sim.a11y[k] ?? env.a11y[k]} onChange={(e) => setSim({ ...sim, a11y: { ...sim.a11y, [k]: e.target.checked } })} />
      <span><strong>{label}</strong><span className="muted small"> — {hint}</span></span>
    </label>
  );
  return (
    <Drawer title="Context" onClose={onClose}>
      <p className="small muted">WebMorph reads these signals from your browser automatically. Override them here to watch the interface re-plan itself.</p>
      {seg('Theme', theme, [['dark', 'Dark'], ['light', 'Light']], setTheme)}
      {seg('Accent', accent, ACCENTS.map(([a, l]) => [a, <><span className={`accent-dot accent-${a}`} aria-hidden />{l}</>]), setAccent)}
      {seg('Device', sim.device, [['auto', `Auto (${env.device})`], ['desktop', 'Desktop'], ['tablet', 'Tablet'], ['mobile', 'Phone']], (device) => setSim({ ...sim, device }))}
      {seg('Urgency', sim.urgency, [['auto', 'From request'], [0, 'Calm'], [1, 'Elevated'], [2, 'Critical']], (urgency) => setSim({ ...sim, urgency }))}
      {seg('Density', sim.density, [['auto', 'Auto'], ['compact', 'Compact'], ['comfortable', 'Comfortable'], ['spacious', 'Spacious']], (density) => setSim({ ...sim, density }))}
      <fieldset className="seg">
        <legend>Accessibility</legend>
        {a11y('largeText', 'Large text', 'bigger type, fewer columns')}
        {a11y('highContrast', 'High contrast', 'stronger borders and colours')}
        {a11y('reducedMotion', 'Reduced motion', 'no morph animation')}
        {a11y('screenReader', 'Screen-reader friendly', 'charts become data tables')}
      </fieldset>
      <fieldset className="seg">
        <legend>Reset</legend>
        <div className="row gap wrap">
          <button className="btn ghost sm" onClick={onResetLearning}>Forget what I taught it</button>
          <button className="btn ghost sm" onClick={onResetData}>Reset demo data</button>
        </div>
      </fieldset>
    </Drawer>
  );
}

/**
 * The "Hidden" drawer. Widgets are never deleted: they are either hidden by you (✕ on a widget)
 * or auto-hidden because the focused workflow for this task does not need them.
 */
export function TrayPanel({ plan, onRestore, onClose }: { plan: LayoutPlan; onRestore: (id: string) => void; onClose: () => void }) {
  const mine = plan.tray.filter((w) => w.hiddenBy === 'user');
  const auto = [...plan.tray.filter((w) => w.hiddenBy !== 'user')].sort((a, b) => b.score - a.score);
  const row = (w: PlannedWidget) => (
    <li key={w.id} className="tray-item">
      <div className="grow">
        <div className="row gap"><strong>{w.title}</strong><span className={`tray-badge ${w.hiddenBy === 'user' ? 'user' : 'auto'}`}>{w.hiddenBy === 'user' ? 'by you' : 'auto'}</span></div>
        <div className="muted small">{w.hiddenWhy ?? 'Lower relevance for this task'} · relevance <span className="num">{w.score.toFixed(1)}</span></div>
      </div>
      <button className="btn ghost sm" onClick={() => onRestore(w.id)}>Bring back</button>
    </li>
  );
  return (
    <Drawer title={`Hidden widgets · ${plan.tray.length}`} onClose={onClose}>
      <p className="small muted">Nothing here is deleted. Bring a widget back and WebMorph keeps it on screen for “{plan.label}” from now on.</p>
      <section className="tray-group">
        <h3><Icon name="x" size={12} /> Hidden by you · <span className="num">{mine.length}</span></h3>
        {mine.length ? <ul className="tray-list">{mine.map(row)}</ul> : <p className="small muted">You haven't hidden anything for this task. Use <Icon name="x" size={12} className="inline-icon" label="Hide" /> on any widget to move it here.</p>}
      </section>
      <section className="tray-group">
        <h3><Icon name="layers" size={12} /> Auto-hidden for this task · <span className="num">{auto.length}</span></h3>
        <p className="small muted">{plan.mode === 'workflow'
          ? `A focused “${plan.label}” workflow shows only what each step needs, plus the most relevant side widgets. Everything else waits here, ranked by relevance.`
          : 'Trimmed from the dashboard for this situation, ranked by relevance.'}</p>
        {auto.length > 0 && <ul className="tray-list">{auto.map(row)}</ul>}
      </section>
    </Drawer>
  );
}

/** Shown when confidence is low (or the user says "wrong task"): ask instead of guessing. */
export function ClarifyCard({ query, result, onPick, onDismiss, reason }: {
  query: string; result: IntentResult | null; onPick: (i: IntentId) => void; onDismiss: () => void; reason: 'unsure' | 'wrong';
}) {
  const ranked = result?.ranked.map((r) => r.intent).filter((i) => !(reason === 'wrong' && i === result?.intent)) ?? [];
  const rest = INTENT_LIST.map((d) => d.id).filter((i) => !ranked.includes(i) && !(reason === 'wrong' && i === result?.intent));
  return (
    <div className="clarify" role="alertdialog" aria-label="Clarify your request">
      <div className="grow">
        <strong>{reason === 'wrong' ? 'Sorry — what were you trying to do?' : `I'm not sure what “${query}” means yet.`}</strong>
        <span className="muted small"> Pick one and I'll remember it for next time.</span>
        {reason === 'unsure' && result?.clarifyReason && <div className="muted small">Asking because: {result.clarifyReason}.</div>}
        <div className="chips">
          {ranked.slice(0, 3).map((i) => <button key={i} className="chip on" onClick={() => onPick(i)}><Icon name={INTENTS[i].icon} size={12} /> {INTENTS[i].label}</button>)}
          {rest.map((i) => <button key={i} className="chip" onClick={() => onPick(i)}><Icon name={INTENTS[i].icon} size={12} /> {INTENTS[i].label}</button>)}
        </div>
      </div>
      <button className="icon-btn" onClick={onDismiss} aria-label="Dismiss"><Icon name="x" /></button>
    </div>
  );
}

export function ContextBar({ plan, entities, confidence, notices = [], onRemoveMention, onExplain, onHome, onRate, rated }: {
  plan: LayoutPlan; entities: Entities; confidence: number | null; notices?: string[];
  onRemoveMention: (i: number) => void; onExplain: () => void; onHome: () => void;
  onRate: (v: 1 | -1, reason?: 'cluttered' | 'missing' | 'wrong-task') => void; rated: 1 | -1 | 0;
}) {
  const [asking, setAsking] = useState(false);
  return (
    <div className={`contextbar urgency-${plan.urgency}`}>
      <div className="ctx-main">
        <span className="ctx-icon" aria-hidden><Icon name={plan.icon} size={18} /></span>
        <div>
          <div className="ctx-headline">{plan.headline}</div>
          <div className="chips">
            {plan.mode !== 'dashboard' && plan.scope.timeLabel && !entities.timeExplicit && <span className="chip static" title="Default window for this task">{plan.scope.timeLabel} (default)</span>}
            {entities.mentions.map((m, i) => (
              <button key={i} className="chip removable" onClick={() => onRemoveMention(i)} aria-label={`Remove filter ${m.label}`}>{m.label} <Icon name="x" size={12} /></button>
            ))}
            {confidence !== null && <span className="small muted">{confidence < 0 ? 'task chosen by you' : `intent confidence ${(confidence * 100).toFixed(0)}%`}</span>}
          </div>
          {[...(entities.ignored?.map((n) => n.note) ?? []), ...notices].map((n) => <div key={n} className="ctx-notice" role="note"><Icon name="info" size={14} /> {n}</div>)}
        </div>
      </div>
      <div className="ctx-actions">
        {plan.intent !== 'overview' && <button className="btn ghost sm" onClick={onHome}><Icon name="arrowLeft" size={14} /> Overview</button>}
        <button className="btn ghost sm" onClick={onExplain}>Why this layout?</button>
        <span className="rate" role="group" aria-label="Rate this layout">
          <span className="small muted hide-sm">Layout helpful?</span>
          <button className={`tool ${rated === 1 ? 'on' : ''}`} onClick={() => { onRate(1); setAsking(false); }} aria-label="Layout helpful"><Icon name="thumbUp" /></button>
          <button className={`tool ${rated === -1 ? 'on' : ''}`} onClick={() => setAsking(!asking)} aria-expanded={asking} aria-label="Layout not helpful"><Icon name="thumbDown" /></button>
        </span>
        {asking && (
          <div className="popover" role="menu">
            <button role="menuitem" onClick={() => { onRate(-1, 'cluttered'); setAsking(false); }}>Too cluttered — show less</button>
            <button role="menuitem" onClick={() => { onRate(-1, 'missing'); setAsking(false); }}>Something's missing — show more</button>
            <button role="menuitem" onClick={() => { onRate(-1, 'wrong-task'); setAsking(false); }}>Wrong task — that's not what I meant</button>
          </div>
        )}
      </div>
    </div>
  );
}
