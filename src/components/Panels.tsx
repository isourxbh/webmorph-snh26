import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Database } from '../data/types';
import { ago, inr, type Scope } from '../data/query';
import { todayWindow } from '../data/generate';
import { duration, incidentStatus } from '../data/incident';
import type { SavedWorkspace } from '../data/workspaces';
import { rootCauseOf } from '../widgets/registry';
import type { IntentResult } from '../engine/detect';
import { INTENTS, INTENT_LIST, type IntentId } from '../engine/intents';
import type { LayoutPlan, PlannedWidget } from '../engine/planner';
import type { A11yPrefs, Density, Device, UIContext } from '../engine/context';
import type { Entities, Urgency } from '../engine/entities';
import { Icon } from './Icons';

export type Theme = 'dark' | 'light';
export type Accent = 'amber' | 'emerald' | 'indigo';
export const ACCENTS: [Accent, string][] = [['amber', 'Amber'], ['emerald', 'Emerald'], ['indigo', 'Indigo']];

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Modal side panel. Focus moves in (to Close), Tab and Shift+Tab stay inside, Escape closes from anywhere,
 * and on close focus returns to whatever opened it — so keyboard users resume exactly where they were.
 */
export function Drawer({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  // Captured during the first render — before autoFocus moves focus to Close — so it is the real opener.
  const [opener] = useState(() => (document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null));
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = ref.current;
      if (!el) return;
      if (e.key === 'Escape') { e.preventDefault(); close.current(); return; }
      if (e.key !== 'Tab') return;
      const items = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.offsetParent !== null || x === document.activeElement);
      if (!items.length) return;
      const first = items[0], last = items[items.length - 1];
      const inside = el.contains(document.activeElement);
      if (e.shiftKey && (!inside || document.activeElement === first)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (!inside || document.activeElement === last)) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      // Only when the drawer really closes (not a dev-mode remount) and focus would otherwise be lost.
      requestAnimationFrame(() => { if (!ref.current?.isConnected && opener?.isConnected && !document.querySelector('.drawer')) opener.focus({ preventScroll: true }); });
    };
  }, [opener]);
  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside ref={ref} className="drawer" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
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
          <button className="btn ghost sm" onClick={onResetData}>Reset scenario & demo data</button>
        </div>
        <p className="small muted">The simulation (payments, your actions, receipts, the incident) is saved in this browser and survives reloads for 6 hours.</p>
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

/**
 * The task header: what you're doing (24 px title), its scope (removable chips), and the layout controls.
 * Together with the step bar right below it, this is one compact header.
 */
export function ContextBar({ plan, entities, confidence, notices = [], onRemoveMention, onExplain, onHome, onRate, rated, onSave }: {
  plan: LayoutPlan; entities: Entities; confidence: number | null; notices?: string[];
  onRemoveMention: (i: number) => void; onExplain: () => void; onHome: () => void;
  onRate: (v: 1 | -1, reason?: 'cluttered' | 'missing' | 'wrong-task') => void; rated: 1 | -1 | 0; onSave: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const size = plan.mode === 'workflow' ? `${plan.stages.length} steps` : `${plan.stages[0]?.widgets.length ?? 0} widgets`;
  return (
    <div className={`contextbar urgency-${plan.urgency}`}>
      <div className="ctx-main">
        <span className="ctx-icon" aria-hidden><Icon name={plan.icon} size={20} /></span>
        <div className="ctx-text">
          <h1 className="ctx-title">{plan.verb}</h1>
          <div className="chips ctx-meta">
            {plan.scope.timeLabel && !entities.timeExplicit && <span className="chip static" title={plan.mode === 'dashboard' ? 'Window' : 'Default window for this task'}><Icon name="clock" size={12} /> {plan.scope.timeLabel}{plan.mode !== 'dashboard' ? ' (default)' : ''}</span>}
            {entities.mentions.map((m, i) => (
              <button key={i} className="chip removable" onClick={() => onRemoveMention(i)} aria-label={`Remove filter ${m.label}`}>{m.label} <Icon name="x" size={12} /></button>
            ))}
            <span className="meta-text">{size}</span>
            {confidence !== null && <span className="meta-text">{confidence < 0 ? 'task chosen by you' : `intent ${(confidence * 100).toFixed(0)}%`}</span>}
          </div>
          {[...(entities.ignored?.map((n) => n.note) ?? []), ...notices].map((n) => <div key={n} className="ctx-notice" role="note"><Icon name="info" size={14} /> {n}</div>)}
        </div>
      </div>
      <div className="ctx-actions">
        {plan.intent !== 'overview' && <button className="btn ghost sm" onClick={onHome}><Icon name="arrowLeft" size={14} /> Overview</button>}
        <button className="btn ghost sm save-btn" onClick={onSave} title="Save this workspace with its scope, step, pins, notes and data"><Icon name="bookmark" size={14} /> <span className="hide-tab">Save</span></button>
        <button className="btn ghost sm" onClick={onExplain}><Icon name="help" size={14} /> <span className="hide-tab">Why this layout?</span></button>
        <span className="rate" role="group" aria-label="Rate this layout">
          <span className="small muted hide-md">Helpful?</span>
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

const todayScope = (now: number): Scope => { const w = todayWindow(now); return { from: w.from, to: w.to, timeLabel: w.label, live: true }; };

/**
 * The incident comes first on the overview: what is failing, what it costs, and the one action to take.
 * Critical is shown as an inverted ink banner with a "Critical" tag (its meaning never depends on the accent);
 * once the operator has verified recovery it turns into a quiet "Resolved" summary with the outcome.
 */
export function IncidentBanner({ db, onInvestigate, onReset }: { db: Database; onInvestigate: () => void; onReset: () => void }) {
  const st = incidentStatus(db);
  if (st?.inc.resolvedAt) {
    const inc = st.inc;
    return (
      <section className="incident resolved" aria-label="Resolved incident">
        <span className="incident-tag"><Icon name="check" size={13} /> Resolved</span>
        <div className="incident-text">
          <strong>{inc.id} · {inc.label}</strong>
          <span className="incident-sub">{inc.recovered} payments recovered · verified {duration(inc.resolvedAt! - inc.confirmedAt)} after you confirmed it · {st.evidence.n} new payments on the path, {st.evidence.failed} failed</span>
        </div>
        <div className="incident-actions">
          <button className="btn ghost sm" onClick={onInvestigate}>View timeline</button>
          <button className="btn ghost sm" onClick={onReset}><Icon name="retry" size={13} /> Run the scenario again</button>
        </div>
      </section>
    );
  }
  const critical = db.events.find((e) => e.severity === 'critical' && db.now - e.ts < 4 * 3_600_000);
  if (!critical || db.gateways.every((g) => g.status === 'healthy')) return null;
  const { top, segTx, onset } = rootCauseOf(db, todayScope(db.now));
  const failed = segTx.filter((t) => t.status === 'failed');
  const done = st ? Object.values(st.steps).filter(Boolean).length : 0;
  return (
    <section className="incident critical" aria-label="Critical incident">
      <span className="incident-tag"><span className="incident-pulse" aria-hidden /> Critical</span>
      <div className="incident-text">
        <strong>{critical.title}</strong>
        <span className="incident-sub num">
          {top ? `${failed.length} failed payments in ${top.label} · ${inr(failed.reduce((a, t) => a + t.amount, 0))} at risk` : critical.detail}
          {onset ? ` · started ${ago(onset, db.now)}` : ''}{st ? ` · ${st.inc.id} confirmed, ${done} of 5 steps done` : ''}
        </span>
      </div>
      <div className="incident-actions">
        <button className="btn" onClick={onInvestigate}>{st ? 'Continue the incident' : 'Investigate now'} <Icon name="arrowRight" size={14} /></button>
        <button className="btn ghost sm hide-tab" onClick={onReset} title="Restart the Kestrel incident scenario from the beginning">Reset scenario</button>
      </div>
    </section>
  );
}

/** Saved workspaces: scope, step, pins, notes and a data snapshot — reopened exactly as they were. */
export function WorkspacesPanel({ items, defaultName, onSave, onOpen, onDelete, onClose, error }: {
  items: SavedWorkspace[]; defaultName: string; onSave: (name: string, notes: string) => void; onOpen: (w: SavedWorkspace) => void;
  onDelete: (id: string) => void; onClose: () => void; error?: string;
}) {
  const [name, setName] = useState(defaultName);
  const [notes, setNotes] = useState('');
  const [copied, setCopied] = useState('');
  return (
    <Drawer title={`Workspaces · ${items.length}`} onClose={onClose}>
      <p className="small muted">Save the current task with its scope, active step, pins, notes and a snapshot of the simulation. Opening it rebuilds the exact state that produced its numbers and checkmarks — useful for handing an incident to a colleague.</p>
      <form className="save-form" onSubmit={(e) => { e.preventDefault(); if (name.trim()) { onSave(name.trim(), notes.trim()); setNotes(''); } }}>
        <label className="field">Name<input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required /></label>
        <label className="field">Notes for whoever picks this up<textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Rolled back Kestrel at 14:04; waiting on Meridian Bank to confirm" /></label>
        <button className="btn self-start" type="submit"><Icon name="bookmark" size={14} /> Save current workspace</button>
        {error && <p className="small tone-bad" role="alert">{error}</p>}
      </form>
      <h3>Saved</h3>
      {items.length ? (
        <ul className="ws-list">
          {items.map((w) => (
            <li key={w.id} className="ws-item">
              <div className="row between"><strong>{w.name}</strong><span className="muted small">{ago(w.savedAt, Date.now())}</span></div>
              <div className="muted small">{w.summary.task} · {w.summary.scope} · {w.summary.step}</div>
              {w.notes && <p className="small ws-notes">{w.notes}</p>}
              <div className="row gap wrap">
                <button className="btn sm" onClick={() => onOpen(w)}>Open</button>
                <button className="btn ghost sm" onClick={() => { navigator.clipboard?.writeText(w.handoff); setCopied(w.id); }}><Icon name={copied === w.id ? 'check' : 'copy'} size={13} /> {copied === w.id ? 'Copied' : 'Copy handoff'}</button>
                <button className="btn ghost sm" onClick={() => onDelete(w.id)} aria-label={`Delete ${w.name}`}>Delete</button>
              </div>
            </li>
          ))}
        </ul>
      ) : <p className="small muted">Nothing saved yet.</p>}
    </Drawer>
  );
}
