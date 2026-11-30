import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { store, useDb } from './data/store';
import type { Scope } from './data/query';
import { useEnvironment } from './hooks/useEnvironment';
import { detectIntent, type IntentResult } from './engine/detect';
import { extractEntities, type Entities } from './engine/entities';
import { INTENTS, type IntentId } from './engine/intents';
import { planLayout } from './engine/planner';
import type { UIContext } from './engine/context';
import {
  emptyLearned, implicitIntent, learnCorrection, loadLearned, rateLayout, rateWidget, recordInteraction,
  saveLearned, setHidden, togglePin, type Learned,
} from './engine/adaptation';
import { CommandBar } from './components/CommandBar';
import { Canvas, WorkflowNav } from './components/Canvas';
import { ClarifyCard, ContextBar, ExplainPanel, SimulatorPanel, TrayPanel, type SimState } from './components/Panels';

interface Session {
  query: string;
  intent: IntentId;
  entities: Entities;
  result: IntentResult | null;
  stage: number;
  completed: string[];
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

export default function App() {
  const db = useDb();
  const env = useEnvironment();
  const [learned, setLearned] = useState<Learned>(loadLearned);
  const [session, setSession] = useState<Session>(loadSession);
  const [sim, setSim] = useState<SimState>({ device: 'auto', urgency: 'auto', density: 'auto', a11y: {} });
  const [panel, setPanel] = useState<'none' | 'explain' | 'context' | 'tray'>('none');
  const [clarify, setClarify] = useState<{ query: string; result: IntentResult | null; reason: 'unsure' | 'wrong' } | null>(null);
  const [liveMorph, setLiveMorph] = useState(false);
  const [suggestSince, setSuggestSince] = useState(() => Date.now());
  const [layoutRated, setLayoutRated] = useState<1 | -1 | 0>(0);
  const [announce, setAnnounce] = useState('');
  const lastInteract = useRef<{ id: string; ts: number }>({ id: '', ts: 0 });

  useEffect(() => saveLearned(learned), [learned]);
  useEffect(() => { try { localStorage.setItem(SESSION_KEY, JSON.stringify(session)); } catch { /* ignore */ } }, [session]);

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
    };
  }, [env, sim]);

  const plan = useMemo(
    () => planLayout({ intent: session.intent, entities: session.entities, ctx, learned, now: db.now }),
    [session.intent, session.entities, ctx, learned, db.now],
  );

  // ---- real-time transformation: animate between layouts with the View Transitions API ----
  const morph = useCallback((fn: () => void) => {
    const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
    if (!doc.startViewTransition || ctx.a11y.reducedMotion) { fn(); return; }
    doc.startViewTransition(() => flushSync(fn));
  }, [ctx.a11y.reducedMotion]);

  const apply = useCallback((intent: IntentId, entities: Entities, query: string, result: IntentResult | null) => {
    morph(() => {
      setSession({ query, intent, entities, result, stage: 0, completed: [] });
      setClarify(null);
      setLayoutRated(0);
      setSuggestSince(Date.now());
    });
    setAnnounce(`Interface reorganised for ${INTENTS[intent].label}.`);
  }, [morph]);

  const submit = useCallback((q: string) => {
    const r = detectIntent(q, learned);
    if (r.needsClarification || !r.intent) { setClarify({ query: q, result: r, reason: 'unsure' }); return; }
    apply(r.intent, r.entities, q, r);
  }, [learned, apply]);

  const goIntent = useCallback((intent: IntentId, query: string) => {
    apply(intent, extractEntities(query, Date.now()), query, detectIntent(query, learned));
  }, [apply, learned]);

  const pickClarified = (intent: IntentId) => {
    if (!clarify) return;
    setLearned((l) => learnCorrection(l, clarify.query, intent, clarify.reason === 'wrong' ? session.intent : null));
    const entities = clarify.result?.entities ?? extractEntities(clarify.query, Date.now());
    apply(intent, entities, clarify.query, clarify.result);
  };

  // ---- entity chips: remove / refine re-plans instantly ----
  const removeMention = (i: number) => {
    const m = session.entities.mentions[i];
    const scope: Scope = { ...session.entities.scope };
    let { urgency, timeExplicit, compare } = session.entities;
    if (m.key === 'timeLabel') { delete scope.from; delete scope.to; delete scope.timeLabel; timeExplicit = false; }
    else if (m.key === 'urgency') urgency = 0;
    else if (m.key === 'minAmount' || m.key === 'maxAmount') delete scope[m.key];
    else {
      const arr = (scope[m.key] as string[] | undefined)?.filter((v) => v !== m.value);
      (scope as Record<string, unknown>)[m.key] = arr?.length ? arr : undefined;
      if (compare) { const values = compare.values.filter((v) => v !== m.value); compare = values.length >= 2 ? { ...compare, values } : undefined; }
    }
    const mentions = session.entities.mentions.filter((_, j) => j !== i);
    morph(() => setSession({ ...session, entities: { ...session.entities, scope, urgency, timeExplicit, compare, mentions } }));
  };

  const refine = useCallback((patch: Partial<Scope>) => {
    morph(() => setSession((s) => {
      const mentions = [...s.entities.mentions];
      for (const [k, v] of Object.entries(patch)) {
        if (Array.isArray(v)) v.forEach((x) => { if (!mentions.some((m) => m.value === x)) mentions.push({ key: k as keyof Scope, label: String(x), value: String(x) }); });
      }
      return { ...s, entities: { ...s.entities, scope: { ...s.entities.scope, ...patch }, mentions } };
    }));
  }, [morph]);

  const completeStage = useCallback((id: string) => {
    setSession((s) => {
      if (s.completed.includes(id)) return s;
      const completed = [...s.completed, id];
      const idx = INTENTS[s.intent].stages.findIndex((st) => st.id === id);
      const nextOpen = INTENTS[s.intent].stages.findIndex((st, i) => i > idx && !completed.includes(st.id));
      return { ...s, completed, stage: idx === s.stage && nextOpen >= 0 ? nextOpen : s.stage };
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
    onHide: (id: string) => morph(() => setLearned((l) => setHidden(l, session.intent, id, true))),
    onRate: (id: string, d: number) => morph(() => setLearned((l) => rateWidget(l, session.intent, id, d))),
  }), [session.intent, morph]);

  const suggestion = useMemo(() => implicitIntent(learned, suggestSince, session.intent), [learned, suggestSince, session.intent]);

  const rateCurrentLayout = (v: 1 | -1, reason?: 'cluttered' | 'missing' | 'wrong-task') => {
    setLayoutRated(v);
    if (reason === 'wrong-task') { setClarify({ query: session.query, result: session.result, reason: 'wrong' }); return; }
    morph(() => setLearned((l) => rateLayout(l, session.intent, v, reason, plan.supporting.length || 4)));
  };

  // Proactive nudge: a live critical alert while the user sits on the generic dashboard.
  const critical = db.events.find((e) => e.severity === 'critical' && db.now - e.ts < 4 * 3_600_000);
  const kestrelOk = db.gateways.every((g) => g.status === 'healthy');

  const widgetProps = { db, scope: plan.scope, intent: session.intent, entities: session.entities, refine, completeStage, goIntent };
  const simulated = sim.device !== 'auto' && sim.device !== env.device;
  const classes = [
    'app', `density-${plan.density}`, `device-${ctx.device}`, `urgency-${plan.urgency}`,
    ctx.a11y.largeText && 'large-text', ctx.a11y.highContrast && 'high-contrast', ctx.a11y.reducedMotion && 'reduced-motion',
    ctx.pointer === 'coarse' && 'touch',
  ].filter(Boolean).join(' ');

  const ui = (
    <div className={classes}>
      <a href="#main" className="skip">Skip to content</a>
      <header className="topbar">
        <button className="brand" onClick={() => goIntent('overview', '')} aria-label="WebMorph home">
          <svg viewBox="0 0 32 32" width="26" height="26" aria-hidden><rect width="32" height="32" rx="8" fill="var(--accent)" /><path d="M7 22V10l5 7 4-7 4 7 5-7v12" stroke="#fff" strokeWidth="2.6" fill="none" strokeLinejoin="round" strokeLinecap="round" /></svg>
          <span><strong>WebMorph</strong><span className="brand-sub hide-sm"> · PayOps console</span></span>
        </button>
        <div className="topbar-actions">
          <button className="btn ghost sm" onClick={() => setPanel('context')}>⚙ Context</button>
          <button className="btn ghost sm" onClick={() => setPanel('tray')} disabled={!plan.tray.length}>Tray {plan.tray.length}</button>
        </div>
      </header>

      <CommandBar learned={learned} current={session.intent} onSubmit={submit} liveMorph={liveMorph} setLiveMorph={setLiveMorph}
        onLiveApply={(r) => r.intent && apply(r.intent, r.entities, r.query, r)} />

      {clarify && <ClarifyCard query={clarify.query} result={clarify.result} reason={clarify.reason} onPick={pickClarified} onDismiss={() => setClarify(null)} />}

      {session.intent === 'overview' && critical && !kestrelOk && (
        <div className="banner tone-bad" role="status">
          <span><strong>Critical:</strong> {critical.title}</span>
          <button className="btn sm" onClick={() => goIntent('investigate_failures', "Investigate today's failed transactions")}>Investigate now →</button>
        </div>
      )}

      {suggestion && (
        <div className="banner tone-accent" role="status">
          <span>Looks like you're trying to <strong>{INTENTS[suggestion.intent].label.toLowerCase()}</strong> — you've been looking at {suggestion.evidence.slice(0, 3).join(', ')}.</span>
          <span className="row gap">
            <button className="btn sm" onClick={() => goIntent(suggestion.intent, INTENTS[suggestion.intent].examples[0])}>Reorganise for it</button>
            <button className="btn ghost sm" onClick={() => setSuggestSince(Date.now())}>Not now</button>
          </span>
        </div>
      )}

      <ContextBar plan={plan} entities={session.entities} confidence={session.result?.intent === session.intent ? session.result.confidence : session.query ? -1 : null}
        onRemoveMention={removeMention} onExplain={() => setPanel('explain')} onHome={() => goIntent('overview', '')}
        onRate={rateCurrentLayout} rated={layoutRated} />

      {plan.navigation === 'stepper-top' && <WorkflowNav plan={plan} activeStage={session.stage} completed={session.completed} setStage={(i) => setSession({ ...session, stage: i })} position="top" />}

      <Canvas plan={plan} widgetProps={widgetProps} handlers={handlers} ratings={learned.widgetWeights[session.intent] ?? {}}
        activeStage={Math.min(session.stage, plan.stages.length - 1)} completed={session.completed}
        setStage={(i) => setSession((s) => ({ ...s, stage: i }))} completeStage={completeStage} reducedMotion={!!ctx.a11y.reducedMotion} />

      {plan.navigation === 'stepper-bottom' && <WorkflowNav plan={plan} activeStage={session.stage} completed={session.completed} setStage={(i) => morph(() => setSession({ ...session, stage: i }))} position="bottom" />}

      <div className="sr-only" aria-live="polite">{announce}</div>

      {panel === 'explain' && <ExplainPanel result={session.result} plan={plan} ctx={ctx} onClose={() => setPanel('none')} />}
      {panel === 'context' && <SimulatorPanel sim={sim} setSim={(s) => morph(() => setSim(s))} env={env} onClose={() => setPanel('none')}
        onResetLearning={() => { setLearned(emptyLearned()); setPanel('none'); }} onResetData={() => { store.reset(); setPanel('none'); }} />}
      {panel === 'tray' && <TrayPanel plan={plan} onClose={() => setPanel('none')} onRestore={(id) => morph(() => setLearned((l) => {
        const unhidden = setHidden(l, session.intent, id, false);
        return (unhidden.pinned[session.intent] ?? []).includes(id) ? unhidden : togglePin(unhidden, session.intent, id);
      }))} />}
    </div>
  );

  return simulated ? <div className="sim-stage"><div className={`sim-frame sim-${ctx.device}`} style={{ width: SIM_SIZES[ctx.device] }}>{ui}</div></div> : ui;
}
