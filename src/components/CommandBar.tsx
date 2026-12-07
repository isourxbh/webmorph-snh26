import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { INTENTS, INTENT_LIST, type IntentId } from '../engine/intents';
import type { Learned } from '../engine/adaptation';
import { droppedMentions, entitySignature } from '../engine/entities';
import { converse, followUpLine, liveApplicable, type Turn, type View } from '../engine/converse';
import { Icon } from './Icons';

export function isCommandShortcut(e: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'key'>) {
  return (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && !document.querySelector('[role="dialog"]');
}

const RECENT_KEY = 'webmorph.recent.v1';
const loadRecent = (): string[] => { try { return JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]'); } catch { return []; } };

const EXAMPLES = [
  "Investigate today's failed transactions",
  'URGENT: card payments failing on Kestrel!',
  "Reconcile yesterday's settlements",
  'Show revenue trends for last week',
  'Compare UPI vs card success rate',
  'Card success rate today vs yesterday',
  'Any suspicious card testing today?',
  'Review open chargebacks',
  'How is Saffron Kitchen doing?',
];

interface SpeechRecognitionLike { lang: string; interimResults: boolean; onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void; onend: () => void; start: () => void; stop: () => void }

/**
 * The command bar, inline in the header. Its helper panel (live preview while typing, recent commands and
 * examples when empty) opens on focus and collapses once a task is applied. Fully keyboard operable as a
 * combobox: ↑ / ↓ pick an option, Enter runs it, Tab puts it in the box to edit, Escape closes the panel.
 */
/** What Enter does with the text as typed: ask, show the options, let you pick the task, or morph the page. */
export function enterHint(turn: Turn | null | undefined, dropped: string[], liveMorph: boolean): string {
  if (turn?.kind === 'ask') return 'Enter to ask';
  if (turn?.kind === 'unsupported') return 'Enter to see options';
  // Not sure which task: Enter opens the task picker, it applies nothing.
  if (turn?.kind === 'clarify') return 'Enter to pick the task';
  if (dropped.length) return `Enter removes ${dropped.join(', ')}`;
  return `Enter to ${liveMorph ? 'apply now' : 'morph'}`;
}

export function CommandBar({ learned, view, currentKey, sync, onSubmit, onLiveApply, liveMorph, setLiveMorph, asked }: {
  learned: Learned;
  /** What the canvas shows now: a request is read against it (follow-ups keep what they don't change). */
  view: View;
  /** entitySignature() of what the canvas shows now; live morph fires when the typed request differs. */
  currentKey: string;
  /** Text set from outside (← Overview clears it; quick-start cards fill it). Applied whenever `n` changes. */
  sync: { text: string; n: number };
  onSubmit: (q: string) => void;
  onLiveApply: (q: string, turn: Turn) => void;
  /** The question on screen: typing one of its answers previews (and applies) that answer. */
  asked?: Extract<Turn, { kind: 'ask' }>;
  liveMorph: boolean;
  setLiveMorph: (v: boolean) => void;
}) {
  const current = view.intent;
  const [text, setText] = useState('');
  const [turn, setTurn] = useState<Turn | null>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [listening, setListening] = useState(false);
  const [recent, setRecent] = useState<string[]>(loadRecent);
  const inputRef = useRef<HTMLInputElement>(null);
  const recRef = useRef<SpeechRecognitionLike | null>(null);
  /** The text whose result is already on screen: live morph never re-applies it (no snapping back). */
  const applied = useRef('');

  useEffect(() => {
    if (!sync.n) return;
    setText(sync.text);
    setTurn(null);
    setOpen(false);
    applied.current = sync.text.trim();
  }, [sync]);

  // Ctrl/Cmd + K focuses the command bar from anywhere.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isCommandShortcut(e)) { e.preventDefault(); inputRef.current?.focus(); inputRef.current?.select(); setOpen(true); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Real-time reading while typing (debounced), against the view on screen: "what about yesterday?" previews as
  // a follow-up of it.
  useEffect(() => {
    if (!text.trim()) { setTurn(null); return; }
    const t = setTimeout(() => setTurn(converse(text, view, learned, undefined, asked)), 90);
    return () => clearTimeout(t);
  }, [text, learned, view, asked]);
  const preview = turn?.result ?? null;
  const ready = turn?.kind === 'apply' ? turn.result : null;
  const live = text.trim() ? liveApplicable(text, turn) : null;

  // Filters the page shows that the half-typed text no longer has ("yesterd…" mid-edit): live morph keeps the
  // page as it is instead of snapping back to the default period; Enter applies the removal on purpose.
  // (A follow-up keeps them by construction.)
  const dropped = ready && !ready.followUp && ready.intent === current ? droppedMentions(view.entities, ready.entities) : [];

  // Live morph: once the user pauses (~300 ms) on a finished word and the request is understood, transform the UI
  // without pressing Enter. Questions, requests the data can't answer and half-typed words never touch the page:
  // it keeps the last valid view until Enter.
  useEffect(() => {
    if (!liveMorph || !live || live.query !== text) return;
    if (live.query.trim() === applied.current) return;
    if (live.intent === current && entitySignature(live.entities) === currentKey) return;
    if (dropped.length) return;
    const t = setTimeout(() => { applied.current = live.query.trim(); onLiveApply(live.query, turn!); }, 300);
    return () => clearTimeout(t);
  }, [live, text, turn, liveMorph, current, currentKey, onLiveApply, dropped.length]);

  const submit = (q = text) => {
    if (!q.trim()) return;
    applied.current = q.trim();
    onSubmit(q);
    setText(q);
    setOpen(false); // the helper collapses once a task is applied
    setActive(-1);
    // Remember the last few distinct commands for one-click reuse.
    const next = [q.trim(), ...recent.filter((r) => r.toLowerCase() !== q.trim().toLowerCase())].slice(0, 5);
    setRecent(next);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  };

  const SR = (window as unknown as { SpeechRecognition?: new () => SpeechRecognitionLike; webkitSpeechRecognition?: new () => SpeechRecognitionLike });
  const SpeechCtor = SR.SpeechRecognition ?? SR.webkitSpeechRecognition;
  const toggleVoice = () => {
    if (!SpeechCtor) return;
    if (listening) { recRef.current?.stop(); return; }
    const rec = new SpeechCtor();
    rec.lang = 'en-IN';
    rec.interimResults = true;
    let finalText = '';
    rec.onresult = (e) => { finalText = Array.from(e.results).map((r) => r[0].transcript).join(' '); setText(finalText); };
    rec.onend = () => { setListening(false); if (finalText) submit(finalText); };
    recRef.current = rec;
    setListening(true);
    rec.start();
  };

  const conf = preview?.confidence ?? 0;
  const pIntent = preview?.intent ? INTENTS[preview.intent] : null;
  const options = text.trim() ? [] : [
    ...recent.map((t) => ({ t, recent: true })),
    ...EXAMPLES.filter((e) => !recent.some((r) => r.toLowerCase() === e.toLowerCase())).map((t) => ({ t, recent: false })),
  ];
  const optId = (i: number) => `cmd-opt-${i}`;
  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setOpen(true);
      if (!options.length) return;
      setActive((a) => e.key === 'ArrowDown' ? (a + 1) % options.length : a <= 0 ? options.length - 1 : a - 1);
    } else if (e.key === 'Enter' && open && active >= 0 && options[active]) {
      e.preventDefault();
      submit(options[active].t);
    } else if (e.key === 'Escape' && open) {
      e.preventDefault();
      setOpen(false);
      setActive(-1);
    } else if (e.key === 'Tab' && !e.shiftKey && open && active >= 0 && options[active]) {
      // Tab copies the picked command into the box to edit, without running it (live morph waits for an edit too).
      e.preventDefault();
      const t = options[active].t;
      applied.current = t.trim();
      setText(t);
      setActive(-1);
    } else if (e.key === 'Tab') setOpen(false);
  };
  const expanded = open && (!!text.trim() || options.length > 0);

  return (
    <div className={`commandbar ${open ? 'focused' : ''}`}>
      <form className="cmd-form" role="search" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <span className="cmd-icon" aria-hidden><Icon name="sparkle" /></span>
        <label htmlFor="cmd" className="sr-only">Describe what you want to do</label>
        <input
          id="cmd" ref={inputRef} value={text} autoComplete="off" spellCheck={false}
          role="combobox" aria-expanded={expanded} aria-controls="cmd-panel" aria-autocomplete="list"
          aria-activedescendant={expanded && active >= 0 ? optId(active) : undefined}
          placeholder="What are you trying to do?"
          onChange={(e) => { setText(e.target.value); setOpen(true); setActive(-1); }}
          onFocus={() => setOpen(true)} onBlur={() => { setOpen(false); setActive(-1); }} onKeyDown={onKeyDown}
          aria-describedby="cmd-status"
        />
        <label className="live-switch" title="Rebuild the page as you type, without pressing Enter">
          <input type="checkbox" checked={liveMorph} onChange={(e) => setLiveMorph(e.target.checked)} /> <span className="hide-sm">Live morph</span>
        </label>
        {SpeechCtor && (
          <button type="button" className={`icon-btn ${listening ? 'rec' : ''}`} onClick={toggleVoice} aria-label={listening ? 'Stop voice input' : 'Speak your intent'} title="Voice input">
            <Icon name={listening ? 'stop' : 'mic'} />
          </button>
        )}
        <kbd className="hide-sm hide-md">Ctrl K</kbd>
        <button type="submit" className="btn">Morph</button>
      </form>

      <div id="cmd-status" className="sr-only" aria-live="polite">
        {turn?.kind === 'ask' ? `Will ask: ${turn.question}` : turn?.kind === 'unsupported' ? `Can't show this: ${turn.message}`
          : preview && pIntent ? `Understood as ${pIntent.label}${ready?.followUp?.changed.length ? `, follow-up: ${followUpLine(ready.followUp)}` : ''}, ${(conf * 100).toFixed(0)} percent confident${preview.needsClarification ? ', will ask to clarify' : ''}.` : ''}
      </div>

      {expanded && (
        // mousedown keeps focus in the input, so picking with the mouse never closes the panel first.
        <div id="cmd-panel" className="cmd-panel" role={text.trim() ? undefined : 'listbox'} aria-label="Command suggestions" onMouseDown={(e) => e.preventDefault()}>
          {text.trim() ? (
            <div className="cmd-preview">
              {turn?.kind === 'ask' || turn?.kind === 'unsupported' ? (
                <>
                  <span className={`intent-pill unsure`}><Icon name={turn.kind === 'ask' ? 'help' : 'info'} size={12} /> {turn.kind === 'ask' ? 'Will ask' : 'Can’t show this'}</span>
                  <span className="small cmd-say">{turn.kind === 'ask' ? turn.question : turn.message}</span>
                </>
              ) : preview && pIntent ? (
                <>
                  <span className="muted small">Understood as</span>
                  <span className={`intent-pill ${preview.needsClarification ? 'unsure' : ''}`}><Icon name={pIntent.icon} size={12} /> {pIntent.label}</span>
                  <span className="confbar" title={`Confidence ${(conf * 100).toFixed(0)}%`}><span style={{ width: `${conf * 100}%` }} /></span>
                  <span className="small num">{(conf * 100).toFixed(0)}%</span>
                  {ready?.followUp?.changed.length
                    ? <span className="small cmd-follow"><strong>Follow-up</strong> · {followUpLine(ready.followUp)}</span>
                    : preview.entities.mentions.map((m, i) => <span key={i} className="chip static">{m.label}</span>)}
                  {preview.entities.ignored?.map((n) => <span key={n.term} className="chip static notice" title={n.note}><Icon name="info" size={12} /> {n.chip ?? <>“{n.term}” not tracked</>}</span>)}
                  {preview.repairs?.length ? <span className="small muted cmd-repairs">read {preview.repairs.map((r) => `“${r.from}” as “${r.to}”`).join(', ')}</span> : null}
                  {preview.needsClarification && <span className="small tone-warn">— not sure, I'll ask</span>}
                </>
              ) : preview ? (
                <span className="muted small">No task recognised yet — keep typing, or pick an example.</span>
              ) : <span className="muted small">Reading…</span>}
              <span className="cmd-hint muted small">{enterHint(turn, dropped, liveMorph)}</span>
            </div>
          ) : (
            <>
              {/* Two columns read top to bottom (Recent, then Try), so ↓ walks down one column and on into the next. */}
              {[true, false].map((isRecent) => {
                const col = options.map((o, i) => ({ ...o, i })).filter((o) => o.recent === isRecent);
                return col.length ? (
                  <div key={String(isRecent)} className="suggest-col" role="group" aria-label={isRecent ? 'Recent' : 'Try'}>
                    <div className="suggest-head muted small">{isRecent ? 'Recent' : 'Try'}</div>
                    {col.map((o) => (
                      <div key={o.t} id={optId(o.i)} role="option" aria-selected={o.i === active} className={`suggest-item ${o.i === active ? 'active' : ''}`}
                        onMouseEnter={() => setActive(o.i)} onClick={() => submit(o.t)}>
                        <Icon name={o.recent ? 'retry' : 'search'} size={14} className="muted" /> <span className="suggest-text">{o.t}</span>
                      </div>
                    ))}
                  </div>
                ) : null;
              })}
              <div className="suggest-foot muted small"><span>↑ ↓ to pick · Tab to edit · Enter to run · Esc to close</span><span>{INTENT_LIST.length} tasks + custom workspaces from any mix of topics · typo-tolerant</span></div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** Quick-start cards under the command bar: one per task, each runs a real example request. */
const QUICK: { id: IntentId; example: string }[] = [
  { id: 'investigate_failures', example: "Investigate today's failed transactions" },
  { id: 'custom_view', example: 'Show latency, error codes and refunds for Meridian Bank' },
  { id: 'analyze_revenue', example: 'Show revenue trends for last week' },
  { id: 'reconcile_settlements', example: "Reconcile yesterday's settlements" },
  { id: 'compare', example: 'Compare UPI vs card success rate' },
  { id: 'review_fraud', example: 'Any suspicious card testing today?' },
  { id: 'manage_disputes', example: 'Review open chargebacks' },
  { id: 'gateway_health', example: 'Is the Kestrel gateway healthy?' },
  { id: 'process_refunds', example: 'Process pending refunds' },
  { id: 'merchant_health', example: 'How is Saffron Kitchen doing?' },
];

export function IntentStrip({ onPick }: { onPick: (q: string) => void }) {
  return (
    <nav className="intent-strip" aria-label="Quick start">
      <ul>
        {QUICK.map((c) => (
          <li key={c.id}>
            <button type="button" className="intent-card lift" onClick={() => onPick(c.example)}>
              <span className="intent-card-icon" aria-hidden><Icon name={INTENTS[c.id].icon} /></span>
              <span className="intent-card-text">
                <strong>{INTENTS[c.id].label}</strong>
                <span>“{c.example}”</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}
