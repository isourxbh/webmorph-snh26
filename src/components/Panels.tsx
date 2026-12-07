import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import type { Database } from '../data/types';
import type { Scenario } from '../data/generate';
import { ago, filterWords, inr, pct, plural, timeOf, valueLabel, type FilterKey, type Scope } from '../data/query';
import { todayWindow } from '../data/generate';
import { inPeriod } from '../data/periods';
import { duration, incidentStatus } from '../data/incident';
import type { SavedWorkspace } from '../data/workspaces';
import { rootCauseOf } from '../widgets/registry';
import { copyText, useFlash } from './clipboard';
import type { IntentResult } from '../engine/detect';
import { followUpLine, unknownWords, type Choice, type Turn } from '../engine/converse';
import { INTENTS, INTENT_LIST, type IntentId } from '../engine/intents';
import type { LayoutPlan, PlannedWidget } from '../engine/planner';
import type { A11yPrefs, Density, Device, UIContext } from '../engine/context';
import type { Entities, Urgency } from '../engine/entities';
import { Icon } from './Icons';
import { TableWrap } from '../widgets/primitives';

export type Theme = 'dark' | 'light';
export type Accent = 'amber' | 'emerald' | 'indigo';
export const ACCENTS: [Accent, string][] = [['amber', 'Amber'], ['emerald', 'Emerald'], ['indigo', 'Indigo']];

const DRAWER_KEY = 'webmorph.drawerWidth', DRAWER_W = 560, DRAWER_MIN = 380;
export const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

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
  // Drag the left edge (or use the arrow keys on it) to widen the panel; the width is kept for next time.
  const [width, setWidth] = useState(() => {
    try { return Number(localStorage.getItem(DRAWER_KEY)) || DRAWER_W; }
    catch { return DRAWER_W; }
  });
  const fit = (w: number) => Math.round(Math.max(DRAWER_MIN, Math.min(window.innerWidth - 48, w)));
  const resize = (w: number) => {
    const v = fit(w);
    setWidth(v);
    try { localStorage.setItem(DRAWER_KEY, String(v)); }
    catch { /* Width still applies for this session when storage is unavailable. */ }
  };
  const drag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    document.body.classList.add('resizing');
    const move = (ev: PointerEvent) => resize(window.innerWidth - ev.clientX);
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); document.body.classList.remove('resizing'); };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  };
  const shown = fit(width);
  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside ref={ref} className="drawer" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}
        style={{ '--drawer-w': `${shown}px` } as CSSProperties}>
        <div className="drawer-resize" role="separator" aria-orientation="vertical" aria-label="Panel width" tabIndex={0} title="Drag to resize · double-click to reset"
          aria-valuemin={DRAWER_MIN} aria-valuemax={Math.max(DRAWER_MIN, window.innerWidth - 48)} aria-valuenow={shown}
          onPointerDown={drag} onDoubleClick={() => resize(DRAWER_W)}
          onKeyDown={(e) => {
            const step = e.shiftKey ? 120 : 40;
            if (e.key === 'ArrowLeft') { e.preventDefault(); resize(shown + step); }
            else if (e.key === 'ArrowRight') { e.preventDefault(); resize(shown - step); }
            else if (e.key === 'Home') { e.preventDefault(); resize(DRAWER_W); }
            else if (e.key === 'End') { e.preventDefault(); resize(window.innerWidth); }
          }} />
        <header className="drawer-head"><h2 tabIndex={-1}>{title}</h2><button className="icon-btn" onClick={onClose} aria-label="Close" autoFocus><Icon name="x" /></button></header>
        <div className="drawer-body">{children}</div>
      </aside>
    </div>
  );
}

/** What each task shows, in words, for the one-line summary at the top of "Why this layout?". */
const SHOWS: Record<IntentId, string> = {
  overview: 'everything at a glance',
  investigate_failures: 'failed payments, their likely cause and a fix-it playbook',
  reconcile_settlements: 'settlement batches, mismatches and the sign-off',
  analyze_revenue: 'revenue, what drives it and a shareable report',
  manage_disputes: 'open disputes, their deadlines and the evidence to send',
  process_refunds: 'pending refunds, the flagged ones to check and bulk processing',
  review_fraud: 'suspicious customers, the alerts behind them and block / allow decisions',
  merchant_health: 'payments, failures and disputes',
  gateway_health: 'gateway health, errors and routing',
  compare: 'a head-to-head comparison and what drives the gap',
  custom_view: 'the widgets you asked for',
};
const period = (label?: string) => (label ? ` ${inPeriod(label)}` : '');

/** "Showing Saffron Kitchen’s payments, failures and disputes for the last 7 days, in 3 steps." */
export function layoutSummary(plan: LayoutPlan, entities: Entities): string {
  const s = entities.scope;
  const owner = s.merchants?.length === 1 && !entities.compare ? `${s.merchants[0]}’s ` : '';
  const versus = entities.compare ? `${entities.compare.values.join(' vs ')}: ` : '';
  const filters = (['methods', 'gateways', 'regions', 'banks', 'merchants'] as FilterKey[]).flatMap((k) => s.exclude?.[k] ? [filterWords(s, k)!]
    : ((s[k] as string[] | undefined) ?? []).filter((v) => !entities.compare?.values.includes(v) && (k !== 'merchants' || (s.merchants!.length > 1 && !entities.compare))).map((v) => valueLabel(k, v)));
  const shape = plan.mode === 'workflow' ? `, in ${plural(plan.stages.length, 'step')}` : plan.mode === 'custom' ? `, ${plan.stages[0].widgets.length} widgets` : '';
  return `Showing ${versus}${owner}${SHOWS[plan.intent]}${filters.length ? ` (${filters.join(', ')})` : ''}${period(plan.scope.timeLabel)}${shape}.`;
}

/** "Why this layout?" — one plain sentence first; how the request was read, what shaped the page and every widget's score fold out. */
export function ExplainPanel({ result, plan, ctx, entities, onClose }: { result: IntentResult | null; plan: LayoutPlan; ctx: UIContext; entities: Entities; onClose: () => void }) {
  const max = Math.max(1, ...(result?.ranked.map((r) => r.score) ?? [1]));
  const placed: [string, PlannedWidget][] = [
    ...plan.stages.flatMap((s) => s.widgets.map((w) => [s.label, w] as [string, PlannedWidget])),
    ...plan.supporting.map((w) => ['Side panel', w] as [string, PlannedWidget]),
    ...plan.pinned.map((w) => ['Pinned', w] as [string, PlannedWidget]),
    ...plan.tray.map((w) => [w.hiddenBy === 'user' ? 'Hidden by you' : 'Hidden', w] as [string, PlannedWidget]),
  ];
  const top = result?.ranked[0];
  return (
    <Drawer title="Why this layout?" onClose={onClose}>
      <p className="explain-lead">{layoutSummary(plan, entities)}</p>
      {result?.followUp?.changed.length ? (
        <p className="small muted">A follow-up to <strong className="ink">“{result.followUp.of}”</strong>: {followUpLine(result.followUp)}.</p>
      ) : result && top && (
        <p className="small muted">Read as <strong className="ink">{INTENTS[plan.intent].label}</strong> · {(result.confidence * 100).toFixed(0)}% sure · from {top.evidence.slice(0, 3).map((e) => e.term).join(', ')}</p>
      )}
      <details className="explain-more">
        <summary>How your request was read</summary>
        {result ? (
          <ul className="explain-rank">
            {result.ranked.slice(0, 4).map((r) => (
              <li key={r.intent}>
                <div className="row between small"><span className="row gap"><Icon name={INTENTS[r.intent].icon} size={14} /> {INTENTS[r.intent].label}</span><span className="mono">{r.score.toFixed(1)}</span></div>
                <div className="bar"><div className={`bar-fill tone-${r.intent === plan.intent ? 'accent' : 'neutral'}`} style={{ width: `${(r.score / max) * 100}%` }} /></div>
                <div className="muted small">{r.evidence.map((e) => `${e.term} (${e.weight >= 0 ? '+' : ''}${e.weight.toFixed(1)})`).join(' · ')}</div>
              </li>
            ))}
          </ul>
        ) : <p className="small muted">No request yet — the default dashboard.</p>}
      </details>
      <details className="explain-more">
        <summary>What shaped the page</summary>
        <ul className="kv small">
          <li><span>Screen</span><strong>{ctx.device} · {ctx.width}px</strong></li>
          <li><span>Urgency</span><strong>{['calm', 'elevated', 'critical'][plan.urgency]}{result?.entities.urgencyTerms.length ? ` (“${result.entities.urgencyTerms.join('”, “')}”)` : ''}</strong></li>
          <li><span>Accessibility</span><strong>{Object.entries(ctx.a11y).filter(([, v]) => v).map(([k]) => k).join(', ') || 'defaults'}</strong></li>
          <li><span>Layout</span><strong>{plan.columns} columns · {plan.density}</strong></li>
        </ul>
        <ol className="small decisions">{plan.decisions.map((d) => <li key={d}>{d}</li>)}</ol>
      </details>
      <details className="explain-more">
        <summary>Every widget's score · {placed.length}</summary>
        <TableWrap>
          <table className="small score-table">
            <thead><tr><th>Widget</th><th>Where</th><th>Score</th><th>Biggest reasons</th></tr></thead>
            <tbody>
              {placed.map(([where, w]) => (
                <tr key={where + w.id} className={w.hiddenBy ? 'muted' : ''}>
                  <td>{w.title}</td><td>{where}</td><td className="mono">{w.score.toFixed(1)}</td>
                  <td>{[...w.reasons].sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)).slice(0, 2).map((r) => `${r.delta > 0 ? '+' : ''}${r.delta} ${r.label}`).join('; ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      </details>
    </Drawer>
  );
}

export interface SimState {
  device: 'auto' | Device;
  urgency: 'auto' | Urgency;
  density: 'auto' | Density;
  a11y: Partial<A11yPrefs>;
}

const SCENARIO_NOTE: Record<Scenario, string> = {
  linked: 'Kestrel card payments fail 9 minutes after a Kestrel deploy: the playbook offers a rollback.',
  unrelated: 'The same failures, 5 minutes after a storefront deploy that touches no payment service: no rollback, escalate to Kestrel.',
  none: 'The same failures with no change before them: no rollback, escalate to Kestrel.',
};

export function SimulatorPanel({ sim, setSim, env, theme, setTheme, accent, setAccent, live, setLive, scenario, onResetLearning, onResetData, onClose }: {
  sim: SimState; setSim: (s: SimState) => void; env: UIContext; theme: Theme; setTheme: (t: Theme) => void;
  accent: Accent; setAccent: (a: Accent) => void; live: boolean; setLive: (v: boolean) => void; scenario: Scenario;
  onResetLearning: () => void; onResetData: (s: Scenario) => void; onClose: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  // The change log the restarted demo begins with; the payments are the same in all three.
  const [next, setNext] = useState<Scenario>(scenario);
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
      <fieldset className="seg sim-controls">
        <legend>Simulation</legend>
        {seg('Live payments', live ? 'on' : 'off', [['on', 'Streaming'], ['off', 'Paused']], (v) => setLive(v === 'on'))}
        {seg('Before the failures', next, [['linked', 'Kestrel deploy'], ['unrelated', 'Unrelated deploy'], ['none', 'No change']], (v) => { setNext(v); if (v !== scenario) setConfirm(true); })}
        <div className="restart">
          <div className="grow">
            <strong>Restart demo</strong>
            <div className="small muted">{SCENARIO_NOTE[next]} Clears your progress, receipts and decisions.</div>
          </div>
          {confirm
            ? <span className="row gap"><button className="btn sm" onClick={() => { setConfirm(false); onResetData(next); }}>Restart</button><button className="btn ghost sm" onClick={() => { setConfirm(false); setNext(scenario); }}>Cancel</button></span>
            : <button className="btn ghost sm" onClick={() => setConfirm(true)}><Icon name="retry" size={13} /> Restart demo</button>}
        </div>
      </fieldset>
      <p className="small muted">The signals below are read from your browser. Change them to see the page re-plan.</p>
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
        <legend>Learning</legend>
        <button className="btn ghost sm self-start" onClick={onResetLearning}>Forget pins, hides and corrections</button>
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
      <p className="small muted">Bring a widget back to keep it on screen for {plan.label.toLowerCase()}.</p>
      <section className="tray-group">
        <h3><Icon name="x" size={12} /> Hidden by you · <span className="num">{mine.length}</span></h3>
        {mine.length ? <ul className="tray-list">{mine.map(row)}</ul> : <p className="small muted">You haven't hidden anything for this task. Use <Icon name="x" size={12} className="inline-icon" label="Hide" /> on any widget to move it here.</p>}
      </section>
      <section className="tray-group">
        <h3><Icon name="layers" size={12} /> Auto-hidden for this task · <span className="num">{auto.length}</span></h3>
        <p className="small muted">{plan.mode === 'workflow' ? 'Not needed by any step. Most relevant first.' : 'Trimmed for this situation. Most relevant first.'}</p>
        {auto.length > 0 && <ul className="tray-list">{auto.map(row)}</ul>}
      </section>
    </Drawer>
  );
}

/**
 * Shown when confidence is low (or the user says "wrong task"): ask instead of guessing. It offers the few
 * likely tasks first (the rest fold away) and, when the request is about a merchant WebMorph could not name,
 * the merchants themselves.
 */
export function ClarifyCard({ query, result, onPick, onDismiss, reason, merchants, onMerchant, showing, turn, onChoice }: {
  query: string; result: IntentResult | null; onPick: (i: IntentId) => void; onDismiss: () => void; reason: 'unsure' | 'wrong';
  merchants: string[]; onMerchant: (m: string) => void; showing: string;
  /** A focused question, or what the data can't answer: its choices are complete requests, applied as picked. */
  turn?: Extract<Turn, { kind: 'ask' | 'unsupported' }>; onChoice?: (c: Choice) => void;
}) {
  const [more, setMore] = useState(false);
  if (turn) {
    const ask = turn.kind === 'ask';
    return (
      <div className={`clarify ${ask ? 'asking' : 'missing'}`} role="alertdialog" aria-label={ask ? 'A question about your request' : 'What this request needs'}>
        <span className="clarify-icon" aria-hidden><Icon name={ask ? 'help' : 'info'} size={16} /></span>
        <div className="grow">
          <strong>{ask ? turn.question : turn.message}</strong>
          {turn.note && <span className="muted small"> {turn.note}</span>}
          {!ask && turn.choices.length > 0 && <div className="clarify-label small muted">{turn.choices.length > 3 ? 'Pick one instead' : 'You can see instead'}</div>}
          <div className="chips">
            {turn.choices.map((c, i) => <button key={`${c.label}-${i}`} className={`chip ${ask || turn.choices.length <= 3 ? 'on' : ''}`} onClick={() => onChoice?.(c)}>{c.label}</button>)}
          </div>
          <div className="small muted clarify-under">Below: your previous view ({showing.toLowerCase()}), unchanged.</div>
        </div>
        <button className="icon-btn" onClick={onDismiss} aria-label="Dismiss"><Icon name="x" /></button>
      </div>
    );
  }
  const ranked = result?.ranked.map((r) => r.intent).filter((i) => i !== 'custom_view' && !(reason === 'wrong' && i === result?.intent)) ?? [];
  const choices = INTENT_LIST.map((d) => d.id).filter((i) => !(reason === 'wrong' && i === result?.intent));
  // One focused question: the two closest readings first, the rest one click away.
  const primary = ranked.length ? ranked.slice(0, 2) : choices.slice(0, 3);
  const others = choices.filter((i) => !primary.includes(i));
  const aboutMerchant = reason === 'unsure' && ranked.slice(0, 2).includes('merchant_health') && !result?.entities.scope.merchants?.length;
  const strange = reason === 'unsure' && !ranked.length ? unknownWords(query) : [];
  const question = reason === 'wrong' ? 'What were you trying to do?'
    : primary.length === 2 && ranked.length >= 2 ? `“${query}”: ${INTENTS[primary[0]].label.toLowerCase()} or ${INTENTS[primary[1]].label.toLowerCase()}?`
      : strange.length ? `I don't know “${strange.slice(0, 3).join(' ')}” yet — which task is it?`
        : `Not sure what “${query}” means.`;
  return (
    <div className="clarify" role="alertdialog" aria-label="Clarify your request">
      <div className="grow">
        <strong>{question}</strong>
        <span className="muted small"> Pick one — I'll remember it.</span>
        {aboutMerchant && (
          <>
            <div className="clarify-label small muted">Which merchant?</div>
            <div className="chips">{merchants.map((m) => <button key={m} className="chip" onClick={() => onMerchant(m)}>{m}</button>)}</div>
            <div className="clarify-label small muted">Or a task</div>
          </>
        )}
        <div className="chips">
          {primary.map((i) => <button key={i} className="chip on" onClick={() => onPick(i)}><Icon name={INTENTS[i].icon} size={12} /> {INTENTS[i].label}</button>)}
          {more && others.map((i) => <button key={i} className="chip" onClick={() => onPick(i)}><Icon name={INTENTS[i].icon} size={12} /> {INTENTS[i].label}</button>)}
          {others.length > 0 && <button className="chip ghost-chip" aria-expanded={more} onClick={() => setMore(!more)}>{more ? 'Fewer' : `${others.length} more`}</button>}
        </div>
        <div className="small muted clarify-under">Below: your previous view ({showing.toLowerCase()}).</div>
      </div>
      <button className="icon-btn" onClick={onDismiss} aria-label="Dismiss"><Icon name="x" /></button>
    </div>
  );
}

/**
 * The task header: what you're doing (24 px title), its scope (removable chips), and the layout controls.
 * Together with the step bar right below it, this is one compact header.
 */
export function ContextBar({ plan, entities, confidence, notices = [], onRemoveMention, onExplain, onHome, back, onRate, rated, onSave }: {
  plan: LayoutPlan; entities: Entities; confidence: number | null; notices?: string[];
  onRemoveMention: (i: number) => void; onExplain: () => void; onHome: () => void;
  /** Opened from a record drawer: the arrow returns to that task and record instead of the overview (the logo still goes home). */
  back?: { label: string; record?: string; onBack: () => void };
  onRate: (v: 1 | -1, reason?: 'cluttered' | 'missing' | 'wrong-task') => void; rated: 1 | -1 | 0;
  /** Left out when the workflow's sticky step bar carries Save: one Save per screen. */
  onSave?: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const size = plan.mode === 'workflow' ? plural(plan.stages.length, 'step') : plural(plan.stages[0]?.widgets.length ?? 0, 'widget');
  return (
    <div className={`contextbar urgency-${plan.urgency}`}>
      <div className="ctx-main">
        <span className="ctx-icon" aria-hidden><Icon name={plan.icon} size={20} /></span>
        <div className="ctx-text">
          <h1 className="ctx-title">{plan.verb}</h1>
          <div className="chips ctx-meta">
            {plan.scope.timeLabel && !entities.timeExplicit && <span className="chip static" title={plan.mode === 'dashboard' ? 'Window' : 'Default window for this task'}><Icon name="clock" size={12} /> {plan.scope.timeLabel}{plan.mode !== 'dashboard' ? ' (default)' : ''}</span>}
            {entities.mentions.map((m, i) => {
              const label = m.key === 'timeLabel' ? plan.scope.timeLabel ?? m.label : m.label;
              return <button key={i} className="chip removable" onClick={() => onRemoveMention(i)} aria-label={`Remove filter ${label}`}>{label} <Icon name="x" size={12} /></button>;
            })}
            <span className="meta-text">{size}</span>
            {confidence !== null && <span className="meta-text">{confidence < 0 ? 'task chosen by you' : `intent ${(confidence * 100).toFixed(0)}%`}</span>}
          </div>
          {/* An untracked method in a comparison is explained where the comparison would be, not twice. */}
          {[...(entities.compareIssue?.kind === 'unsupported' ? [] : entities.ignored?.map((n) => n.note) ?? []), ...notices].map((n) => <div key={n} className="ctx-notice" role="note"><Icon name="info" size={14} /> {n}</div>)}
        </div>
      </div>
      <div className="ctx-actions">
        {back
          ? <button className="btn ghost sm" onClick={back.onBack} aria-label={`Back to ${back.label}${back.record ? ` and ${back.record}` : ''}`} title={`Back to ${back.label}${back.record ? ` and ${back.record}` : ''}`}><Icon name="arrowLeft" size={14} /> <span className="hide-tab" aria-hidden>{back.label}</span></button>
          : plan.intent !== 'overview' && <button className="btn ghost sm" onClick={onHome} aria-label="Overview" title="Back to the overview"><Icon name="arrowLeft" size={14} /> <span className="hide-tab" aria-hidden>Overview</span></button>}
        {onSave && <button className="btn ghost sm save-btn" onClick={onSave} aria-label="Save this view" title="Save this view"><Icon name="bookmark" size={14} /> <span className="hide-tab" aria-hidden>Save</span></button>}
        <button className="btn ghost sm" onClick={onExplain} aria-label="Why this layout?" title="Why this layout?"><Icon name="help" size={14} /> <span className="hide-tab" aria-hidden>Why this layout?</span></button>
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
export function IncidentBanner({ db, onInvestigate }: { db: Database; onInvestigate: () => void }) {
  const st = incidentStatus(db);
  if (st?.inc.resolvedAt) {
    const inc = st.inc;
    const at = st.inc.resolvedAt;
    const v = inc.verified;
    return (
      <section className="incident resolved" aria-label="Resolved incident">
        <span className="incident-tag"><Icon name="check" size={13} /> Resolved {timeOf(at)}</span>
        <div className="incident-text">
          <strong>{inc.id} · {inc.label}</strong>
          <span className="incident-sub">{plural(inc.recovered, 'payment')} recovered · fixed and verified in {duration(at - inc.confirmedAt)}{v ? ` · ${pct(v.before, 0)} failing before, ${pct(v.rate, 1)} after` : ''}</span>
        </div>
        <div className="incident-actions">
          <button className="btn ghost sm" onClick={onInvestigate}><Icon name="clock" size={13} /> View timeline</button>
        </div>
      </section>
    );
  }
  const critical = db.events.find((e) => e.severity === 'critical' && db.now - e.ts < 4 * 3_600_000);
  if (!critical || db.gateways.every((g) => g.status === 'healthy')) return null;
  const { top, segTx, onset } = rootCauseOf(db, todayScope(db.now));
  const failed = segTx.filter((t) => t.status === 'failed');
  const done = st ? st.required.filter((k) => st.steps[k]).length : 0;
  return (
    <section className="incident critical" aria-label="Critical incident">
      <span className="incident-tag"><span className="incident-pulse" aria-hidden /> Critical</span>
      <div className="incident-text">
        <strong>{critical.title}</strong>
        <span className="incident-sub num">
          {top ? `${plural(failed.length, 'failed payment')} in ${top.label} · ${inr(failed.reduce((a, t) => a + t.amount, 0))} at risk` : critical.detail}
          {onset ? ` · started ${ago(onset, db.now)}` : ''}{st ? ` · ${st.inc.id} confirmed, ${done} of ${st.required.length} steps done` : ''}
        </span>
      </div>
      <div className="incident-actions">
        <button className="btn" onClick={onInvestigate}>{st ? 'Continue the incident' : 'Investigate now'} <Icon name="arrowRight" size={14} /></button>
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
  const [noting, setNoting] = useState(false);
  // "Copied" clears itself so the handoff can be copied again; a refused copy keeps the text open to select.
  const [copied, setCopied] = useState<{ id: string; ok: boolean } | null>(null);
  const [flashed, flash] = useFlash<string>();
  const [deleting, setDeleting] = useState<string | null>(null);
  const copy = async (w: SavedWorkspace) => {
    const ok = await copyText(w.handoff);
    setCopied(ok ? null : { id: w.id, ok });
    flash(ok ? w.id : null);
  };
  return (
    <Drawer title="Workspaces" onClose={onClose}>
      <form className="save-row" onSubmit={(e) => { e.preventDefault(); if (name.trim()) { onSave(name.trim(), notes.trim()); setNotes(''); setNoting(false); } }}>
        <label className="sr-only" htmlFor="ws-name">Workspace name</label>
        <div className="row gap">
          <input id="ws-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required />
          <button className="btn" type="submit"><Icon name="bookmark" size={14} /> Save this view</button>
        </div>
        {noting
          ? <textarea aria-label="Note" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Note for whoever opens it" autoFocus />
          : <button type="button" className="linkish small self-start" onClick={() => setNoting(true)}><Icon name="plus" size={12} /> Add a note</button>}
        {error && <p className="small tone-bad" role="alert">{error}</p>}
      </form>
      {items.length ? (
        <ul className="ws-list" aria-label="Saved workspaces">
          {items.map((w) => (
            <li key={w.id} className="ws-item">
              <div className="ws-top">
                <strong className="ws-name">{w.name}</strong>
                <span className="muted small num">{ago(w.savedAt, Date.now())}</span>
              </div>
              {w.summary.incident && <div className="ws-incident small"><Icon name="lock" size={12} /> {w.summary.incident}</div>}
              <div className="ws-meta small muted">{[
                w.name.includes(w.summary.step.split(' · ')[1] ?? '\u0000') ? w.summary.step.split(' · ')[0] : w.summary.step,
                w.name.includes(w.summary.task) ? null : w.summary.task,
                w.summary.scope,
              ].filter(Boolean).join(' · ')}</div>
              {w.notes && <blockquote className="ws-note">{w.notes}</blockquote>}
              <div className="ws-actions">
                <button className="btn sm" onClick={() => onOpen(w)}>Open</button>
                <button className="linkish small" onClick={() => copy(w)}>{flashed === w.id ? <><Icon name="check" size={12} /> Copied</> : copied?.id === w.id ? 'Copy failed' : 'Copy handoff'}</button>
                {deleting === w.id
                  ? <span className="small">Delete? <button className="linkish small" onClick={() => { onDelete(w.id); setDeleting(null); }}>Yes</button> · <button className="linkish small" onClick={() => setDeleting(null)}>No</button></span>
                  : <button className="linkish small muted" onClick={() => setDeleting(w.id)} aria-label={`Delete ${w.name}`}>Delete</button>}
              </div>
              {copied?.id === w.id && !copied.ok && (
                <textarea className="ws-handoff" readOnly rows={6} value={w.handoff} aria-label="Handoff text — select and copy" onFocus={(e) => e.currentTarget.select()} autoFocus />
              )}
            </li>
          ))}
        </ul>
      ) : <p className="small muted">Nothing saved yet.</p>}
    </Drawer>
  );
}
