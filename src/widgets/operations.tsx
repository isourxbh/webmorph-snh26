import { useState } from 'react';
import { ago, dateOf, inr, pct, rateText, summarize, timeOf } from '../data/query';
import { api } from '../data/store';
import { GATEWAYS } from '../data/generate';
import {
  decisionOf, isOpenDispute, refundBatch, scopedDisputes, scopedRefunds, settlementMismatches, suspiciousCustomers,
} from '../data/scoped';
import { BrandName, Icon } from '../components/Icons';
import { BarList, DataTable, Empty, Kpi, KpiRow, Pill, TableWrap } from './primitives';
import {
  ActionPreview, DAY, FilteredEmpty, IdList, NARROWING, ReceiptCard, StatusPill, TIME_KEYS, actionScope, activeFilters, downloadCsv, latestReceipt, statusTone, useScoped, type W,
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
    const onlyPending = m.batches.length > 0 && m.settled.length === 0;
    return (
      <div className="stack">
        {last ? <ReceiptCard r={last} />
          : onlyPending ? <div className="callout"><Icon name="clock" /> <span><strong>{m.pending.length} batches for {dateOf(m.pending[0].date)} are still pending</strong> <span className="muted">— they settle tomorrow, so there is nothing to reconcile yet.</span></span></div>
            : <div className="callout tone-good"><Icon name="check" /> All {m.settled.length} settled batches in {scope.timeLabel ?? 'scope'} reconcile{m.pending.length ? ` · ${m.pending.length} pending` : ''}.</div>}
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

export const closeout: W = ({ db, scope, openRecord }) => {
  const at = actionScope(scope, { time: true, empty: 'All dates' });
  const m = settlementMismatches(db, scope);
  const batches = [...m.settled].sort((a, b) => b.date - a.date);
  const amount = batches.reduce((a, s) => a + s.settled, 0);
  const signed = latestReceipt(db, 'closeout', at.scopeKey);
  const byYou = new Set(db.receipts.filter((r) => r.kind === 'reconcile' && r.scopeKey === at.scopeKey).flatMap((r) => r.ids));
  const days = [...new Set([...m.batches].sort((a, b) => a.date - b.date).map((s) => dateOf(s.date)))];
  const onlyPending = !batches.length && m.pending.length > 0;
  const items = [
    { label: `Mismatches in ${scope.timeLabel ?? 'scope'} reconciled`, ok: m.mismatches.length === 0 },
    ...(m.pending.length ? [{ label: `${m.pending.length} batches for ${dateOf(m.pending[0].date)} pending — they settle tomorrow`, ok: !onlyPending }] : []),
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
        <Kpi label="Period" value={scope.timeLabel ?? 'All dates'} sub={days.length ? (days.length > 1 ? `${days[0]} – ${days[days.length - 1]}` : days[0]) : 'no batches'} />
        <Kpi label="Settled batches" value={String(batches.length)} sub={`${byYou.size} reconciled by you · ${m.mismatches.length} open${m.pending.length ? ` · ${m.pending.length} pending` : ''}`} tone={m.mismatches.length ? 'bad' : 'neutral'} />
        <Kpi label="Settled amount" value={inr(amount)} sub={onlyPending ? 'nothing settled yet' : m.short ? `${inr(m.short)} still short` : 'matches expected'} />
        <Kpi label="Export" value={signed ? 'Signed off' : onlyPending ? 'Not yet' : 'Ready'} sub={signed ? `${timeOf(signed.ts)} · ${signed.ids.length} batches` : onlyPending ? 'after the batches settle' : 'CSV of these batches only'} />
      </KpiRow>
      <div className="split">
        <div className="stack">
          <ul className="checklist">{items.map((i) => <li key={i.label} className={i.ok ? 'ok' : ''}><Icon name={i.ok ? 'check' : 'circle'} size={14} /> {i.label}</li>)}</ul>
          {signed ? <ReceiptCard r={signed} /> : <button className="btn self-start" disabled={m.mismatches.length > 0 || !batches.length} onClick={exportNow}>
            {onlyPending ? 'Nothing settled to sign off yet' : m.mismatches.length ? `Resolve ${m.mismatches.length} mismatch${m.mismatches.length > 1 ? 'es' : ''} first` : `Export ${batches.length} batches & sign off`}
          </button>}
        </div>
        <div>
          <div className="eyebrow muted">{signed ? 'Exported' : onlyPending ? 'Pending' : 'Will export'}</div>
          <DataTable maxRows={6} columns={['Batch', 'Date', 'Gateway', 'Settled', 'Status']} onRow={(i) => openRecord({ kind: 'settlement', id: (onlyPending ? m.pending : batches)[i].id })}
            rowLabel={(i) => `Open batch ${(onlyPending ? m.pending : batches)[i].id}`}
            rows={(onlyPending ? m.pending : batches).map((s) => [s.id, dateOf(s.date), <BrandName name={s.gateway} />, s.status === 'pending' ? '—' : inr(s.settled), <StatusPill s={s.status} />])} />
        </div>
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
      {last ? <ReceiptCard r={last} /> : <div className="receipt placeholder"><div className="receipt-head muted"><Icon name="receipt" size={15} /> Receipt</div><p className="small muted">Appears here after processing.</p></div>}
    </div>
  );
};

// ---------- Disputes ----------

export const disputeDeadlines: W = ({ db, scope }) => {
  const open = scopedDisputes(db, scope).filter(isOpenDispute).sort((a, b) => a.dueTs - b.dueTs);
  if (!open.length) return <Empty>No open disputes in this scope.</Empty>;
  return <BarList items={open.map((d) => {
    const days = Math.max(0, (d.dueTs - db.now) / DAY);
    // (Live time can overtake a deadline during a long session.)
    return { label: `${d.id} · ${d.merchant}`, value: Math.max(0.3, 14 - days), display: d.dueTs <= db.now ? 'Overdue' : `${days.toFixed(1)} days left`, tone: days < 3 ? 'bad' : days < 7 ? 'warn' : 'accent' };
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
              <p className="decision-why">{c.attempts} low-value card attempts in {c.span.toFixed(1)} h · avg {inr(c.avg)} · {c.banks} banks · {c.failed} failed · {c.merchants.join(', ')}</p>
              <ul className="evidence-list" aria-label="Latest attempts">
                {c.list.slice(0, 4).map((t) => (
                  <li key={t.id}><button type="button" className="linkish num" onClick={() => openRecord({ kind: 'tx', id: t.id })}>{timeOf(t.ts)}</button><span className="num">{inr(t.amount)}</span><span className="muted">{t.bank}</span><StatusPill s={t.status} /></li>
                ))}
              </ul>
              <div className="row gap">
                {d ? <span className="muted small">{d === 'blocked' ? 'On the denylist' : 'Marked legitimate'}</span> : <>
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
        {log.length ? <ul className="cards">{log.map((r) => <li key={r.id} className="card-item small"><span><strong>{r.detail}</strong> · <span className="num">{timeOf(r.ts)}</span></span><span className="muted">{r.scope} · <code>{r.id}</code></span></li>)}</ul>
          : <p className="small muted">No decisions yet.</p>}
        {decided.length === list.length && <div className="callout tone-good"><Icon name="check" /> All suspicious customers reviewed.</div>}
      </aside>
    </div>
  );
};

// ---------- Gateways ----------

/** Card routing per gateway: status, share, how card payments are doing there, and the failover right in the row. */
export const routingControl: W = ({ db, scope }) => {
  const tx = useScoped(db, { ...scope, gateways: undefined, methods: ['Card'] });
  const healthy = (name: string) => db.gateways.find((y) => y.name === name)?.status === 'healthy';
  return (
    <div className="stack">
      <TableWrap>
        <table className="routing-table">
          <thead><tr><th>Gateway</th><th>Status</th><th>Card share</th><th>Card success</th><th>Card payments</th><th>Latency</th><th><span className="sr-only">Action</span></th></tr></thead>
          <tbody>
            {db.gateways.map((g) => {
              const s = summarize(tx.filter((t) => t.gateway === g.name));
              const to = GATEWAYS.find((x) => x !== g.name && healthy(x)) ?? 'Aurora';
              return (
                <tr key={g.name}>
                  <td><BrandName name={g.name} size={20} /></td>
                  <td><StatusPill s={g.status} /></td>
                  <td className="routing-share"><div className="bar"><div className={`bar-fill tone-${statusTone[g.status]}`} style={{ width: `${g.routingShare * 100}%` }} /></div><span className="num">{pct(g.routingShare, 0)}</span></td>
                  <td className="num">{rateText(s.successRate)}</td>
                  <td className="num">{s.count.toLocaleString('en-IN')}</td>
                  <td className="num">{s.count ? `${Math.round(s.avgLatency)} ms` : '—'}</td>
                  <td>{g.routingShare > 0 && g.status !== 'healthy' ? <button className="btn sm" onClick={() => api.reroute(g.name, to)}>Fail over → {to}</button> : null}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableWrap>
      <div className="row gap wrap">
        <button className="btn ghost sm" onClick={() => api.restoreRouting()}>Restore default routing</button>
        <span className="muted small">Card success and payments: {scope.timeLabel ?? 'all time'}.</span>
      </div>
    </div>
  );
};
