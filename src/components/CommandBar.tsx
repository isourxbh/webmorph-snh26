import { useEffect, useRef, useState } from 'react';
import { detectIntent, type IntentResult } from '../engine/detect';
import { INTENTS, INTENT_LIST, type IntentId } from '../engine/intents';
import type { Learned } from '../engine/adaptation';
import { entitySignature } from '../engine/entities';
import { Icon } from './Icons';

const RECENT_KEY = 'webmorph.recent.v1';
const loadRecent = (): string[] => { try { return JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]'); } catch { return []; } };

const EXAMPLES = [
  "Investigate today's failed transactions",
  'URGENT: card payments failing on Kestrel!',
  "Reconcile yesterday's settlements",
  'Show revenue trends for last week',
  'Compare UPI vs card success rate',
  'Any suspicious card testing today?',
  'Review open chargebacks',
  'How is Saffron Kitchen doing?',
];

interface SpeechRecognitionLike { lang: string; interimResults: boolean; onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void; onend: () => void; start: () => void; stop: () => void }

export function CommandBar({ learned, current, currentKey, sync, onSubmit, onLiveApply, liveMorph, setLiveMorph }: {
  learned: Learned;
  current: IntentId;
  /** entitySignature() of what the canvas shows now; live morph fires when the typed request differs. */
  currentKey: string;
  /** Text set from outside (← Overview clears it; quick-start cards fill it). Applied whenever `n` changes. */
  sync: { text: string; n: number };
  onSubmit: (q: string) => void;
  onLiveApply: (r: IntentResult) => void;
  liveMorph: boolean;
  setLiveMorph: (v: boolean) => void;
}) {
  const [text, setText] = useState('');
  const [preview, setPreview] = useState<IntentResult | null>(null);
  const [focused, setFocused] = useState(false);
  const [listening, setListening] = useState(false);
  const [recent, setRecent] = useState<string[]>(loadRecent);
  const inputRef = useRef<HTMLInputElement>(null);
  const recRef = useRef<SpeechRecognitionLike | null>(null);
  /** The text whose result is already on screen: live morph never re-applies it (no snapping back). */
  const applied = useRef('');

  useEffect(() => {
    if (!sync.n) return;
    setText(sync.text);
    setPreview(null);
    applied.current = sync.text.trim();
  }, [sync]);

  // Ctrl/Cmd + K focuses the command bar from anywhere.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); inputRef.current?.focus(); inputRef.current?.select(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Real-time intent preview while typing (debounced).
  useEffect(() => {
    if (!text.trim()) { setPreview(null); return; }
    const t = setTimeout(() => setPreview(detectIntent(text, learned)), 90);
    return () => clearTimeout(t);
  }, [text, learned]);

  // Live morph: once the user pauses (~300 ms) and we are confident, transform the UI without pressing Enter.
  // It fires when the task OR any filter / time window / topic changes ("last week" → "last month", "card" → "upi").
  useEffect(() => {
    if (!liveMorph || !preview?.intent || preview.needsClarification || preview.confidence < 0.62) return;
    if (preview.query.trim() === applied.current) return;
    if (preview.intent === current && entitySignature(preview.entities) === currentKey) return;
    const t = setTimeout(() => { applied.current = preview.query.trim(); onLiveApply(preview); }, 300);
    return () => clearTimeout(t);
  }, [preview, liveMorph, current, currentKey, onLiveApply]);

  const submit = (q = text) => {
    if (!q.trim()) return;
    applied.current = q.trim();
    onSubmit(q);
    setText(q);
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

  return (
    <div className={`commandbar ${focused ? 'focused' : ''}`}>
      <form className="cmd-form" role="search" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <span className="cmd-icon" aria-hidden><Icon name="sparkle" /></span>
        <label htmlFor="cmd" className="sr-only">Describe what you want to do</label>
        <input
          id="cmd" ref={inputRef} value={text} autoComplete="off" spellCheck={false}
          placeholder="What are you trying to do?  e.g. “Investigate today's failed transactions”"
          onChange={(e) => setText(e.target.value)}
          onFocus={() => setFocused(true)} onBlur={() => setTimeout(() => setFocused(false), 150)}
          aria-describedby="cmd-preview"
        />
        {SpeechCtor && (
          <button type="button" className={`icon-btn ${listening ? 'rec' : ''}`} onClick={toggleVoice} aria-label={listening ? 'Stop voice input' : 'Speak your intent'} title="Voice input">
            <Icon name={listening ? 'stop' : 'mic'} />
          </button>
        )}
        <kbd className="hide-sm">Ctrl K</kbd>
        <button type="submit" className="btn">Morph</button>
      </form>

      <div id="cmd-preview" className="cmd-preview" aria-live="polite">
        {preview && pIntent ? (
          <>
            <span className="muted small">Understood as</span>
            <span className={`intent-pill ${preview.needsClarification ? 'unsure' : ''}`}><Icon name={pIntent.icon} size={12} /> {pIntent.label}</span>
            <span className="confbar" title={`Confidence ${(conf * 100).toFixed(0)}%`}><span style={{ width: `${conf * 100}%` }} /></span>
            <span className="small num">{(conf * 100).toFixed(0)}%</span>
            {preview.entities.mentions.map((m, i) => <span key={i} className="chip static">{m.label}</span>)}
            {preview.entities.ignored?.map((n) => <span key={n.term} className="chip static notice" title={n.note}><Icon name="info" size={12} /> “{n.term}” not tracked</span>)}
            {preview.needsClarification && <span className="small tone-warn">— not sure, I'll ask</span>}
          </>
        ) : preview ? (
          <span className="muted small">No task recognised yet — keep typing, or pick an example.</span>
        ) : (
          <span className="muted small">Type a goal, not a page. The interface rebuilds itself around it.</span>
        )}
        <label className="toggle small">
          <input type="checkbox" checked={liveMorph} onChange={(e) => setLiveMorph(e.target.checked)} /> Live morph while typing
        </label>
      </div>

      {focused && !text && (
        <div className="cmd-suggest" role="listbox" aria-label="Examples">
          {recent.length > 0 && <div className="suggest-group muted small">Recent</div>}
          {recent.map((ex) => (
            <button key={`r-${ex}`} role="option" aria-selected={false} className="suggest-item" onMouseDown={(e) => { e.preventDefault(); setText(ex); submit(ex); }}>
              <Icon name="retry" size={14} className="muted" /> {ex}
            </button>
          ))}
          <div className="suggest-group muted small">Try</div>
          {EXAMPLES.map((ex) => (
            <button key={ex} role="option" aria-selected={false} className="suggest-item" onMouseDown={(e) => { e.preventDefault(); setText(ex); submit(ex); }}>
              <Icon name="search" size={14} className="muted" /> {ex}
            </button>
          ))}
          <div className="suggest-foot muted small">{INTENT_LIST.length} tasks + custom workspaces from any mix of topics · typo-tolerant · learns from your corrections</div>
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
