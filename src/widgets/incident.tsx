import { useState, type ReactNode } from 'react';
import type { Scope } from '../data/query';
import { inr, pct, timeOf } from '../data/query';
import { api, store } from '../data/store';
import { ERROR_CODES } from '../data/generate';
import { duration, incidentStatus, OBSERVE_MIN, type IncidentStatus } from '../data/incident';
import type { Incident, Transaction } from '../data/types';
import { describeCluster, type Cluster } from '../engine/analysis';
import { BrandName, Icon } from '../components/Icons';
import { BarList, DataTable, Empty, Kpi, KpiRow, Pill } from './primitives';
import { downloadCsv, rootCauseOf, useRootCause, useScoped, type W } from './shared';

export const impactSummary: W = ({ db, scope }) => {
  const tx = useScoped(db, scope);
  const failed = tx.filter((t) => t.status === 'failed');
  const recovered = tx.filter((t) => t.retried && t.status === 'success').length;
  return (
    <KpiRow>
      <Kpi label="Failed payments" value={failed.length.toLocaleString('en-IN')} tone="bad" />
      <Kpi label="Revenue at risk" value={inr(failed.reduce((s, t) => s + t.amount, 0))} tone="bad" />
      <Kpi label="Customers affected" value={String(new Set(failed.map((t) => t.customerId)).size)} />
      <Kpi label="Recovered by retry" value={String(recovered)} tone={recovered ? 'good' : 'neutral'} />
    </KpiRow>
  );
};

export const failedTx: W = ({ db, scope, variant, openRecord }) => {
  const [code, setCode] = useState<string | null>(null);
  const all = useScoped(db, scope).filter((t) => t.status === 'failed');
  const codes = [...new Set(all.map((t) => t.errorCode ?? 'UNKNOWN'))];
  const list = code ? all.filter((t) => (t.errorCode ?? 'UNKNOWN') === code) : all;
  return (
    <div className="stack">
      <div className="toolbar">
        <div className="chips" role="group" aria-label="Filter by error code">
          <button className={`chip ${!code ? 'on' : ''}`} aria-pressed={!code} onClick={() => setCode(null)}>All {all.length}</button>
          {codes.slice(0, variant === 'compact' ? 2 : 6).map((c) => (
            <button key={c} className={`chip ${code === c ? 'on' : ''}`} aria-pressed={code === c} onClick={() => setCode(c)}>{c} {all.filter((t) => t.errorCode === c).length}</button>
          ))}
        </div>
        <button className="btn ghost sm" onClick={() => downloadCsv('failed-transactions.csv', [['id', 'time', 'merchant', 'method', 'gateway', 'bank', 'amount', 'error'], ...list.map((t) => [t.id, new Date(t.ts).toISOString(), t.merchant, t.method, t.gateway, t.bank, t.amount, t.errorCode ?? ''])])}>
          <Icon name="download" size={14} /> Export {list.length} rows
        </button>
      </div>
      <DataTable maxRows={variant === 'compact' ? 5 : 8} onRow={(i) => openRecord({ kind: 'tx', id: list[i].id })} rowLabel={(i) => `Open payment ${list[i].id}`}
        columns={variant === 'compact' ? ['Time', 'Amount', 'Error'] : ['Time', 'ID', 'Merchant', 'Method', 'Gateway', 'Bank', 'Amount', 'Error']}
        rows={list.map((t) => variant === 'compact' ? [timeOf(t.ts), inr(t.amount), <code>{t.errorCode}</code>]
          : [timeOf(t.ts), <code>{t.id}</code>, <BrandName name={t.merchant} />, <BrandName name={t.method} />, <BrandName name={t.gateway} />, t.bank, inr(t.amount), <code title={ERROR_CODES[t.errorCode ?? '']}>{t.errorCode}{t.retried ? <Icon name="retry" size={12} className="inline-icon" label="retried" /> : null}</code>])} />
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
  return (
    <div className="stack">
      <div className="callout tone-bad">
        <div className="eyebrow">{inc ? <><Icon name="lock" size={12} /> Confirmed incident {inc.id}</> : 'Most likely root cause'}</div>
        <div className="callout-title">{inc ? inc.label : top.label}</div>
        {inc ? <p>{pct(inc.failRate, 0)} of payments in this segment were failing against a {pct(inc.baselineRate)} baseline when you confirmed it at {timeOf(inc.confirmedAt)}.</p> : <p>{describeCluster(top)}</p>}
        {(inc?.onset ?? onset) && <p className="muted small">Change-point detected at <strong>{timeOf((inc?.onset ?? onset)!)}</strong> — failures in this segment jumped from baseline.</p>}
        {drifted && <p className="small note-line"><Icon name="info" size={13} /> The top-ranked segment is now <strong>{top.label}</strong> (data changed after retries). The incident target stays <strong>{inc.label}</strong>.</p>}
        <div className="row gap wrap">
          {inc ? <span className="pill tone-neutral"><Icon name="lock" size={11} /> Target locked {timeOf(inc.confirmedAt)}</span>
            : <button className="btn sm" onClick={() => { confirmFrom(db, scope); completeStage('root'); }}>Confirm root cause</button>}
          <button className="btn ghost sm" onClick={() => focus(inc?.dims ?? top.dims)}>Focus all widgets on this segment</button>
        </div>
      </div>
      {variant !== 'compact' && rest.length > 0 && (
        <BarList items={rest.map((c) => ({ label: c.label, value: c.lift, display: `${c.lift.toFixed(1)}× baseline · ${pct(c.shareOfFailures, 0)} of failures`, tone: 'warn' }))} />
      )}
    </div>
  );
};

export const relatedEvents: W = ({ db, scope, completeStage }) => {
  const { events, onset } = useRootCause(db, scope);
  return (
    <div className="stack">
      <ol className="timeline">
        {events.slice(0, 6).map(({ event: e, relevance, why, role }) => (
          <li key={e.id} className={`sev-${e.severity}`}>
            <div className="tl-time">{timeOf(e.ts)}</div>
            <div>
              <div className="row gap"><strong>{e.title}</strong><Pill tone={role === 'likely cause' ? 'bad' : role === 'symptom' ? 'warn' : 'neutral'}>{role}</Pill></div>
              <div className="muted small">{e.detail}</div>
              <div className="relevance"><div className="bar"><div className="bar-fill tone-accent" style={{ width: `${relevance * 100}%` }} /></div><span className="small muted">{why}</span></div>
            </div>
          </li>
        ))}
        {!events.length && <Empty>No changes or alerts near the failure onset.</Empty>}
      </ol>
      {onset && <button className="btn sm self-start" onClick={() => completeStage('events')}>These explain it — go to resolution <Icon name="arrowRight" size={14} /></button>}
    </div>
  );
};

const routeText = (r: Record<string, number>) => Object.entries(r).map(([g, v]) => `${g} ${Math.round(v * 100)}%`).join(' · ');

/** Five recorded steps, every one acting on the incident confirmed in Root Cause — never on whatever ranks first now. */
export const resolution: W = ({ db, scope }) => {
  const st = incidentStatus(db);
  const { top } = useRootCause(db, scope);
  if (!st) {
    return (
      <div className="stack">
        <div className="callout">
          <div className="eyebrow muted">Confirm the incident first</div>
          <p>The playbook acts on one confirmed target, so retries or new data can never change which incident it claims to fix.</p>
          {top ? <button className="btn sm self-start" onClick={() => confirmFrom(db, scope)}><Icon name="lock" size={13} /> Confirm {top.label}</button>
            : <p className="muted small">No abnormal segment in this window.</p>}
        </div>
      </div>
    );
  }
  const { inc, steps, recoverable, merchants } = st;
  const resolved = !!inc.resolvedAt;
  const g = db.gateways.find((x) => x.name === inc.gateway);
  const unnotified = merchants.filter((m) => !db.notifiedMerchants.includes(m));
  const lead = inc.suspect && inc.onset ? ` — it went out ${Math.max(1, Math.round((inc.onset - inc.suspect.ts) / 60_000))} min before the onset` : '';
  const rows: { title: string; detail: ReactNode; done: boolean; action: ReactNode }[] = [
    { title: `Stop the bleeding: reroute ${inc.gateway} card traffic → ${inc.failover}`, detail: 'New payments avoid the failing path within seconds.', done: steps.reroute,
      action: <button className="btn sm" disabled={steps.reroute || resolved || (g?.routingShare ?? 0) === 0} onClick={() => api.reroute(inc.gateway, inc.failover)}>Reroute</button> },
    { title: `Ask ${inc.gateway} to roll back the last deploy`, detail: inc.suspect ? `${inc.suspect.title}${lead}.` : 'The last change before the onset is the prime suspect.', done: steps.rollback,
      action: <button className="btn sm" disabled={steps.rollback || resolved} onClick={() => api.rollback(inc.gateway)}>Request rollback</button> },
    { title: steps.retry ? `Retried recoverable failures` : `Retry ${recoverable.length} recoverable failure${recoverable.length === 1 ? '' : 's'}`,
      detail: inc.retried ? `${inc.recovered} of ${inc.retried} recovered so far. Only transient errors are retried; declines never are.` : 'Only transient errors (timeouts, TLS, network) in the confirmed segment; declines are never retried.',
      done: steps.retry, action: <button className="btn sm" disabled={!recoverable.length || resolved} onClick={() => api.retryFailed(recoverable.map((t) => t.id), { incident: true })}>Retry {recoverable.length || ''}</button> },
    { title: unnotified.length && steps.notify === false && inc.actions.some((a) => a.kind === 'notify') ? `Notify ${unnotified.length} more affected merchant${unnotified.length === 1 ? '' : 's'}` : `Notify ${merchants.length} affected merchants`,
      detail: merchants.slice(0, 4).join(', ') + (merchants.length > 4 ? ` +${merchants.length - 4} more` : ''), done: steps.notify,
      action: <button className="btn sm" disabled={!unnotified.length || resolved} onClick={() => api.notifyMerchants(unnotified, { incident: true })}>Notify</button> },
    { title: 'Restore normal routing', detail: `Back to ${routeText(inc.routeBefore)} once ${inc.gateway} is healthy.`, done: steps.restore,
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
        <div className="callout tone-good"><Icon name="check" /> <strong>Resolved at {timeOf(inc.resolvedAt!)}.</strong> Every step is recorded against {inc.label}, and {ev.n} new payments on the affected path failed at {pct(ev.rate ?? 0)}.</div>
      ) : doneCount === rows.length ? (
        <div className="callout"><strong>Verifying recovery…</strong> <span className="muted">{Math.min(ev.n, OBSERVE_MIN)} of {OBSERVE_MIN} new payments observed on the affected path since the fix{ev.n ? `, ${ev.failed} failed` : ''}. Needs live data on.</span></div>
      ) : null}
    </div>
  );
};

const ACTION_TITLE: Record<Incident['actions'][number]['kind'], string> = {
  reroute: 'Rerouted card traffic', rollback: 'Rollback requested', retry: 'Retried failed payments', notify: 'Merchants notified', restore: 'Routing restored',
};

function Outcomes({ st, now }: { st: IncidentStatus; now: number }) {
  const { inc } = st;
  return (
    <KpiRow>
      <Kpi label="Payments recovered" value={String(inc.recovered)} sub={inc.retried ? `of ${inc.retried} retried` : 'none retried yet'} tone={inc.recovered ? 'good' : 'neutral'} />
      <Kpi label="Still failed" value={String(st.remaining)} sub="in the confirmed segment" tone={st.remaining ? 'bad' : 'good'} />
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
  const start = inc?.onset ?? onset;
  if (start) entries.push({ ts: start, icon: 'flag', title: 'Failures began', detail: inc ? `${inc.label} · ${pct(inc.failRate, 0)} failing vs ${pct(inc.baselineRate)} normally` : top ? `${top.label} · ${pct(top.failRate, 0)} failing` : '', tone: 'bad' });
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
            <span className="tl-time num">{timeOf(e.ts)}</span>
            <div><strong>{e.title}</strong><div className="muted small">{e.detail}</div></div>
          </li>
        ))}
        {!entries.length && <Empty>No incident in this window.</Empty>}
      </ol>
      {inc && ev && (
        <div className="evidence" aria-label="Recovery evidence">
          <div className="eyebrow muted">Recovery check · {path}</div>
          <div className="evidence-row"><span>During the incident</span><div className="bar grow"><div className="bar-fill tone-bad" style={{ width: `${Math.min(100, ev.before * 100 * 2)}%` }} /></div><strong className="num">{pct(ev.before)}</strong></div>
          <div className="evidence-row"><span>Since the fix</span><div className="bar grow"><div className="bar-fill tone-accent" style={{ width: `${Math.min(100, (ev.rate ?? 0) * 100 * 2)}%` }} /></div><strong className="num">{ev.rate === null ? '—' : pct(ev.rate)}</strong></div>
          <div className="small muted">
            {!inc.fixedAt ? 'Starts with the first reroute or rollback.'
              : ev.pass ? <><Icon name="check" size={12} /> {ev.n} payments observed, failing at or below the {pct(ev.target, 0)} target.</>
                : `${Math.min(ev.n, OBSERVE_MIN)} of ${OBSERVE_MIN} payments observed${ev.n >= OBSERVE_MIN ? ` — still above the ${pct(ev.target, 0)} target` : ''}.`}
          </div>
        </div>
      )}
      {st && <Outcomes st={st} now={db.now} />}
      <div className="row gap wrap scenario-row">
        <button className="btn ghost sm" onClick={() => store.reset()}><Icon name="retry" size={13} /> Reset scenario</button>
        <span className="muted small">Restarts the Kestrel incident from the beginning, so you can run it again.</span>
      </div>
    </div>
  );
};
