import { useState, type ReactNode } from 'react';
import type { Scope } from '../data/query';
import { attemptsOf, dateOf, inr, pct, plural, timeOf, vsNormal, whenOf } from '../data/query';
import { inPeriod } from '../data/periods';
import { api } from '../data/store';
import { ERROR_CODES, startOfDay, todayWindow } from '../data/generate';
import { countFigure } from '../data/measures';
import { duration, incidentStatus, OBSERVE_MIN, sinceOnset, type IncidentStatus } from '../data/incident';
import type { Incident, OpsEvent, Transaction } from '../data/types';
import { baselineText, describeCluster, rateCounts, type Cluster } from '../engine/analysis';
import { BrandName, Icon } from '../components/Icons';
import { useFlash } from '../components/clipboard';
import { BarList, DataTable, Empty, Kpi, KpiRow, Pill } from './primitives';
import { downloadCsv, rootCauseOf, useRootCause, useScoped, type W } from './shared';
import { extraRows, useGrow } from './space';

/** Still failing vs already recovered are separate numbers, so "7" and "53" can't be mistaken for each other. */
export const impactSummary: W = ({ db, scope, entities }) => {
  const tx = useScoped(db, scope);
  const failed = tx.filter((t) => t.status === 'failed');
  const retried = tx.filter((t) => t.retried).length;
  const recovered = tx.filter((t) => t.retried && t.status === 'success').length;
  const ever = failed.length + recovered;
  return (
    <KpiRow>
      <Kpi label="Still failed" answer={countFigure(entities.question, scope) === 'failed'} value={failed.length.toLocaleString('en-IN')} tone="bad" sub={recovered ? `of ${ever.toLocaleString('en-IN')} that failed` : 'none recovered yet'} />
      <Kpi label="Revenue still at risk" value={inr(failed.reduce((s, t) => s + t.amount, 0))} tone="bad" sub="excludes recovered payments" />
      <Kpi label="Customers affected" value={String(new Set(failed.map((t) => t.customerId)).size)} sub="with a payment still failing" />
      <Kpi label="Recovered by retry" value={String(recovered)} tone={recovered ? 'good' : 'neutral'} sub={retried ? `of ${retried} retried` : 'nothing retried yet'} />
    </KpiRow>
  );
};

const RECOVERED = 'RECOVERED';

export const failedTx: W = ({ db, scope, variant, openRecord }) => {
  const [code, setCode] = useState<string | null>(null);
  const [saved, flash] = useFlash<true>();
  const scoped = useScoped(db, scope);
  const all = scoped.filter((t) => t.status === 'failed');
  // Recovered by retry: they left the failed list, but they are where "did it go through in the end?" is answered.
  const recovered = scoped.filter((t) => t.retried && t.status === 'success');
  const codes = [...new Set(all.map((t) => t.errorCode ?? 'UNKNOWN'))];
  const list = code === RECOVERED ? recovered : code ? all.filter((t) => (t.errorCode ?? 'UNKNOWN') === code) : all;
  /** The error it failed with: a recovered payment's is its first try's. */
  const err = (t: Transaction) => t.errorCode ?? attemptsOf(t)[0].errorCode;
  return (
    <div className="stack">
      <div className="toolbar">
        <div className="chips" role="group" aria-label="Filter by error code">
          <button className={`chip ${!code ? 'on' : ''}`} aria-pressed={!code} onClick={() => setCode(null)}>All {all.length}</button>
          {codes.slice(0, variant === 'compact' ? 2 : 6).map((c) => (
            <button key={c} className={`chip ${code === c ? 'on' : ''}`} aria-pressed={code === c} onClick={() => setCode(c)}>{c} {all.filter((t) => t.errorCode === c).length}</button>
          ))}
          {recovered.length > 0 && <button className={`chip ${code === RECOVERED ? 'on' : ''}`} aria-pressed={code === RECOVERED} onClick={() => setCode(RECOVERED)}>Recovered {recovered.length}</button>}
        </div>
        <button className="btn ghost sm" onClick={() => { downloadCsv(code === RECOVERED ? 'recovered-transactions.csv' : 'failed-transactions.csv', [['id', 'time', 'merchant', 'method', 'gateway', 'bank', 'amount', 'error'], ...list.map((t) => [t.id, new Date(t.ts).toISOString(), t.merchant, t.method, t.gateway, t.bank, t.amount, err(t) ?? ''])]); flash(true); }}>
          <Icon name={saved ? 'check' : 'download'} size={14} /> {saved ? 'Downloaded' : `Export ${plural(list.length, 'row')}`}
        </button>
      </div>
      <DataTable maxRows={variant === 'compact' ? 5 : 8} onRow={(i) => openRecord({ kind: 'tx', id: list[i].id })} rowLabel={(i) => `Open payment ${list[i].id}`}
        columns={variant === 'compact' ? ['Time', 'Amount', 'Error'] : ['Time', 'ID', 'Merchant', 'Method', 'Gateway', 'Bank', 'Amount', 'Error']}
        rows={list.map((t) => variant === 'compact' ? [whenOf(t.ts, db.now), inr(t.amount), <code>{err(t)}</code>]
          : [whenOf(t.ts, db.now), <code>{t.id}</code>, <BrandName name={t.merchant} />, <BrandName name={t.method} />, <BrandName name={t.gateway} />, t.bank, inr(t.amount), <code title={ERROR_CODES[err(t) ?? '']}>{err(t)}{t.retried ? <Icon name="retry" size={12} className="inline-icon" label="retried" /> : null}</code>])} />
    </div>
  );
};

const DIM_KEY: Record<string, keyof Scope> = { gateway: 'gateways', bank: 'banks', method: 'methods', region: 'regions', merchant: 'merchants' };

/** The gateway to act on: the cluster's own, or the one carrying most of its failures. */
function gatewayOf(c: Cluster, segTx: Transaction[]) {
  if (c.dims.gateway) return c.dims.gateway;
  const counts = new Map<string, number>();
  segTx.filter((t) => t.status === 'failed').forEach((t) => counts.set(t.gateway, (counts.get(t.gateway) ?? 0) + 1));
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'Kestrel';
}

/** Locks the incident target from the current analysis; the playbook then acts only on it. */
function confirmFrom(db: Parameters<W>[0]['db'], scope: Scope) {
  const { top, segTx, onset, events } = rootCauseOf(db, scope);
  if (!top) return;
  const suspect = events.find((e) => e.role === 'likely cause')?.event;
  api.confirmIncident({
    dims: top.dims, label: top.label, gateway: gatewayOf(top, segTx), failRate: top.failRate, baselineRate: top.baselineRate,
    sample: { failed: top.failed, settled: top.total, history: top.history },
    onset, suspect: suspect && { title: suspect.title, ts: suspect.ts },
  });
}

export const rootCause: W = ({ db, scope, refine, completeStage, variant }) => {
  const { clusters, onset } = useRootCause(db, scope);
  const inc = db.incident && !db.incident.resolvedAt ? db.incident : undefined;
  if (!clusters.length && !inc) return <Empty>Not enough failures in this window to find an abnormal segment.</Empty>;
  const [top, ...rest] = clusters;
  const focus = (dims: Cluster['dims']) => refine(Object.fromEntries(Object.entries(dims).map(([k, v]) => [DIM_KEY[k], [v]])) as Partial<Scope>);
  const drifted = inc && top && top.label !== inc.label;
  // How bad it has been since it began (the incident's own payments, up to the first fix).
  const at = inc?.onset ?? onset;
  const began = at !== undefined ? { at, ...sinceOnset(db, inc?.dims ?? top.dims, at, inc?.fixedAt) } : undefined;
  return (
    <div className="stack">
      <div className="callout tone-bad">
        <div className="eyebrow">{inc ? <><Icon name="lock" size={12} /> Confirmed incident {inc.id}</> : 'Most likely root cause'}</div>
        <div className="callout-title">{inc ? inc.label : top.label}</div>
        {inc ? <p>{inc.sample ? <>{rateCounts(inc.sample.failed, inc.sample.settled)} {inc.baselineRate === null ? '— ' : 'vs '}{baselineText({ baselineRate: inc.baselineRate, history: inc.sample.history })}</> : vsNormal(inc.failRate, inc.baselineRate)} when you confirmed it at {whenOf(inc.confirmedAt, db.now)}.</p> : <p>{describeCluster(top, scope.timeLabel)}</p>}
        {drifted && <p className="small note-line"><Icon name="info" size={13} /> Now ranked first: <strong>{top.label}</strong> (after retries). The incident stays on <strong>{inc.label}</strong>.</p>}
        {/* The last line carries the actions at its end, so they don't sit alone under the text. */}
        <div className="act-row">
          {began && <p className="muted small act-text">Change-point detected at <strong>{whenOf(began.at, db.now)}</strong> — since then {rateCounts(began.failed, began.settled)} in this segment.</p>}
          <div className="act-group">
            {inc ? <span className="pill tone-neutral"><Icon name="lock" size={11} /> Target locked {timeOf(inc.confirmedAt)}</span>
              : <button className="btn sm" onClick={() => { confirmFrom(db, scope); completeStage('root'); }}>Confirm root cause</button>}
            <button className="btn ghost sm" onClick={() => focus(inc?.dims ?? top.dims)}>Focus all widgets on this segment</button>
          </div>
        </div>
      </div>
      {variant !== 'compact' && rest.length > 0 && (
        <BarList items={rest.map((c) => ({ label: c.label, value: c.shareOfFailures, display: `${pct(c.shareOfFailures, 0)} of failures · ${c.lift === null ? `${pct(c.failRate, 0)} failing, no history` : `${c.lift.toFixed(1)}× its usual rate`}`, tone: 'warn' }))} />
      )}
    </div>
  );
};

const EVENT_ROLE: Partial<Record<OpsEvent['kind'], string>> = { deploy: 'change', config: 'change', alert: 'alert', incident: 'incident', bank_notice: 'bank notice', traffic: 'traffic', action: 'your action' };

export const relatedEvents: W = ({ db, scope }) => {
  const { events, onset } = useRootCause(db, scope);
  // (The step bar's Next moves on to the resolution.) A short step shows more of the correlated events; once all
  // are shown, the spare height spaces them out, so the card beside it is not left with a gap under its list.
  const grow = useGrow();
  const cap = 6 + extraRows(grow, 96);
  if (!events.length) return <WindowEvents db={db} scope={scope} onset={onset} cap={cap} grow={grow} />;
  const shown = events.slice(0, cap);
  const spread = shown.length > 1 ? Math.min(60, Math.max(0, Math.floor((grow - Math.max(0, shown.length - 6) * 96) / (shown.length - 1)))) : 0;
  return (
    <div className="stack">
      <ol className="timeline" {...(shown.length > 1 ? { 'data-grow': '' } : {})} style={spread ? { gap: 12 + spread } : undefined}>
        {shown.map(({ event: e, relevance, why, role }) => (
          <li key={e.id} className={`sev-${e.severity}`}>
            <div className="tl-time">{e.ts >= startOfDay(db.now) ? timeOf(e.ts) : <>{dateOf(e.ts)}<br />{timeOf(e.ts)}</>}</div>
            <div>
              <div className="row gap"><strong>{e.title}</strong><Pill tone={role === 'likely cause' ? 'bad' : role === 'symptom' ? 'warn' : 'neutral'}>{role}</Pill></div>
              <div className="muted small">{e.detail}</div>
              <div className="relevance"><div className="bar"><div className="bar-fill tone-accent" style={{ width: `${relevance * 100}%` }} /></div><span className="small muted">{why}</span></div>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
};

/**
 * Nothing to line up with a failure onset (no spike in the window, or a spike with no changes or alerts near it):
 * the window's own changes, alerts and your actions, newest first, so the step still says what happened. With none
 * in the window, the latest before it.
 */
function WindowEvents({ db, scope, onset, cap, grow }: { db: Parameters<W>[0]['db']; scope: Scope; onset?: number; cap: number; grow: number }) {
  const from = scope.from ?? todayWindow(db.now).from, to = scope.to ?? db.now;
  const newest = [...db.events].sort((a, b) => b.ts - a.ts);
  const inside = newest.filter((e) => e.ts >= from && e.ts <= to).slice(0, cap);
  // Room to spare under a short list: the latest events before the window, under their own heading.
  const before = newest.filter((e) => e.ts < from).slice(0, inside.length ? Math.max(0, Math.min(3, cap - inside.length)) : cap);
  const when = inPeriod(scope.timeLabel) || 'in this window';
  const resolved = db.incident?.resolvedAt && db.incident.resolvedAt >= from ? db.incident : undefined;
  const why = onset !== undefined ? <>No changes or alerts near the failure onset at {whenOf(onset, db.now)}.</>
    : resolved ? <>No failure spike now: incident {resolved.id} was resolved at {whenOf(resolved.resolvedAt!, db.now)}.</>
      : <>No failure spike {when}, so there is no onset to line events up with.</>;
  const sod = startOfDay(db.now);
  const n = inside.length + before.length;
  // Spare height spaces the events out, as in the lined-up list, so the card beside it leaves no gap under them.
  // (The "Earlier" heading takes one gap's worth of the spare height.)
  const spread = n > 1 ? Math.min(60, Math.max(0, Math.floor((grow - Math.max(0, n - 6) * 96 - (before.length && inside.length ? 40 : 0)) / (n - 1)))) : 0;
  const list = (items: OpsEvent[]) => (
    <ol className="timeline" style={spread ? { gap: 12 + spread } : undefined}>
      {items.map((e) => (
        <li key={e.id} className={`sev-${e.severity}`}>
          <div className="tl-time">{e.ts >= sod ? timeOf(e.ts) : <>{dateOf(e.ts)}<br />{timeOf(e.ts)}</>}</div>
          <div>
            <div className="row gap"><strong>{e.title}</strong><Pill tone="neutral">{EVENT_ROLE[e.kind] ?? e.kind}</Pill></div>
            <div className="muted small">{e.detail}</div>
          </div>
        </li>
      ))}
    </ol>
  );
  return (
    <div className="stack">
      <p className="small muted clear-tools">{why} {inside.length ? <>What happened {when}, newest first:</> : before.length ? <>Nothing happened {when}; the latest before it:</> : <>No changes or alerts on record.</>}</p>
      {inside.length > 0 && list(inside)}
      {inside.length > 0 && before.length > 0 && <h4 className="small muted">Earlier</h4>}
      {before.length > 0 && list(before)}
    </div>
  );
}

const routeText = (r: Record<string, number>) => Object.entries(r).map(([g, v]) => `${g} ${Math.round(v * 100)}%`).join(' · ');
const pathNoun = (inc: Incident) => (inc.dims.method ? `${inc.dims.method.toLowerCase()} payments` : `${inc.gateway} payments`);

/**
 * Five recorded steps, every one acting on the incident confirmed in Root Cause — never on whatever ranks first now.
 * Step two follows the evidence: a rollback only when a change linked to the failing segment preceded it.
 */
export const resolution: W = ({ db, scope }) => {
  const st = incidentStatus(db);
  const { top, segTx, events } = useRootCause(db, scope);
  if (!st) {
    // Not confirmed: show the plan it will run (locked), so the step says what happens next instead of sitting empty.
    const gw = top ? gatewayOf(top, segTx) : 'Kestrel';
    const linked = events.find((e) => e.role === 'likely cause')?.event;
    const plan = [`Reroute ${gw} card traffic to a healthy gateway`, linked ? `Roll back the linked change: ${linked.title}` : `Escalate to ${gw}: no change linked to it to roll back`, 'Retry the recoverable failures', 'Notify the affected merchants', 'Restore normal routing'];
    return (
      <div className="stack">
        <div className="callout">
          <div className="eyebrow muted">Not confirmed yet</div>
          <div className="act-row">
            <p className="act-text">{top ? <>Most likely cause: <strong>{top.label}</strong>, {vsNormal(top.failRate, top.baselineRate)}. Confirm it to unlock the playbook.</> : 'No abnormal segment in this window.'}</p>
            {top && <button className="btn sm act" aria-label={`Confirm ${top.label}`} onClick={() => confirmFrom(db, scope)}><Icon name="lock" size={13} /> Confirm</button>}
          </div>
        </div>
        <ol className="playbook locked" aria-label="Playbook (unlocks after confirmation)">
          {plan.map((t, i) => <li key={t}><span className="step-dot" aria-hidden>{i + 1}</span><div className="grow"><strong>{t}</strong></div><Icon name="lock" size={13} className="muted" /></li>)}
        </ol>
      </div>
    );
  }
  const { inc, steps, recoverable, merchants } = st;
  const resolved = !!inc.resolvedAt;
  const g = db.gateways.find((x) => x.name === inc.gateway);
  const unnotified = merchants.filter((m) => !db.notifiedMerchants.includes(m));
  const lead = inc.suspect && inc.onset ? `, ${Math.max(1, Math.round((inc.onset - inc.suspect.ts) / 60_000))} min before failures began` : '';
  const rows: { title: string; detail: ReactNode; done: boolean; action: ReactNode }[] = [
    { title: `Reroute ${inc.gateway} card traffic → ${inc.failover}`, detail: 'Stops new payments hitting the failing path', done: steps.reroute,
      action: <button className="btn sm" disabled={steps.reroute || resolved || (g?.routingShare ?? 0) === 0} onClick={() => api.reroute(inc.gateway, inc.failover)}>Reroute</button> },
    inc.suspect
      ? { title: `Ask ${inc.gateway} to roll back the change`, detail: `${inc.suspect.title}${lead}`, done: steps.rollback,
        action: <button className="btn sm" disabled={steps.rollback || resolved} onClick={() => api.rollback(inc.gateway)}>Request rollback</button> }
      : { title: `Escalate to ${inc.gateway} with the evidence`, detail: noRollback(db, inc), done: steps.escalate,
        action: <button className="btn sm" disabled={steps.escalate || resolved} onClick={() => api.escalate(inc.gateway, escalation(inc, db.now))}>Escalate</button> },
    { title: steps.retry ? `Retried recoverable failures` : `Retry ${recoverable.length} recoverable failure${recoverable.length === 1 ? '' : 's'}`,
      detail: inc.retried ? `${inc.recovered} of ${inc.retried} recovered` : 'Timeouts, TLS and network errors only',
      done: steps.retry, action: <button className="btn sm" disabled={!recoverable.length || resolved} onClick={() => api.retryFailed(recoverable.map((t) => t.id), { incident: true })}>Retry {recoverable.length || ''}</button> },
    { title: unnotified.length && steps.notify === false && inc.actions.some((a) => a.kind === 'notify') ? `Notify ${unnotified.length} more affected merchant${unnotified.length === 1 ? '' : 's'}` : `Notify ${merchants.length} affected merchants`,
      detail: merchants.slice(0, 4).join(', ') + (merchants.length > 4 ? ` +${merchants.length - 4} more` : ''), done: steps.notify,
      action: <button className="btn sm" disabled={!unnotified.length || resolved} onClick={() => api.notifyMerchants(unnotified, { incident: true })}>Notify</button> },
    { title: 'Restore normal routing', detail: `Back to ${routeText(inc.routeBefore)} once ${inc.gateway} is healthy`, done: steps.restore,
      action: <button className="btn sm" disabled={g?.status !== 'healthy' || steps.restore || resolved} onClick={() => api.restoreRouting()}>Restore</button> },
  ];
  const doneCount = rows.filter((s) => s.done).length;
  const ev = st.evidence;
  return (
    <div className="stack">
      <div className="playbook-head">
        <span className="pill tone-neutral"><Icon name="lock" size={11} /> {inc.id} · {inc.label}</span>
        <span className="muted small num">{doneCount} of {rows.length} steps recorded</span>
      </div>
      <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={rows.length} aria-valuenow={doneCount} aria-label="Resolution progress">
        <div className="progress-fill" style={{ width: `${(doneCount / rows.length) * 100}%` }} />
      </div>
      <ol className="playbook">
        {rows.map((s, i) => (
          <li key={i} className={s.done ? 'done' : ''}>
            <span className="step-dot" aria-hidden>{s.done ? <Icon name="check" size={12} /> : i + 1}</span>
            <div className="grow"><strong>{s.title}</strong><div className="muted small">{s.detail}</div></div>
            {s.action}
          </li>
        ))}
      </ol>
      {resolved ? (
        <div className="callout tone-good"><Icon name="check" /> <strong>Resolved at {whenOf(inc.resolvedAt!, db.now)}</strong> <span className="muted">— {ev.n} new {pathNoun(inc)} after the fix, {ev.failed} failed.</span></div>
      ) : doneCount === rows.length ? (
        <div className="callout"><strong>Checking recovery…</strong> <span className="muted">{Math.min(ev.n, OBSERVE_MIN)} of {OBSERVE_MIN} new {pathNoun(inc)} seen since the fix{ev.n ? `, ${ev.failed} failed` : ''} (needs live payments).</span></div>
      ) : null}
      {resolved && st.since && st.since.failed.length > 0 && (
        <div className="since-note small">
          <span><strong className="num">{st.since.failed.length}</strong> new failure{st.since.failed.length === 1 ? '' : 's'} in this segment since it was resolved — normal background noise, outside this incident.</span>
          {st.since.recoverable.length > 0 && <button className="btn ghost sm" onClick={() => api.retryFailed(st.since!.recoverable.map((t) => t.id))}>Retry {st.since.recoverable.length}</button>}
        </div>
      )}
    </div>
  );
};

const ACTION_TITLE: Record<Incident['actions'][number]['kind'], string> = {
  reroute: 'Rerouted card traffic', rollback: 'Rollback requested', escalate: 'Escalated to the gateway', retry: 'Retried failed payments', notify: 'Merchants notified', restore: 'Routing restored',
};

/** Why there is no rollback: no change linked to the segment — naming a nearby change that isn't linked, if any. */
function noRollback(db: Parameters<W>[0]['db'], inc: Incident) {
  const ref = inc.onset ?? inc.confirmedAt;
  const near = db.events.find((e) => (e.kind === 'deploy' || e.kind === 'config') && e.ts > ref - 120 * 60_000 && e.ts <= ref + 15 * 60_000);
  return `No change linked to ${inc.label} before the failures began, so nothing to roll back${near ? ` (${near.title}, ${Math.max(1, Math.round(Math.abs(ref - near.ts) / 60_000))} min ${near.ts <= ref ? 'before' : 'after'}, touches none of it)` : ''}.`;
}
/** What the gateway is told: the segment, the rate, the main error and when it began. */
const escalation = (inc: Incident, now: number) =>
  `${inc.label} · ${vsNormal(inc.failRate, inc.baselineRate)}${inc.onset ? ` since ${whenOf(inc.onset, now)}` : ''}.`;

function Outcomes({ st, now }: { st: IncidentStatus; now: number }) {
  const { inc } = st;
  return (
    <KpiRow>
      <Kpi label="Payments recovered" value={String(inc.recovered)} sub={inc.retried ? `of ${inc.retried} retried` : 'none retried yet'} tone={inc.recovered ? 'good' : 'neutral'} />
      <Kpi label={inc.resolvedAt ? 'Still failed at resolution' : 'Still failed'} value={String(st.remaining)} sub="in the confirmed segment" tone={st.remaining ? 'bad' : 'good'} />
      <Kpi label="Time to mitigate" value={inc.fixedAt ? duration(inc.fixedAt - inc.confirmedAt) : '—'} sub="confirm → first fix" />
      <Kpi label={inc.resolvedAt ? 'Time to resolve' : 'Open for'} value={duration((inc.resolvedAt ?? now) - inc.confirmedAt)} sub={inc.resolvedAt ? 'confirm → verified' : 'since you confirmed'} />
    </KpiRow>
  );
}

/** Onset → suspected cause → confirmation → your actions → recovery check, with before / after numbers. */
export const incidentTimeline: W = ({ db, scope }) => {
  const st = incidentStatus(db);
  const { top, onset, events } = useRootCause(db, scope);
  const inc = st?.inc;
  const suspect = inc?.suspect ?? (() => { const e = events.find((x) => x.role === 'likely cause')?.event; return e && { title: e.title, ts: e.ts }; })();
  const entries: { ts: number; icon: string; title: string; detail: string; tone?: 'bad' | 'good' }[] = [];
  // Alerts and changes around the onset (the evidence), before your own actions.
  events.filter((e) => e.role !== 'likely cause' && e.event.title !== suspect?.title).slice(0, inc ? 2 : 3)
    .forEach(({ event: e, role }) => entries.push({ ts: e.ts, icon: role === 'symptom' ? 'alert' : 'info', title: e.title, detail: `${e.source} · ${role}` }));
  const start = inc?.onset ?? onset;
  const dims = inc?.dims ?? top?.dims;
  const after = start && dims ? sinceOnset(db, dims, start, inc?.fixedAt) : undefined;
  if (start) entries.push({ ts: start, icon: 'flag', title: 'Failures began', tone: 'bad',
    detail: `${inc?.label ?? top?.label ?? ''}${after?.settled ? ` · ${rateCounts(after.failed, after.settled)} from then${inc?.fixedAt ? ' to the first fix' : ''}` : ''}` });
  if (suspect) entries.push({ ts: suspect.ts, icon: 'alert', title: 'Suspected cause', detail: suspect.title });
  if (inc) entries.push({ ts: inc.confirmedAt, icon: 'lock', title: `You confirmed ${inc.id}`, detail: `Target locked: ${inc.label} · failover ${inc.failover}` });
  inc?.actions.forEach((a) => entries.push({ ts: a.ts, icon: 'check', title: ACTION_TITLE[a.kind], detail: a.detail }));
  if (inc?.resolvedAt) entries.push({ ts: inc.resolvedAt, icon: 'check', title: 'Recovery verified', detail: `${st!.evidence.n} payments on the affected path since the fix, ${st!.evidence.failed} failed`, tone: 'good' });
  entries.sort((a, b) => a.ts - b.ts);
  const ev = st?.evidence;
  const path = inc?.dims.method ? `${inc.dims.method} payments` : inc ? `${inc.gateway} payments` : '';
  return (
    <div className="stack">
      <ol className="inc-timeline">
        {entries.map((e, i) => (
          <li key={i} className={e.tone ? `tone-${e.tone}` : ''}>
            <span className="inc-dot" aria-hidden><Icon name={e.icon} size={12} /></span>
            <span className="tl-time num">{e.ts >= startOfDay(db.now) ? timeOf(e.ts) : <>{dateOf(e.ts)}<br />{timeOf(e.ts)}</>}</span>
            <div><strong>{e.title}</strong><div className="muted small">{e.detail}</div></div>
          </li>
        ))}
        {!entries.length && <Empty>No incident in this window.</Empty>}
      </ol>
      {inc && ev && (
        <div className="evidence" aria-label="Recovery evidence">
          <div className="eyebrow muted">Recovery check · {path}{inc.resolvedAt ? ' · at resolution' : ''}</div>
          <div className="evidence-row"><span>During the incident</span><div className="bar grow"><div className="bar-fill tone-bad" style={{ width: `${Math.min(100, ev.before * 100 * 2)}%` }} /></div><span className="ev-val num">{ev.beforeOf && <span className="muted small">{ev.beforeOf.failed} of {ev.beforeOf.settled} · </span>}<strong>{pct(ev.before)}</strong></span></div>
          <div className="evidence-row"><span>Since the fix</span><div className="bar grow"><div className="bar-fill tone-accent" style={{ width: `${Math.min(100, (ev.rate ?? 0) * 100 * 2)}%` }} /></div><span className="ev-val num">{ev.n > 0 && <span className="muted small">{ev.failed} of {ev.n} · </span>}<strong>{ev.rate === null ? '—' : pct(ev.rate)}</strong></span></div>
          <div className="small muted">
            {!inc.fixedAt ? `Starts with the first reroute or ${inc.suspect ? 'rollback' : 'escalation'}.`
              : ev.pass ? <><Icon name="check" size={12} /> Verified on {ev.n} payments (target ≤ {pct(ev.target, 0)}).</>
                : `${Math.min(ev.n, OBSERVE_MIN)} of ${OBSERVE_MIN} payments seen${ev.n >= OBSERVE_MIN ? ` — still above ${pct(ev.target, 0)}` : ''}.`}
          </div>
        </div>
      )}
      {st && <Outcomes st={st} now={db.now} />}
    </div>
  );
};
