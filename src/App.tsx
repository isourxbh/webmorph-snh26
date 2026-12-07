import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { Scenario } from './data/generate';
import { store, useDb } from './data/store';
import { allBut, dropFilter, earlyDayNote, filterWords, impossibleNote, type FilterKey, type Scope } from './data/query';
import { useEnvironment } from './hooks/useEnvironment';
import { detectIntent, type IntentResult } from './engine/detect';
import { converse, type Choice, type Turn, type View } from './engine/converse';
import { entitySignature, extractEntities, type Entities } from './engine/entities';
import { INTENTS, type IntentId } from './engine/intents';
import { planLayout } from './engine/planner';
import type { UIContext } from './engine/context';
import {
  emptyLearned, implicitIntent, learnCorrection, loadLearned, rateLayout, rateWidget, recordInteraction,
  saveLearned, setHidden, togglePin, type Learned,
} from './engine/adaptation';
import { CommandBar, IntentStrip } from './components/CommandBar';
import { Canvas, WorkflowNav, anchorStage, anchorTo, type StepView } from './components/Canvas';
import { ScaleContext } from './widgets/space';
import {
  ClarifyCard, ContextBar, ExplainPanel, IncidentBanner, SimulatorPanel, TrayPanel, WorkspacesPanel, type Accent, type SimState, type Theme,
} from './components/Panels';
import { RecordPanel } from './components/RecordPanel';
import { Icon, LogoMark } from './components/Icons';
import { META } from './engine/catalog';
import { dataStart, type RecordRef } from './widgets/registry';
import { pushStop, stopLabel, trailAt, type Stop } from './components/trail';
import { CLOCK, LOCALE, dateOf, timeOf } from './data/query';
import type { Database } from './data/types';
import { derivedCompletion } from './data/progress';
import { scopeLabel } from './data/scoped';
import { incidentStatus } from './data/incident';
import { loadWorkspaces, storeWorkspaces, type SavedWorkspace } from './data/workspaces';
import type { LayoutPlan } from './engine/planner';

function readPreference(key: string): string | null {
  try { return localStorage.getItem(key); }
  catch { return null; }
}

const THEME_KEY = 'webmorph.theme';
/** First visit follows the OS preference; an explicit choice is remembered. */
function initialTheme(): Theme {
  const saved = readPreference(THEME_KEY);
  if (saved === 'dark' || saved === 'light') return saved;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
const ACCENT_KEY = 'webmorph.accent';
const initialAccent = (): Accent => {
  const a = readPreference(ACCENT_KEY);
  return a === 'emerald' || a === 'indigo' ? a : 'amber';
};
const LIVE_MS = 4000;
const STEP_KEY = 'webmorph.stepview';
const initialStepView = (): StepView => (readPreference(STEP_KEY) === 'all' ? 'all' : 'step');

interface Session {
  query: string;
  intent: IntentId;
  entities: Entities;
  result: IntentResult | null;
  stage: number;
  /** Steps marked done by navigation. Action steps are never stored here: they are derived from the simulation. */
  completed: string[];
  /** The simulation this progress belongs to; a different simulation means the progress no longer applies. */
  simId?: string;
}

const SESSION_KEY = 'webmorph.session.v1';
const blankSession = (): Session => ({ query: '', intent: 'overview', entities: extractEntities('', Date.now()), result: null, stage: 0, completed: [] });

function loadSession(): Session {
  try {
    const s = JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null');
    return s?.intent && INTENTS[s.intent as IntentId] ? s : blankSession();
  } catch { return blankSession(); }
}

const SIM_SIZES = { mobile: 390, tablet: 820, desktop: 1440 } as const;
const INVESTIGATE = "Investigate today's failed transactions";

/** Plain-text handoff for a saved workspace: task, scope, progress, incident record, recent actions, notes. */
function handoffText(name: string, notes: string, plan: LayoutPlan, completed: string[], db: Database) {
  const lines = [`WebMorph handoff — ${name}`, `Saved ${new Date().toLocaleString(LOCALE, { day: 'numeric', month: 'short', year: 'numeric', ...CLOCK })}`, `Task: ${plan.verb}`, `Scope: ${scopeLabel(plan.scope, { time: true, empty: 'everything' })}`];
  if (plan.mode === 'workflow') lines.push(`Progress: ${plan.stages.map((s) => `${completed.includes(s.id) ? '✓' : '○'} ${s.label}`).join('  ')}`);
  const st = incidentStatus(db);
  if (st) {
    const inc = st.inc;
    lines.push(`Incident ${inc.id}: ${inc.label} — confirmed ${timeOf(inc.confirmedAt)}${inc.onset ? `, failures since ${timeOf(inc.onset)}` : ''}`);
    inc.actions.forEach((a) => lines.push(`  ${timeOf(a.ts)}  ${a.kind}: ${a.detail}`));
    lines.push(inc.resolvedAt
      ? `  Resolved ${timeOf(inc.resolvedAt)}: ${st.evidence.n} payments observed after the fix, ${st.evidence.failed} failed. ${inc.recovered} payments recovered.`
      : `  Open: ${Object.values(st.steps).filter(Boolean).length} of 5 steps recorded, ${st.remaining} payments still failed.`);
  }
  if (db.receipts.length) {
    lines.push('Recent actions:');
    db.receipts.slice(0, 6).forEach((r) => lines.push(`  ${timeOf(r.ts)}  ${r.detail} · ${r.scope} [${r.id}]`));
  }
  if (notes) lines.push(`Notes: ${notes}`);
  return lines.join('\n');
}

export default function App() {
  const db = useDb();
  const env = useEnvironment();
  const [learned, setLearned] = useState<Learned>(loadLearned);
  const [session, setSession] = useState<Session>(loadSession);
  const [sim, setSim] = useState<SimState>({ device: 'auto', urgency: 'auto', density: 'auto', a11y: {} });
  const [panel, setPanel] = useState<'none' | 'explain' | 'context' | 'tray' | 'workspaces'>('none');
  /** Record drill-down: a stack, so related records open in place and Back returns. */
  const [records, setRecords] = useState<RecordRef[]>([]);
  /**
   * Tasks opened from record drawers ("Open Verde Grocers health" on a refund's payment, then "Open Orbit Electronics
   * health" from there) leave a trail: each stop is the task, its step and the drawer stack. Back returns one stop at a
   * time. It holds only while you stay on the page the last stop led to (see components/trail.ts).
   */
  const [trail, setTrail] = useState<Stop<Session>[]>([]);
  const [workspaces, setWorkspaces] = useState<SavedWorkspace[]>(loadWorkspaces);
  const [wsError, setWsError] = useState<string>();
  /** When a saved workspace is open, the time its data was saved (live data stays paused so figures match). */
  const [snapshotAt, setSnapshotAt] = useState<number | null>(null);
  /** The step you were on when you opened Workspaces — what gets saved, even if the page scrolls behind the drawer. */
  const wsStage = useRef(0);
  const openWorkspaces = () => { wsStage.current = session.stage; setPanel('workspaces'); };
  const [clarify, setClarify] = useState<{ query: string; result: IntentResult | null; reason: 'unsure' | 'wrong'; turn?: Extract<Turn, { kind: 'ask' | 'unsupported' }> } | null>(null);
  const [liveMorph, setLiveMorph] = useState(false);
  const [suggestSince, setSuggestSince] = useState(() => Date.now());
  const [layoutRated, setLayoutRated] = useState<1 | -1 | 0>(0);
  const [announce, setAnnounce] = useState('');
  const [theme, setThemeState] = useState<Theme>(initialTheme);
  const [live, setLive] = useState(true);
  const [undo, setUndo] = useState<{ id: string; intent: IntentId } | null>(null);
  const [stepView, setStepViewState] = useState<StepView>(initialStepView);
  const [accent, setAccentState] = useState<Accent>(initialAccent);
  /** Text pushed into the command bar from outside (navigation clears or fills it, so live morph never snaps back). */
  const [cmdSync, setCmdSync] = useState({ text: '', n: 0 });
  const syncCommand = useCallback((text: string) => setCmdSync((c) => ({ text, n: c.n + 1 })), []);
  const lastInteract = useRef<{ id: string; ts: number }>({ id: '', ts: 0 });

  useEffect(() => saveLearned(learned), [learned]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem(THEME_KEY, theme); } catch { /* ignore */ }
  }, [theme]);

  // Live payment stream; pauses when the tab is hidden.
  useEffect(() => {
    if (!live) return;
    const id = setInterval(() => { if (!document.hidden) store.tick(); }, LIVE_MS);
    return () => clearInterval(id);
  }, [live]);

  // "Hidden — Undo" toast clears itself.
  useEffect(() => {
    if (!undo) return;
    const t = setTimeout(() => setUndo(null), 6000);
    return () => clearTimeout(t);
  }, [undo]);
  useEffect(() => { try { localStorage.setItem(SESSION_KEY, JSON.stringify(session)); } catch { /* ignore */ } }, [session]);
  // A different simulation (reset, or a fresh one after the saved one expired) invalidates progress made in the old one.
  useEffect(() => {
    if (session.simId === db.simId) return;
    setSession((s) => (s.simId === db.simId ? s : { ...s, simId: db.simId, completed: [], stage: 0 }));
    setRecords([]);
  }, [db.simId, session.simId]);
  useEffect(() => { try { localStorage.setItem(STEP_KEY, stepView); } catch { /* ignore */ } }, [stepView]);
  useEffect(() => {
    document.documentElement.dataset.accent = accent;
    try { localStorage.setItem(ACCENT_KEY, accent); } catch { /* ignore */ }
  }, [accent]);

  // ---- effective context = live environment + simulator overrides ----
  const ctx: UIContext = useMemo(() => {
    const device = sim.device === 'auto' ? env.device : sim.device;
    return {
      ...env,
      device,
      width: sim.device === 'auto' ? env.width : SIM_SIZES[sim.device],
      a11y: { ...env.a11y, ...sim.a11y },
      urgencyOverride: sim.urgency === 'auto' ? undefined : sim.urgency,
      densityOverride: sim.density === 'auto' ? undefined : sim.density,
      stepView,
    };
  }, [env, sim, stepView]);

  const plan = useMemo(
    () => planLayout({ intent: session.intent, entities: session.entities, ctx, learned, now: db.now }),
    [session.intent, session.entities, ctx, learned, db.now],
  );
  /** Step ids in the order the page shows them (for "go to the next open step"). */
  const stageOrder = useRef<string[]>([]);
  stageOrder.current = plan.stages.map((s) => s.id);

  // ---- real-time transformation: animate between layouts with the View Transitions API ----
  // `after` runs once the new DOM is in place but before the new view is captured, so scroll anchoring and
  // focus moves happen inside the transition instead of scrolling mid-animation.
  const morph = useCallback((fn: () => void, after?: () => void) => {
    const doc = document as Document & { startViewTransition?: (cb: () => void) => { ready: Promise<void> } };
    const run = () => { flushSync(fn); after?.(); };
    if (!doc.startViewTransition || ctx.a11y.reducedMotion) { run(); return; }
    // The animation can be cut short (on a phone the keyboard closing resizes the viewport); the new view is
    // already in place by then, so a skipped animation is not an error.
    doc.startViewTransition(run).ready.catch(() => undefined);
  }, [ctx.a11y.reducedMotion]);

  // Context settings (theme, accent, device, large text…) apply in place, without morph(): a document-wide view
  // transition snapshots the whole page, so its dashboard layer animated over the open drawer and backdrop and
  // briefly mixed old and new themes. The dashboard updates behind the drawer, which stays readable and focused.
  const stageId = (i: number) => plan.stages[Math.max(0, Math.min(i, plan.stages.length - 1))]?.id;
  // Switching Step view ↔ All steps keeps the active step's heading where it was on screen (or just below the
  // sticky step bar), and keyboard focus stays on the toggle.
  const setStepView = (v: StepView) => {
    const id = stageId(session.stage);
    const top = id ? document.getElementById(`stage-${id}`)?.closest('.stage')?.getBoundingClientRect().top : undefined;
    morph(() => setStepViewState(v), () => id && anchorStage(id, top !== undefined && top > 0 && top < window.innerHeight * 0.8 ? top : undefined));
  };
  // Moving between steps morphs too; the new step is brought into view and announced, and its heading takes
  // focus if the control that moved us is gone (e.g. "Next" on the last step).
  const goStage = (i: number) => {
    const before = document.activeElement as HTMLElement | null;
    morph(() => setSession((s) => ({ ...s, stage: i })), () => {
      const id = stageId(i);
      if (!id) return;
      anchorStage(id);
      if (!before || before === document.body || !before.isConnected) document.getElementById(`stage-${id}`)?.focus({ preventScroll: true });
    });
    const st = plan.stages[i];
    if (st) setAnnounce(`Step ${i + 1} of ${plan.stages.length}: ${st.label}`);
  };
  /** All steps: selecting a step from the pill strip (the canvas then scrolls to it). */
  const jumpTo = (i: number) => setSession((s) => ({ ...s, stage: i }));
  /** From the canvas: step view morphs; on the all-steps page it only marks which step you are in. */
  const latest = useRef({ goStage, one: plan.oneStageAtATime });
  latest.current = { goStage, one: plan.oneStageAtATime };
  const setStageQuiet = useCallback((i: number) => (latest.current.one ? latest.current.goStage(i) : setSession((s) => (s.stage === i ? s : { ...s, stage: i }))), []);

  const apply = useCallback((intent: IntentId, entities: Entities, query: string, result: IntentResult | null, stage = 0, focusId?: string, keep?: string[]) => {
    morph(() => {
      setSession({ query, intent, entities, result, stage, completed: keep ?? [], simId: store.get().simId });
      setClarify(null);
      setLayoutRated(0);
      setSuggestSince(Date.now());
    }, focusId ? () => {
      const find = () => document.getElementById(focusId)?.closest<HTMLElement>('.widget') ?? null;
      anchorTo(find);
      document.getElementById(focusId)?.focus({ preventScroll: true });
    } : undefined);
    setAnnounce(`Interface reorganised for ${INTENTS[intent].label}.`);
  }, [morph]);

  /** The view on screen: what a follow-up in the command bar builds on. */
  const view: View = useMemo(() => ({ intent: session.intent, entities: session.entities, query: session.query, result: session.result }), [session.intent, session.entities, session.query, session.result]);
  /** Applies a turn of the conversation. A follow-up that keeps the task keeps your step and progress too. */
  const take = useCallback((q: string, turn: Turn, typed = true) => {
    // A typed answer to the question on screen: exactly as if that choice were picked (the bar shows its request).
    if (turn.kind === 'apply' && turn.answer) {
      const c = turn.answer;
      if (typed) syncCommand(c.query);
      apply(c.intent, c.entities, c.query, { ...turn.result, intent: c.intent, entities: c.entities, needsClarification: false });
      return;
    }
    if (turn.kind === 'apply') {
      const r = turn.result;
      const same = !!r.followUp && r.intent === session.intent;
      apply(r.intent, r.entities, q, r, same ? session.stage : 0, undefined, same ? session.completed : undefined);
      if (r.followUp?.changed.length) setAnnounce(`Follow-up applied: ${r.followUp.changed.join('; ')}.`);
    } else if (turn.kind === 'clarify') setClarify({ query: q, result: turn.result, reason: 'unsure' });
    else {
      setClarify({ query: q, result: turn.result, reason: 'unsure', turn });
      setAnnounce(turn.kind === 'ask' ? turn.question : turn.message);
    }
  }, [apply, session.intent, session.stage, session.completed, syncCommand]);
  /** The question on screen, which typed text may answer. */
  const asked = clarify?.turn?.kind === 'ask' ? clarify.turn : undefined;
  /** Typed in the command bar: read against the view on screen ("what about yesterday?"). */
  const submit = useCallback((q: string) => take(q, converse(q, view, learned, undefined, asked)), [take, view, learned, asked]);
  /** A request on its own (quick-start cards, examples): never a follow-up. */
  const submitFresh = useCallback((q: string) => take(q, converse(q, null, learned)), [take, learned]);
  /** An answer to a question, or a way forward from a request that can't run: applied as it stands. */
  const pickChoice = (c: Choice) => {
    syncCommand(c.query);
    apply(c.intent, c.entities, c.query, clarify?.result ? { ...clarify.result, intent: c.intent, entities: c.entities, needsClarification: false } : null);
  };

  /** Navigation that bypasses the command bar (← Overview, banners, quick-start cards) also resets its text. */
  const goIntent = useCallback((intent: IntentId, query: string, stage = 0, focusId?: string) => {
    syncCommand(query);
    setRecords([]);
    apply(intent, extractEntities(query, Date.now()), query, detectIntent(query, learned), stage, focusId);
  }, [apply, learned, syncCommand]);
  const runQuery = useCallback((q: string) => { syncCommand(q); submitFresh(q); }, [syncCommand, submitFresh]);

  const pickClarified = (intent: IntentId) => {
    if (!clarify) return;
    setLearned((l) => learnCorrection(l, clarify.query, intent, clarify.reason === 'wrong' ? session.intent : null));
    const entities = clarify.result?.entities ?? extractEntities(clarify.query, Date.now());
    apply(intent, entities, clarify.query, clarify.result);
  };

  // ---- entity chips: remove / refine re-plans instantly ----
  const removeMention = (i: number) => {
    const m = session.entities.mentions[i];
    let scope: Scope = { ...session.entities.scope };
    let { urgency, timeExplicit, compare, periods, split } = session.entities;
    let focus = session.entities.focus;
    if (m.key === 'timeLabel') { for (const k of ['from', 'to', 'timeLabel', 'live', 'rolling', 'day'] as const) delete scope[k]; timeExplicit = false; periods = undefined; }
    else if (m.key === 'urgency') urgency = 0;
    else if (m.key === 'focus') focus = focus && { ...focus, areas: focus.areas.filter((a) => a !== m.value) };
    else if (m.key === 'minAmount' || m.key === 'maxAmount') scope = dropFilter(scope, m.key);
    else if (m.not) {
      // "Not Kestrel gateway" removed: Kestrel is back in; with nothing left out, the filter is gone.
      const k = m.key as FilterKey;
      const out = (scope.exclude?.[k] ?? []).filter((v) => v !== m.value);
      if (out.length) scope = { ...scope, [k]: allBut(k, out), exclude: { ...scope.exclude, [k]: out } };
      else scope = dropFilter(scope, k);
    } else {
      const arr = (scope[m.key] as string[] | undefined)?.filter((v) => v !== m.value);
      (scope as Record<string, unknown>)[m.key] = arr?.length ? arr : undefined;
      if (compare) { const values = compare.values.filter((v) => v !== m.value); compare = values.length >= 2 ? { ...compare, values } : undefined; }
      if (split) { const values = split.values.filter((v) => v !== m.value); split = values.length >= 2 ? { ...split, values } : undefined; }
    }
    if (!periods) split = undefined;
    const mentions = session.entities.mentions.filter((_, j) => j !== i);
    morph(() => setSession({ ...session, entities: { ...session.entities, scope, urgency, timeExplicit, compare, periods, split, mentions, focus } }));
  };

  const widen = useCallback((keys: (keyof Scope)[]) => {
    morph(() => setSession((s) => {
      const scope = keys.reduce(dropFilter, { ...s.entities.scope });
      // Widening the window means every date: mark it as chosen, so the task's default window is not put back.
      const allDates = keys.includes('timeLabel') || keys.includes('day');
      // Every date chosen answers a date that could not be read: it is no longer said.
      const ignored = allDates ? s.entities.ignored?.filter((n) => !n.time) : s.entities.ignored;
      return { ...s, entities: { ...s.entities, scope, compare: undefined, ...(allDates ? { timeExplicit: true, ignored: ignored?.length ? ignored : undefined } : {}),
        mentions: s.entities.mentions.filter((m) => !keys.includes(m.key as keyof Scope)) } };
    }));
  }, [morph]);

  const refine = useCallback((patch: Partial<Scope>) => {
    morph(() => setSession((s) => {
      const mentions = [...s.entities.mentions];
      for (const [k, v] of Object.entries(patch)) {
        if (Array.isArray(v)) v.forEach((x) => { if (!mentions.some((m) => m.value === x)) mentions.push({ key: k as keyof Scope, label: String(x), value: String(x) }); });
      }
      // A period chosen on the page ("Last 7 days" for a date that could not be read) is a period typed: its chip
      // replaces any other, and the unread date it answers is no longer said.
      if (patch.timeLabel === undefined) return { ...s, entities: { ...s.entities, scope: { ...s.entities.scope, ...patch }, mentions } };
      const ignored = s.entities.ignored?.filter((n) => !n.time);
      return { ...s, entities: { ...s.entities, scope: { ...s.entities.scope, ...patch }, timeExplicit: true, ignored: ignored?.length ? ignored : undefined,
        mentions: [...mentions.filter((m) => m.key !== 'timeLabel'), { key: 'timeLabel', label: patch.timeLabel }] } };
    }));
  }, [morph]);

  const completeStage = useCallback((id: string) => {
    setSession((s) => {
      if (s.completed.includes(id)) return s;
      const completed = [...(s.simId === store.get().simId ? s.completed : []), id];
      // The plan's own step order (urgent requests move the action step first), not the task's default order.
      const order = stageOrder.current;
      const idx = order.indexOf(id);
      const open = (i: number) => i !== idx && !completed.includes(order[i]);
      const forward = order.findIndex((_, i) => i > idx && open(i));
      const nextOpen = forward >= 0 ? forward : order.findIndex((_, i) => open(i));
      return { ...s, completed, simId: store.get().simId, stage: idx === s.stage && nextOpen >= 0 ? nextOpen : s.stage };
    });
  }, []);

  // ---- feedback & implicit signals ----
  const handlers = useMemo(() => ({
    onInteract: (id: string) => {
      const now = Date.now();
      if (lastInteract.current.id === id && now - lastInteract.current.ts < 1500) return;
      lastInteract.current = { id, ts: now };
      setLearned((l) => recordInteraction(l, id, session.intent, now));
    },
    onPin: (id: string) => morph(() => setLearned((l) => togglePin(l, session.intent, id))),
    onHide: (id: string) => { morph(() => setLearned((l) => setHidden(l, session.intent, id, true))); setUndo({ id, intent: session.intent }); },
    onRate: (id: string, d: number) => morph(() => setLearned((l) => rateWidget(l, session.intent, id, d))),
  }), [session.intent, morph]);

  const suggestion = useMemo(() => implicitIntent(learned, suggestSince, session.intent), [learned, suggestSince, session.intent]);

  const rateCurrentLayout = (v: 1 | -1, reason?: 'cluttered' | 'missing' | 'wrong-task') => {
    setLayoutRated(v);
    if (reason === 'wrong-task') { setClarify({ query: session.query, result: session.result, reason: 'wrong' }); return; }
    morph(() => setLearned((l) => rateLayout(l, session.intent, v, reason, plan.supporting.length || 4)));
  };

  // Progress: navigation marks plus action steps derived from what was actually done in THIS simulation.
  const derived = useMemo(() => derivedCompletion(session.intent, db, plan.scope), [session.intent, db, plan.scope]);
  const completed = useMemo(() => {
    const actionable = new Set(INTENTS[session.intent].stages.filter((s) => s.actionable).map((s) => s.id));
    const nav = session.simId === db.simId ? session.completed.filter((id) => !actionable.has(id)) : [];
    return [...new Set([...nav, ...derived])];
  }, [session.intent, session.simId, session.completed, db.simId, derived]);

  const openRecord = useCallback((r: RecordRef) => setRecords((st) => [...st, r]), []);
  const goFromRecord = (intent: IntentId, query: string) => {
    setTrail((t) => pushStop(t, { intent: session.intent, query: session.query, session, records }, { intent, query }));
    goIntent(intent, query);
  };
  const way = trailAt(trail, session).filter((s) => s.session.simId === db.simId);
  const backTo = way[way.length - 1];
  const goBack = () => {
    if (!backTo) return;
    const { session: was, records: stack } = backTo;
    setTrail(way.slice(0, -1));
    syncCommand(was.query);
    morph(() => { setSession(was); setClarify(null); setLayoutRated(0); });
    setRecords(stack);
    setAnnounce(`Back to ${stopLabel(was)}.`);
  };
  const goFromWidget: typeof goIntent = (intent, query, stage, focusId) => {
    if (session.intent !== 'overview' && intent !== 'overview') {
      setTrail((t) => pushStop(t, { intent: session.intent, query: session.query, session, records: [] }, { intent, query }));
    }
    goIntent(intent, query, stage, focusId);
  };
  const widgetProps = { db, scope: plan.scope, intent: session.intent, entities: session.entities, refine, completeStage, goIntent: goFromWidget, widen, openRecord };

  /** Restart demo (simulation controls): a fresh Kestrel incident; progress, receipts and decisions are cleared. */
  const resetScenario = (scenario: Scenario = 'linked') => {
    morph(() => { store.reset(scenario); setRecords([]); setSnapshotAt(null); });
    setLive(true);
    setAnnounce(`Demo restarted: the Kestrel incident starts again${scenario === 'linked' ? ' after a Kestrel deploy' : scenario === 'unrelated' ? ' after an unrelated deploy' : ' with no change before it'}.`);
  };
  /** Investigate now → step 1; a confirmed incident → its Resolution step; a resolved one → straight to its timeline. */
  const investigate = () => {
    const st = incidentStatus(db);
    const resolve = INTENTS.investigate_failures.stages.findIndex((x) => x.id === 'resolve');
    goIntent('investigate_failures', INVESTIGATE, st ? resolve : 0, st?.resolved ? 'h-incident_timeline' : undefined);
  };

  const activeStage = Math.min(session.stage, plan.stages.length - 1);
  /** A name people recognise: the incident and step, or the task, merchant and step — no repeated period. */
  const inc = db.incident;
  const stageLabel = plan.mode === 'workflow' ? plan.stages[Math.min(panel === 'workspaces' ? wsStage.current : activeStage, plan.stages.length - 1)]?.label : undefined;
  const workspaceName = session.intent === 'investigate_failures' && inc
    ? `${inc.id} · ${inc.resolvedAt ? 'resolved' : stageLabel}`
    : [plan.label, filterWords(session.entities.scope, 'merchants', ' & '), stageLabel].filter(Boolean).join(' · ');
  const saveWorkspace = (name: string, notes: string) => {
    const savedStage = Math.min(wsStage.current, plan.stages.length - 1);
    const st = plan.stages[savedStage];
    const ws: SavedWorkspace = {
      id: `WS-${Date.now().toString(36).toUpperCase()}`, name, notes, savedAt: Date.now(), intent: session.intent, query: session.query,
      entities: session.entities, stage: savedStage, completed, stepView,
      pinned: learned.pinned[session.intent] ?? [], hidden: learned.hidden[session.intent] ?? [],
      summary: {
        task: plan.label, scope: scopeLabel(plan.scope, { time: true, empty: 'everything' }),
        step: plan.mode === 'workflow' ? `Step ${savedStage + 1} of ${plan.stages.length} · ${st.label}` : `${plan.stages[0].widgets.length} widgets`,
        ...(session.intent === 'investigate_failures' && inc ? { incident: `${inc.id} · ${inc.label} · ${inc.resolvedAt ? 'resolved' : `${Object.values(incidentStatus(db)!.steps).filter(Boolean).length} of 5 steps`}` } : {}),
      },
      handoff: handoffText(name, notes, plan, completed, db), sim: store.snapshot(),
    };
    const { kept, ok } = storeWorkspaces([ws, ...workspaces]);
    setWorkspaces(kept);
    setWsError(ok ? undefined : 'Browser storage is full — the oldest workspaces were removed to make room.');
    setAnnounce(`Saved workspace “${name}”.`);
  };
  /** Rebuilds the saved state: its simulation snapshot, task, scope, step, progress and pins. Live data pauses so
   * the figures are the ones that were saved; Resume live continues the simulation from there. */
  const openWorkspace = (w: SavedWorkspace) => {
    setPanel('none');
    setRecords([]);
    setLive(false);
    setSnapshotAt(w.savedAt);
    syncCommand(w.query);
    morph(() => {
      store.restore(w.sim);
      setLearned((l) => ({ ...l, pinned: { ...l.pinned, [w.intent]: w.pinned }, hidden: { ...l.hidden, [w.intent]: w.hidden } }));
      setStepViewState(w.stepView);
      setSession({ query: w.query, intent: w.intent, entities: w.entities, result: w.query ? detectIntent(w.query, learned) : null, stage: w.stage, completed: w.completed, simId: w.sim.simId });
      setClarify(null);
    }, () => anchorTo(() => document.querySelector<HTMLElement>('main .stage.active')));  // land on the saved step
    setAnnounce(`Opened workspace “${w.name}”.`);
  };
  const deleteWorkspace = (id: string) => setWorkspaces(storeWorkspaces(workspaces.filter((w) => w.id !== id)).kept);
  // Long windows ("last year") reach past the demo data: say so instead of drawing empty months.
  const firstTx = dataStart(db);
  const notices = [
    // A window that ends before it ("Q1 2026") has nothing at all: said once here, not by every empty card.
    ...(plan.scope.to !== undefined && plan.scope.to < firstTx
      ? [`No demo data for “${plan.scope.timeLabel}” — payments are on record from ${dateOf(firstTx)}`]
      : plan.scope.from !== undefined && plan.scope.from < firstTx - 3_600_000
        ? [`Demo data starts ${dateOf(firstTx)} — “${plan.scope.timeLabel}” shows the ${Math.max(1, Math.round((Math.min(plan.scope.to ?? db.now, db.now) - firstTx) / 86_400_000))} days available`] : []),
    // Bounds that contradict each other are kept as typed, and said to match nothing.
    ...(impossibleNote(plan.scope) ? [impossibleNote(plan.scope)!] : []),
    ...(earlyDayNote(plan.scope, db.now) ? [earlyDayNote(plan.scope, db.now)!] : []),
  ];
  const simulated = sim.device !== 'auto' && sim.device !== env.device;
  const classes = [
    'app', `density-${plan.density}`, `device-${ctx.device}`, `urgency-${plan.urgency}`, clarify && 'clarifying',
    ctx.a11y.largeText && 'large-text', ctx.a11y.highContrast && 'high-contrast', ctx.a11y.reducedMotion && 'reduced-motion',
    ctx.pointer === 'coarse' && 'touch',
  ].filter(Boolean).join(' ');

  const ui = (
    <div className={classes}>
      <a href="#main" className="skip">Skip to content</a>
      <header className="topbar">
        <button className="brand" onClick={() => goIntent('overview', '')} aria-label="WebMorph home">
          <LogoMark size={26} />
          <span className="wordmark">webmorph</span>
          <span className="brand-sub hide-sm hide-md">payops console</span>
        </button>
        <CommandBar learned={learned} view={view} currentKey={entitySignature(session.entities)} sync={cmdSync}
          onSubmit={submit} liveMorph={liveMorph} setLiveMorph={setLiveMorph}
          asked={asked} onLiveApply={(q, turn) => take(q, turn, false)} />
        <div className="topbar-actions">
          <button className={`live-toggle ${live ? 'on' : ''}`} onClick={() => { setLive(!live); if (!live) setSnapshotAt(null); }} aria-pressed={live} aria-label="Live data" title={live ? 'Pause live data' : 'Resume live data'}>
            <span className="live-dot" aria-hidden /><span className="hide-sm">{live ? 'Live' : 'Paused'}</span>
          </button>
          <button className="btn ghost sm" onClick={openWorkspaces} aria-label={`Saved workspaces: ${workspaces.length}`} title="Saved workspaces">
            <Icon name="bookmark" size={14} /> <span className="hide-sm hide-md">Workspaces</span>{workspaces.length > 0 && <span className="count num">{workspaces.length}</span>}
          </button>
          <button className="btn ghost sm" onClick={() => setPanel('context')} aria-label="Context and settings"><Icon name="sliders" size={14} /> <span className="hide-sm hide-md">Context</span></button>
          <button className="btn ghost sm" onClick={() => setPanel('tray')} disabled={!plan.tray.length}
            aria-label={`Hidden widgets: ${plan.tray.length}`} title="Widgets hidden by you or auto-hidden for this task">
            <Icon name="layers" size={14} /> <span className="hide-sm">Hidden</span> <span className="count num">{plan.tray.length}</span>
          </button>
        </div>
      </header>

      {session.intent === 'overview' && <IncidentBanner db={db} onInvestigate={investigate} />}

      {session.intent === 'overview' && <IntentStrip onPick={runQuery} />}

      {clarify && <ClarifyCard query={clarify.query} result={clarify.result} reason={clarify.reason} onPick={pickClarified} onDismiss={() => setClarify(null)} turn={clarify.turn} onChoice={pickChoice}
        merchants={db.merchants} onMerchant={(m) => { setClarify(null); runQuery(`How is ${m} doing?`); }} showing={plan.verb} />}

      {suggestion && (
        <div className="banner tone-accent" role="status">
          <span>Looks like you're trying to <strong>{INTENTS[suggestion.intent].label.toLowerCase()}</strong> — you've been looking at {suggestion.evidence.slice(0, 3).join(', ')}.</span>
          <span className="row gap">
            <button className="btn sm" onClick={() => goIntent(suggestion.intent, INTENTS[suggestion.intent].examples[0])}>Reorganise for it</button>
            <button className="btn ghost sm" onClick={() => setSuggestSince(Date.now())}>Not now</button>
          </span>
        </div>
      )}

      {snapshotAt !== null && !live && (
        <div className="saved-view" role="status">
          <Icon name="bookmark" size={14} /> <span>Saved workspace · data as of <strong className="num">{timeOf(snapshotAt)}</strong> · live payments paused</span>
          <button className="btn ghost sm" onClick={() => { setLive(true); setSnapshotAt(null); }}><Icon name="play" size={13} /> Resume live</button>
        </div>
      )}

      <ContextBar plan={plan} entities={session.entities} confidence={session.result?.intent === session.intent ? session.result.confidence : session.query ? -1 : null}
        notices={notices} onRemoveMention={removeMention} onExplain={() => setPanel('explain')} onHome={() => goIntent('overview', '')}
        back={backTo ? { label: stopLabel(backTo.session), record: backTo.records[backTo.records.length - 1]?.id, onBack: goBack } : undefined}
        onRate={rateCurrentLayout} rated={layoutRated} onSave={plan.navigation === 'stepper-top' ? undefined : openWorkspaces} />

      {plan.navigation === 'stepper-top' && <WorkflowNav plan={plan} activeStage={activeStage} completed={completed} setStage={plan.oneStageAtATime ? goStage : jumpTo}
        position="top" stepView={stepView} setStepView={setStepView} completeStage={completeStage} onSave={openWorkspaces} />}

      <ScaleContext.Provider value={plan.scale}>
        <Canvas plan={plan} widgetProps={widgetProps} handlers={handlers} ratings={learned.widgetWeights[session.intent] ?? {}}
          activeStage={activeStage} completed={completed}
          setStage={setStageQuiet} completeStage={completeStage} reducedMotion={!!ctx.a11y.reducedMotion} />
      </ScaleContext.Provider>

      {plan.navigation === 'stepper-bottom' && <WorkflowNav plan={plan} activeStage={activeStage} completed={completed} setStage={goStage} position="bottom" />}

      {undo && (
        <div className="toast" role="status">
          <span>Hid <strong>{META[undo.id]?.title}</strong> — it's under Hidden</span>
          <button className="btn ghost sm" onClick={() => { morph(() => setLearned((l) => setHidden(l, undo.intent, undo.id, false))); setUndo(null); }}>
            <Icon name="undo" size={14} /> Undo
          </button>
        </div>
      )}

      <div className="sr-only" aria-live="polite">{announce}</div>

      {panel === 'explain' && <ExplainPanel result={session.result} plan={plan} ctx={ctx} entities={session.entities} onClose={() => setPanel('none')} />}
      {panel === 'context' && <SimulatorPanel sim={sim} setSim={setSim} env={env} theme={theme} setTheme={setThemeState} accent={accent} setAccent={setAccentState} onClose={() => setPanel('none')}
        live={live} setLive={(v) => { setLive(v); if (v) setSnapshotAt(null); }}
        scenario={db.scenario ?? 'linked'} onResetLearning={() => { setLearned(emptyLearned()); setPanel('none'); }} onResetData={(sc) => { setPanel('none'); resetScenario(sc); }} />}
      {panel === 'workspaces' && <WorkspacesPanel items={workspaces} error={wsError} onClose={() => setPanel('none')} onSave={saveWorkspace} onOpen={openWorkspace} onDelete={deleteWorkspace}
        defaultName={workspaceName} />}
      {records.length > 0 && <RecordPanel db={db} stack={records} open={openRecord} back={() => setRecords((st) => st.slice(0, -1))} onClose={() => setRecords([])}
        goIntent={goFromRecord} />}
      {panel === 'tray' && <TrayPanel plan={plan} onClose={() => setPanel('none')} onRestore={(id) => morph(() => setLearned((l) => {
        const unhidden = setHidden(l, session.intent, id, false);
        return (unhidden.pinned[session.intent] ?? []).includes(id) ? unhidden : togglePin(unhidden, session.intent, id);
      }))} />}
    </div>
  );

  return simulated ? <div className="sim-stage"><div className={`sim-frame sim-${ctx.device}`} style={{ width: SIM_SIZES[ctx.device] }}>{ui}</div></div> : ui;
}
