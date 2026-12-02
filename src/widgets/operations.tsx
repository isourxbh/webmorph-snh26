import { useState } from 'react';
import { ago, dateOf, inr, pct, timeOf } from '../data/query';
import { api } from '../data/store';
import { GATEWAYS } from '../data/generate';
import {
  decisionOf, isOpenDispute, refundBatch, scopedDisputes, scopedRefunds, settlementMismatches, suspiciousCustomers,
} from '../data/scoped';
import { BrandName, Icon } from '../components/Icons';
import { BarList, Empty, Kpi, KpiRow, Pill } from './primitives';
import {
  ActionPreview, DAY, FilteredEmpty, IdList, NARROWING, ReceiptCard, StatusPill, TIME_KEYS, actionScope, activeFilters, downloadCsv, latestReceipt, statusTone, type W,
} from './shared';

// ---------- Settlements ----------

export const settlementMismatchesW: W = ({ db, scope, widen, openRecord }) => {
  const at = actionScope(scope, { time: true, empty: 'All dates' });
  const m = settlementMismatches(db, scope);
  const last = latestReceipt(db, 'reconcile', at.scopeKey);
  const outside = m.outside.length > 0 && (
    <FilteredEmpty what="other mismatches" scope={scope} widen={widen} keys={TIME_KEYS}
      outside={<>{m.outside.length} more outside {scope.timeLabel ?? 'this scope'}: {m.outside.map((s) => `${s.id} (${dateOf(s.date)})`).join(', ')}. Not part of this reconciliation.</>} />
  );
  if (!m.mismatches.length) {
    return (
      <div className="stack">
        {last ? <ReceiptCard r={last} /> : <div className="callout tone-good"><Icon name="check" /> All {m.batches.length} batches in {scope.timeLabel ?? 'scope'} reconcile.</div>}
        {outside}
      </div>
    );
  }
  return (
    <div className="stack">
      <ul className="cards">
        {m.mismatches.map((s) => {
          const evidence = db.events.find((e) => e.source === 'Settlements' || (e.source === s.gateway && /settle/i.test(e.title)));
          return (
            <li key={s.id} className="card-item">
              <div className="row between"><button type="button" className="linkish strong" onClick={() => openRecord({ kind: 'settlement', id: s.id })}>{s.id} · {s.gateway} · {dateOf(s.date)}</button><span className="tone-bad num">short {inr(s.expected - s.settled)}</span></div>
              <div className="muted small">Expected {inr(s.expected)} from {s.txCount} payments, settled {inr(s.settled)}.</div>
              {evidence && s.gateway === 'Nimbus' && <div className="small">Likely cause: <em>{evidence.title}</em></div>}
              <button className="btn sm self-start" onClick={() => api.reconcileSettlements([s.id], at)}>Re-request file & reconcile {s.id}</button>
            </li>
          );
        })}
      </ul>
      {m.mismatches.length > 1 && <ActionPreview verb="Reconcile" noun={['batch', 'batches']} scope={at.scope} ids={m.mismatches.map((s) => s.id)} amount={m.short}
        onRun={() => api.reconcileSettlements(m.mismatches.map((s) => s.id), at)} empty="Nothing to reconcile" />}
      {outside}
      {last && <ReceiptCard r={last} />}
    </div>
  );
};

export const closeout: W = ({ db, scope }) => {
  const at = actionScope(scope, { time: true, empty: 'All dates' });
  const m = settlementMismatches(db, scope);
  const batches = m.batches.filter((s) => s.status !== 'pending').sort((a, b) => a.date - b.date);
  const pending = m.batches.filter((s) => s.status === 'pending');
  const amount = batches.reduce((a, s) => a + s.settled, 0);
  const signed = latestReceipt(db, 'closeout', at.scopeKey);
  const byYou = new Set(db.receipts.filter((r) => r.kind === 'reconcile' && r.scopeKey === at.scopeKey).flatMap((r) => r.ids));
  const days = [...new Set(batches.map((s) => dateOf(s.date)))];
  const items = [
    { label: `All mismatched batches in ${scope.timeLabel ?? 'scope'} reconciled`, ok: m.mismatches.length === 0 },
    ...(pending.length ? [{ label: `${pending.length} of today's batches pending (expected — they settle tomorrow)`, ok: true }] : []),
    { label: `Ledger totals for ${batches.length} batches exported`, ok: !!signed },
  ];
  const exportNow = () => {
    downloadCsv(`settlements-${(scope.timeLabel ?? 'all').toLowerCase().replace(/\s+/g, '-')}.csv`,
      [['batch', 'date', 'gateway', 'expected', 'settled', 'status'], ...batches.map((s) => [s.id, dateOf(s.date), s.gateway, s.expected, s.settled, s.status])]);
    api.closeOut(batches.map((s) => s.id), amount, at);
  };
  return (
    <div className="stack">
      <KpiRow>
        <Kpi label="Window" value={scope.timeLabel ?? 'All dates'} sub={days.length ? (days.length > 1 ? `${days[0]} – ${days[days.length - 1]}` : days[0]) : 'no batches'} />
        <Kpi label="Batches" value={String(batches.length)} sub={`${byYou.size} reconciled by you · ${m.mismatches.length} open`} tone={m.mismatches.length ? 'bad' : 'neutral'} />
        <Kpi label="Settled amount" value={inr(amount)} sub={m.short ? `${inr(m.short)} still short` : 'matches expected'} />
        <Kpi label="Export" value={signed ? 'Signed off' : 'Not yet'} sub={signed ? `${timeOf(signed.ts)} · ${signed.ids.length} batches` : 'CSV of these batches only'} />
      </KpiRow>
      <div className="split">
        <div className="stack">
          <ul className="checklist">{items.map((i) => <li key={i.label} className={i.ok ? 'ok' : ''}><Icon name={i.ok ? 'check' : 'circle'} size={14} /> {i.label}</li>)}</ul>
          {signed ? null : <button className="btn self-start" disabled={m.mismatches.length > 0 || !batches.length} onClick={exportNow}>
            {m.mismatches.length ? `Resolve ${m.mismatches.length} mismatch${m.mismatches.length > 1 ? 'es' : ''} first` : `Export ${batches.length} batches & sign off`}
          </button>}
        </div>
        {signed ? <ReceiptCard r={signed} /> : <div className="stack"><div className="eyebrow muted">Will export</div><IdList ids={batches.map((s) => s.id)} max={12} /></div>}
      </div>
    </div>
  );
};

// ---------- Refunds ----------

export const refundReview: W = ({ db, scope, completeStage, openRecord }) => {
  const list = scopedRefunds(db, scope).filter((r) => r.status === 'pending' && r.flagged);
  if (!list.length) return <div className="stack"><div className="callout tone-good"><Icon name="check" /> No flagged refunds left to verify{scope.merchants?.length ? ` for ${scope.merchants.join(', ')}` : ''}.</div><button className="btn sm self-start" onClick={() => completeStage('verify')}>Continue to bulk processing <Icon name="arrowRight" size={14} /></button></div>;
  return (
    <ul className="cards">
      {list.map((r) => {
        const disputes = db.disputes.filter((d) => d.txId === r.txId).length;
        return (
          <li key={r.id} className="card-item">
            <div className="row between"><button type="button" className="linkish strong" onClick={() => openRecord({ kind: 'refund', id: r.id })}>{r.id} · {r.merchant}</button><strong className="num">{inr(r.amount)}</strong></div>
            <div className="muted small">{r.reason} · requested {ago(r.requestedTs, db.now)} · why flagged: {r.amount > 6000 ? 'high value' : 'unusual pattern'}{disputes ? ' · also disputed!' : ''}</div>
            <div className="row gap"><button className="btn sm" onClick={() => api.processRefunds([r.id])}>Approve {r.id}</button><button className="btn ghost sm" onClick={() => api.rejectRefund(r.id)}>Reject</button></div>
          </li>
        );
      })}
    </ul>
  );
};

export const refundBulk: W = ({ db, scope }) => {
  const at = actionScope(scope, { empty: 'All merchants' });
  const b = refundBatch(db, scope);
  const last = latestReceipt(db, 'refunds', at.scopeKey);
  return (
    <div className="split">
      <ActionPreview verb="Process" noun={['refund', 'refunds']} scope={at.scope} ids={b.ids} amount={b.amount} onRun={() => api.processRefunds(b.ids, at)}
        empty={<>Queue is clear for {at.scope}</>}
        table={{ columns: ['Refund', 'Merchant', 'Amount', 'Reason', 'Requested'], rows: b.ready.map((r) => [<code>{r.id}</code>, <BrandName name={r.merchant} />, inr(r.amount), r.reason, ago(r.requestedTs, db.now)]) }}
        note={b.held.length > 0 && <p className="small muted">{b.held.length} flagged refund{b.held.length > 1 ? 's' : ''} held back for manual verification: {b.held.map((r) => r.id).join(', ')}.</p>} />
      {last ? <ReceiptCard r={last} /> : <div className="receipt placeholder"><div className="receipt-head muted"><Icon name="receipt" size={15} /> Receipt</div><p className="small muted">After processing, the exact refunds, amount and time appear here and in the Ops event log.</p></div>}
    </div>
  );
};

// ---------- Disputes ----------

export const disputeDeadlines: W = ({ db, scope }) => {
  const open = scopedDisputes(db, scope).filter(isOpenDispute).sort((a, b) => a.dueTs - b.dueTs);
  if (!open.length) return <Empty>No open disputes in this scope.</Empty>;
  return <BarList items={open.map((d) => {
    const days = Math.max(0, (d.dueTs - db.now) / DAY);
    return { label: `${d.id} · ${d.merchant}`, value: Math.max(0.3, 14 - days), display: `${days.toFixed(1)} days left`, tone: days < 3 ? 'bad' : days < 7 ? 'warn' : 'accent' };
  })} max={14} />;
};

const DOCS = ['Invoice', 'Delivery proof', 'Customer messages', 'Refund policy'];
export const disputeWorkbench: W = ({ db, scope }) => {
  const at = actionScope(scope, { empty: 'All merchants' });
  const open = scopedDisputes(db, scope).filter(isOpenDispute).sort((a, b) => a.dueTs - b.dueTs);
  const [sel, setSel] = useState<string>();
  const d = open.find((x) => x.id === sel) ?? open[0];
  const last = latestReceipt(db, 'dispute', at.scopeKey);
  if (!d) return <div className="stack"><div className="callout tone-good"><Icon name="check" /> No disputes need a response in {at.scope}.</div>{last && <ReceiptCard r={last} />}</div>;
  return (
    <div className="split">
      <div className="stack">
        <label className="field">Dispute
          <select value={d.id} onChange={(e) => setSel(e.target.value)}>
            {open.map((x) => <option key={x.id} value={x.id}>{x.id} — {x.merchant} — {inr(x.amount)} — due {dateOf(x.dueTs)}</option>)}
          </select>
        </label>
        <div className="muted small">Reason: {d.reason} · {inr(d.amount)} · due {dateOf(d.dueTs)}</div>
        <div className="chips">{DOCS.map((doc) => (
          <button key={doc} className={`chip ${d.evidence.includes(doc) ? 'on' : ''}`} aria-pressed={d.evidence.includes(doc)} onClick={() => api.attachEvidence(d.id, doc)}><Icon name={d.evidence.includes(doc) ? 'check' : 'plus'} size={12} /> {doc}</button>
        ))}</div>
        <button className="btn self-start" disabled={d.evidence.length < 2} onClick={() => api.submitDispute(d.id, at)}>
          {d.evidence.length < 2 ? 'Attach at least 2 documents' : `Submit response for ${d.id}`}
        </button>
      </div>
      {last ? <ReceiptCard r={last} /> : <div className="receipt placeholder"><div className="receipt-head muted"><Icon name="receipt" size={15} /> {open.length} open in {at.scope}</div><IdList ids={open.map((x) => x.id)} /></div>}
    </div>
  );
};

// ---------- Fraud ----------

export const riskClusters: W = ({ db, scope, widen }) => {
  const list = suspiciousCustomers(db, scope);
  if (!list.length) {
    const outside = activeFilters(scope).length ? suspiciousCustomers(db, Object.fromEntries(Object.entries(scope).filter(([k]) => !NARROWING.includes(k as keyof typeof scope)))) : [];
    if (outside.length) return <FilteredEmpty what="suspicious clusters" scope={scope} widen={widen}
      outside={<>{outside.length} outside your filter: {outside.map((c) => `${c.customer} (${c.merchants.join(', ')})`).join('; ')}.</>} />;
    return <Empty>No suspicious clusters right now.</Empty>;
  }
  return (
    <ul className="cards">
      {list.map((c) => {
        const d = decisionOf(db, c.customer);
        return (
          <li key={c.customer} className="card-item">
            <div className="row between"><strong>{c.customer}</strong>{d ? <StatusPill s={d} /> : <Pill tone="bad">card testing pattern</Pill>}</div>
            <div className="small">{c.attempts} low-value attempts (avg {inr(c.avg)}) in {c.span.toFixed(1)}h across {c.banks} banks · {c.failed} failed · at {c.merchants.join(', ')}</div>
          </li>
        );
      })}
    </ul>
  );
};

/** Each decision keeps customer, reason, evidence and the Block / Allow buttons together in one card. */
export const fraudActions: W = ({ db, scope, widen, openRecord }) => {
  const at = actionScope(scope, { empty: 'All payments' });
  const list = suspiciousCustomers(db, scope);
  if (!list.length) {
    return activeFilters(scope).length
      ? <FilteredEmpty what="customers to review" scope={scope} widen={widen} outside="Your filters leave nothing to decide here." />
      : <div className="callout tone-good"><Icon name="check" /> No suspicious customers to review right now.</div>;
  }
  const decided = list.filter((c) => decisionOf(db, c.customer));
  const log = db.receipts.filter((r) => (r.kind === 'block' || r.kind === 'allow') && list.some((c) => r.ids.includes(c.customer)));
  return (
    <div className="split">
      <div className="decisions-list">
        {list.map((c) => {
          const d = decisionOf(db, c.customer);
          return (
            <article key={c.customer} className={`decision ${d ?? 'open'}`} aria-label={`Decision for ${c.customer}`}>
              <header className="row between"><strong className="decision-id">{c.customer}</strong>{d ? <StatusPill s={d} /> : <Pill tone="bad">undecided</Pill>}</header>
              <p className="small"><strong>Why:</strong> card-testing pattern — {c.attempts} low-value attempts (avg {inr(c.avg)}) in {c.span.toFixed(1)}h across {c.banks} banks, {c.failed} failed, at {c.merchants.join(', ')}.</p>
              <ul className="evidence-list" aria-label="Latest attempts">
                {c.list.slice(0, 4).map((t) => (
                  <li key={t.id}><button type="button" className="linkish num" onClick={() => openRecord({ kind: 'tx', id: t.id })}>{timeOf(t.ts)}</button><span className="num">{inr(t.amount)}</span><span className="muted">{t.bank}</span><StatusPill s={t.status} /></li>
                ))}
              </ul>
              <div className="row gap">
                {d ? <span className="muted small">{d === 'blocked' ? 'Added to the risk denylist.' : 'Marked as legitimate.'}</span> : <>
                  <button className="btn sm" onClick={() => api.blockCustomer(c.customer, at)}>Block {c.customer}</button>
                  <button className="btn ghost sm" onClick={() => api.allowCustomer(c.customer, at)}>Allow</button>
                </>}
              </div>
            </article>
          );
        })}
      </div>
      <aside className="decision-log" aria-label="Decision log">
        <div className="eyebrow muted">Decisions · <span className="num">{decided.length} of {list.length}</span></div>
        {log.length ? <ul className="cards">{log.map((r) => <li key={r.id} className="card-item small"><span><strong>{r.detail}</strong> · <span className="num">{timeOf(r.ts)}</span></span><span className="muted">{r.scope} · receipt <code>{r.id}</code></span></li>)}</ul>
          : <p className="small muted">Block or allow each customer. Decisions are kept with the simulation, so they survive moving between steps and reloads.</p>}
        {decided.length === list.length && <div className="callout tone-good"><Icon name="check" /> All suspicious customers reviewed.</div>}
      </aside>
    </div>
  );
};

// ---------- Gateways ----------

export const routingControl: W = ({ db }) => (
  <div className="stack">
    <div className="routing">
      {db.gateways.map((g) => (
        <div key={g.name} className="routing-row">
          <span className="routing-name">{g.name} <StatusPill s={g.status} /></span>
          <div className="bar grow"><div className={`bar-fill tone-${statusTone[g.status]}`} style={{ width: `${g.routingShare * 100}%` }} /></div>
          <span className="mono">{pct(g.routingShare, 0)}</span>
        </div>
      ))}
    </div>
    <div className="row gap wrap">
      {db.gateways.filter((g) => g.routingShare > 0 && g.status !== 'healthy').map((g) => {
        const to = GATEWAYS.find((x) => x !== g.name && db.gateways.find((y) => y.name === x)?.status === 'healthy') ?? 'Aurora';
        return <button key={g.name} className="btn sm" onClick={() => api.reroute(g.name, to)}>Fail over {g.name} → {to}</button>;
      })}
      <button className="btn ghost sm" onClick={() => api.restoreRouting()}>Restore defaults</button>
    </div>
  </div>
);
