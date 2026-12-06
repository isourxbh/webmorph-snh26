import { useEffect, useMemo, useState } from 'react';
import { ago, applyScope, dateOf, inr, pct, plural, rateText, summarize, timeOf, type Scope } from '../data/query';
import { api } from '../data/store';
import { GATEWAYS } from '../data/generate';
import { inPeriod } from '../data/periods';
import {
  decisionOf, isOpenDispute, refundBatch, refundScopeLabel, scopedDisputes, scopedRefunds, settlementMismatches, shortOf, suspiciousCustomers, txById,
} from '../data/scoped';
import { BrandName, Icon } from '../components/Icons';
import { BarList, DataTable, Empty, Gone, Kpi, KpiRow, Pill, Sparkline, TableWrap, TrendRows } from './primitives';
import { extraRows, useGrow, useScale } from './space';
import {
  ActionPreview, DAY, FilteredEmpty, NARROWING, ReceiptCard, StatusPill, TIME_KEYS, actionScope, activeFilters, disputeBench, downloadCsv, latestReceipt,
  seriesOf, smoothRate, statusTone, useDisputePick, useScoped, type W, type WidgetProps,
} from './shared';
import type { Database } from '../data/types';

// ---------- Settlements ----------

export const settlementMismatchesW: W = ({ db, scope, widen, openRecord }) => {
  const at = actionScope(scope, { time: true, empty: 'All dates' });
  const m = settlementMismatches(db, scope);
  const last = latestReceipt(db, 'reconcile', at.scopeKey);
  const outside = m.outside.length > 0 && (
    <FilteredEmpty what="other mismatches" scope={scope} widen={widen} keys={TIME_KEYS}
      outside={<>{m.outside.length} more outside this period: {m.outside.map((s) => `${s.id} (${dateOf(s.date)})`).join(', ')}. Not part of this reconciliation.</>} />
  );
  if (!m.mismatches.length) {
    const onlyPending = m.batches.length > 0 && m.settled.length === 0;
    return (
      <div className="stack">
        {last ? <ReceiptCard r={last} />
          : onlyPending ? <div className="callout"><Icon name="clock" /> <span><strong>{m.pending.length} batches for {dateOf(m.pending[0].date)} are still pending</strong> <span className="muted">— they settle tomorrow, so there is nothing to reconcile yet.</span></span></div>
            : <div className="callout tone-good"><Icon name="check" /> All {m.settled.length} settled batches{scope.timeLabel ? ` ${inPeriod(scope.timeLabel)}` : ''} reconcile{m.pending.length ? ` · ${m.pending.length} pending` : ''}.</div>}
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
            <li key={s.id} className="card-item act-card">
              <div className="act-main">
                <button type="button" className="linkish strong self-start" onClick={() => openRecord({ kind: 'settlement', id: s.id })}>{s.id} · {s.gateway} · {dateOf(s.date)}</button>
                <div className="muted small">Expected {inr(s.expected)} from {s.txCount} payments, settled {inr(s.settled)}.</div>
                {evidence && s.gateway === 'Nimbus' && <div className="small">Likely cause: <em>{evidence.title}</em></div>}
              </div>
              <div className="act-side">
                <span className="tone-bad num">short {inr(shortOf(s))}</span>
                <button className="btn sm" aria-label={`Re-request file and reconcile ${s.id}`} onClick={() => api.reconcileSettlements([s.id], at)}>Re-request file & reconcile</button>
              </div>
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
  const batches = [...m.settled].sort((a, b) => b.date - a.date);
  const amount = batches.reduce((a, s) => a + s.settled, 0);
  const signed = latestReceipt(db, 'closeout', at.scopeKey);
  const byYou = new Set(db.receipts.filter((r) => r.kind === 'reconcile' && r.scopeKey === at.scopeKey).flatMap((r) => r.ids));
  const days = [...new Set([...m.batches].sort((a, b) => a.date - b.date).map((s) => dateOf(s.date)))];
  const onlyPending = !batches.length && m.pending.length > 0;
  const blocked = m.mismatches.length;
  const items = [
    { label: `Mismatches${scope.timeLabel ? ` ${inPeriod(scope.timeLabel)}` : ''} reconciled`, ok: m.mismatches.length === 0 },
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
        <Kpi label="Export" value={signed ? 'Signed off' : onlyPending || blocked ? 'Not yet' : 'Ready'}
          sub={signed ? `${timeOf(signed.ts)} · ${signed.ids.length} batches` : onlyPending ? 'after the batches settle' : blocked ? `reconcile ${plural(blocked, 'mismatch', 'mismatches')} first` : 'CSV of these batches only'} />
      </KpiRow>
      <div className="split closeout-act">
        <ul className="checklist">{items.map((i) => <li key={i.label} className={i.ok ? 'ok' : ''}><Icon name={i.ok ? 'check' : 'circle'} size={14} /> {i.label}</li>)}</ul>
        {/* The button names the action; why it can't run yet is in the Export tile above it and the checklist beside it. */}
        {signed ? <ReceiptCard r={signed} /> : <button className="btn self-start" disabled={blocked > 0 || !batches.length} onClick={exportNow}>
          {batches.length ? `Export ${batches.length} batches & sign off` : 'Export & sign off'}
        </button>}
      </div>
    </div>
  );
};

/**
 * Close-out recap: every batch in the period as one cell per gateway and day. The shape says the state (✓ matched,
 * ! short, ✓ in a ring reconciled by you, clock pending); each cell opens its batch. Totals at the row end.
 * It is also the list of what the sign-off exports, so the close-out card above needs no second batch table.
 */
export const settlementRecap: W = ({ db, scope, openRecord }) => {
  const m = settlementMismatches(db, scope);
  const grow = useGrow(), scale = useScale();
  if (!m.batches.length) return <Empty>No settlement batches {inPeriod(scope.timeLabel) || 'in this period'}.</Empty>;
  const days = [...new Set(m.batches.map((s) => s.date))].sort((a, b) => a - b);
  const gateways = [...new Set(m.batches.map((s) => s.gateway))].sort((a, b) => GATEWAYS.indexOf(a as never) - GATEWAYS.indexOf(b as never));
  const byYou = new Set(db.receipts.filter((r) => r.kind === 'reconcile').flatMap((r) => r.ids));
  const at = new Map(m.batches.map((s) => [`${s.gateway}|${s.date}`, s]));
  const state = (s: (typeof m.batches)[0]) => (s.status === 'pending' ? 'pending' : s.status === 'mismatch' ? 'short' : byYou.has(s.id) ? 'reconciled' : 'matched');
  const ICON = { pending: 'clock', short: 'alert', reconciled: 'check', matched: 'check' } as const;
  const WORD = { pending: 'pending', short: 'short', reconciled: 'reconciled by you', matched: 'matched' } as const;
  const shown = (['matched', 'reconciled', 'short', 'pending'] as const).filter((k) => m.batches.some((s) => state(s) === k));
  // Each gateway's settled amount on every day on record: is this period in line with the usual before you sign off?
  const history = [...new Set(db.settlements.filter((s) => s.status !== 'pending').map((s) => s.date))].sort((a, b) => a - b);
  const line = (g: string) => history.map((d) => db.settlements.find((s) => s.gateway === g && s.date === d)?.settled ?? 0);
  const top = Math.max(1, ...gateways.flatMap(line)) * 1.05;
  // Spare height in a short step makes the rows (and their cells) larger rather than leaving a gap below.
  const rowH = Math.min(Math.round(132 * scale), Math.round(46 * scale) + Math.floor(grow / gateways.length));
  return (
    <div className="stack">
      <TableWrap data-grow="" style={{ '--recap-row': `${rowH}px` } as React.CSSProperties}>
        <table className="recap-grid">
          <thead><tr><th scope="col">Gateway</th>{days.map((d) => <th key={d} scope="col" className="num">{dateOf(d)}</th>)}{history.length > 1 && <th scope="col" className="recap-history">Last {history.length} days</th>}<th scope="col" className="num">Expected</th><th scope="col" className="num">Settled</th><th scope="col" className="num">Short</th></tr></thead>
          <tbody>
            {gateways.map((g) => {
              const mine = m.batches.filter((s) => s.gateway === g);
              const short = mine.reduce((a, s) => a + shortOf(s), 0);
              return (
                <tr key={g}>
                  <th scope="row"><BrandName name={g} size={18} /></th>
                  {days.map((d) => {
                    const s = at.get(`${g}|${d}`);
                    if (!s) return <td key={d} className="muted">—</td>;
                    const k = state(s);
                    const label = `${s.id}, ${dateOf(s.date)}: ${WORD[k]}${k === 'short' ? ` ${inr(shortOf(s))}` : ''}`;
                    return <td key={d}><button type="button" className={`recap-cell s-${k}`} aria-label={label} title={label} onClick={() => openRecord({ kind: 'settlement', id: s.id })}><Icon name={ICON[k]} size={13} /></button></td>;
                  })}
                  {history.length > 1 && <td className="recap-history"><Sparkline always values={line(g)} domain={[0, top]} label={`${g}: settled per day over the last ${history.length} days`} /></td>}
                  <td className="num">{inr(mine.reduce((a, s) => a + (s.status === 'pending' ? 0 : s.expected), 0))}</td>
                  <td className="num">{inr(mine.reduce((a, s) => a + (s.status === 'pending' ? 0 : s.settled), 0))}</td>
                  <td className={`num ${short ? 'tone-bad' : 'muted'}`}>{short ? inr(short) : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableWrap>
      {/* The legend explains the shapes; the counts are in the close-out figures above. */}
      <div className="recap-legend small muted">
        {shown.map((k) => <span key={k}><span className={`recap-cell s-${k}`} aria-hidden><Icon name={ICON[k]} size={11} /></span> {WORD[k]}</span>)}
      </div>
    </div>
  );
};

// ---------- Refunds ----------

/** Each flagged refund with what decides it: why it was flagged, the payment behind it and the customer's refund history. */
export const refundReview: W = ({ db, scope, openRecord }) => {
  const list = scopedRefunds(db, scope).filter((r) => r.status === 'pending' && r.flagged);
  if (!list.length) return <div className="stack"><div className="callout tone-good"><Icon name="check" /> No flagged refunds left to verify for {refundScopeLabel(scope)}.</div></div>;
  const byId = txById(db);
  return (
    <ul className="cards">
      {list.map((r) => {
        const t = byId.get(r.txId);
        const disputes = db.disputes.filter((d) => d.txId === r.txId).length;
        const earlier = t ? db.refunds.filter((x) => x.id !== r.id && byId.get(x.txId)?.customerId === t.customerId) : [];
        return (
          <li key={r.id} className="card-item review-card">
            <div className="review-head">
              <button type="button" className="linkish strong" onClick={() => openRecord({ kind: 'refund', id: r.id })}>{r.id} · {r.merchant}</button>
              <strong className="num review-amount">{inr(r.amount)}</strong>
              <div className="row gap review-actions"><button className="btn sm" aria-label={`Approve ${r.id}`} onClick={() => api.processRefunds([r.id])}>Approve</button><button className="btn ghost sm" aria-label={`Reject ${r.id}`} onClick={() => api.rejectRefund(r.id)}>Reject</button></div>
            </div>
            <dl className="case-facts review-facts">
              <div><dt>Why flagged</dt><dd className="tone-bad">{r.amount > 6000 ? 'High value' : 'Unusual pattern'}{disputes ? ' · also disputed' : ''}</dd></div>
              <div><dt>Reason</dt><dd>{r.reason}</dd></div>
              <div><dt>Requested</dt><dd className="num">{ago(r.requestedTs, db.now)}</dd></div>
              <div><dt>Payment</dt><dd>{t ? <><button type="button" className="linkish num" onClick={() => openRecord({ kind: 'tx', id: t.id })}>{t.id}</button><span className="muted"> · {t.method} · {t.bank}</span></> : r.txId}</dd></div>
              {t && <div><dt>Customer</dt><dd><span className="num">{t.customerId}</span><span className="muted"> · {earlier.length ? `${earlier.length} other refund${earlier.length > 1 ? 's' : ''}` : 'first refund'}</span></dd></div>}
            </dl>
          </li>
        );
      })}
    </ul>
  );
};

/** Windows offered when a typed date could not be read: the requests of the last week or month, by when they came. */
const REFUND_WINDOWS = [7, 30].map((d) => ({ days: d, label: `Last ${d} days` }));

export const refundBulk: W = ({ db, scope, entities, refine, widen }) => {
  // The preview names the period too when the request named one ("Yesterday · Card · Saffron Kitchen").
  const base = actionScope(scope, { time: !scope.timeDefault, empty: 'All merchants' });
  // Every date, chosen on purpose: the scope says so, also on the receipt.
  const every = entities.timeExplicit && scope.from === undefined && scope.to === undefined;
  const at = every ? { ...base, scope: `All dates · ${base.scope}` } : base;
  const b = refundBatch(db, scope);
  const last = latestReceipt(db, 'refunds', at.scopeKey);
  // A date typed but not read ("since Diwali") leaves the batch wider than asked: the refunds can be read, but none
  // is processed until a window is chosen, or every date on purpose.
  const unread = !entities.timeExplicit ? entities.ignored?.find((n) => n.time) : undefined;
  const who = activeFilters(scope).length ? base.scope : 'every merchant';
  return (
    <div className="stack">
      {last && <ReceiptCard r={last} />}
      {unread && b.ids.length > 0 && (
        <div className="callout" id="action-hold" role="note">
          <span><strong>“{unread.term}” isn't a date this console can read.</strong> <span className="muted">Choose which requests to process — this batch is every date until then.</span></span>
          <div className="row gap wrap">
            {REFUND_WINDOWS.map((w) => (
              <button key={w.days} className="btn sm" onClick={() => refine({ from: db.now - w.days * DAY, to: db.now, timeLabel: w.label, live: true, rolling: true })}>{w.label}</button>
            ))}
            <button className="btn ghost sm" onClick={() => widen(['timeLabel'])}>All dates for {who}</button>
          </div>
        </div>
      )}
      <ActionPreview verb="Process" noun={['refund', 'refunds']} scope={unread ? `${base.scope} · dates not chosen` : at.scope} ids={b.ids} amount={b.amount} onRun={() => api.processRefunds(b.ids, at)}
        hold={unread ? `Choose the dates first: “${unread.term}” was not read` : undefined}
        empty={<>No pending refunds match {at.scope}</>}
        table={{ columns: ['Refund', 'Merchant', 'Amount', 'Reason', 'Requested'], rows: b.ready.map((r) => [<code>{r.id}</code>, <BrandName name={r.merchant} />, inr(r.amount), r.reason, ago(r.requestedTs, db.now)]) }}
        note={b.held.length > 0 && <p className="small muted">{b.held.length} flagged refund{b.held.length > 1 ? 's' : ''} held back for manual verification: {b.held.map((r) => r.id).join(', ')}.</p>} />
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
/** The two documents that answer each chargeback reason best (what card networks ask for first). */
/** The two documents that win most often, per dispute reason. */
export const BEST: Record<string, [string, string]> = {
  'Item not received': ['Delivery proof', 'Invoice'],
  'Duplicate charge': ['Invoice', 'Customer messages'],
  'Unrecognised transaction': ['Invoice', 'Delivery proof'],
  'Product not as described': ['Customer messages', 'Refund policy'],
  'Cancelled subscription': ['Refund policy', 'Customer messages'],
};
/**
 * Evidence & Respond in one list: every open case, soonest deadline first; the case you're on opens in place with
 * its facts, evidence and history. Submitting closes it, shows the receipt on top and opens the next case.
 */
export const disputeWorkbench: W = ({ db, scope, openRecord }) => {
  const at = actionScope(scope, { empty: 'All merchants' });
  const open = scopedDisputes(db, scope).filter(isOpenDispute).sort((a, b) => a.dueTs - b.dueTs);
  const [sel, setSel] = useDisputePick();
  const [all, setAll] = useState(false);
  const grow = useGrow();
  useEffect(() => disputeBench.mount(), []);
  const last = latestReceipt(db, 'dispute', at.scopeKey);
  if (!open.length) return <div className="stack"><div className="callout tone-good"><Icon name="check" /> No disputes need a response in {at.scope}.</div>{last && <ReceiptCard r={last} />}</div>;
  const d = open.find((x) => x.id === sel) ?? open[0];
  // Six cases by default (more if the step has room), then Show all; the open case always shows.
  const cap = 6 + extraRows(grow, 56);
  const shown = all ? open : [...open.slice(0, cap), ...(open.indexOf(d) >= cap ? [d] : [])];
  return (
    <div className="stack bench" {...(open.length > cap ? { 'data-grow': '' } : {})}>
      {last && <ReceiptCard r={last} />}
      <ul className="due-list">
        {shown.map((x) => {
          const days = (x.dueTs - db.now) / DAY;
          const tone = days < 3 ? 'bad' : days < 7 ? 'warn' : 'accent';
          const ready = x.evidence.length >= 2;
          const on = x.id === d.id;
          return (
            <li key={x.id} className={on ? 'open' : undefined}>
              <button type="button" className={`due-row ${on ? 'on' : ''}`} aria-expanded={on} aria-controls={on ? `case-${x.id}` : undefined}
                aria-label={`${x.id}, ${x.merchant}, ${inr(x.amount)}, ${days <= 0 ? 'overdue' : `${days.toFixed(1)} days left`}, ${ready ? 'ready to submit' : `${x.evidence.length} of 2 documents`}`}
                onClick={() => setSel(x.id)}>
                <span className="due-id"><strong className="num">{x.id}</strong> <span className="muted">{x.merchant}</span></span>
                <span className="num due-amount">{inr(x.amount)}</span>
                <span className={`num small due-days ${tone === 'bad' ? 'tone-bad' : 'muted'}`}>{days <= 0 ? 'Overdue' : `${days.toFixed(1)} days`}</span>
                <span className="small due-docs">{ready ? <><Icon name="check" size={12} /> Ready</> : <span className="muted num">{x.evidence.length}/2 docs</span>}</span>
                <span className="due-bar" aria-hidden><span className={`bar-fill tone-${tone}`} style={{ width: `${Math.max(4, Math.min(100, (1 - days / 14) * 100))}%` }} /></span>
              </button>
              {on && <CasePanel d={x} db={db} onSubmit={() => api.submitDispute(x.id, at)} openRecord={openRecord} />}
            </li>
          );
        })}
      </ul>
      {open.length > cap && (
        <button type="button" className="table-more" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show less' : `Show all (+${open.length - shown.length} more)`} <Icon name={all ? 'caretUp' : 'caretDown'} size={12} />
        </button>
      )}
    </div>
  );
};

/** The open case: facts in one line, the evidence to attach, and how earlier disputes at this merchant went. */
function CasePanel({ d, db, onSubmit, openRecord }: { d: Database['disputes'][0]; db: Database; onSubmit: () => void; openRecord: WidgetProps['openRecord'] }) {
  const t = txById(db).get(d.txId);
  const days = (d.dueTs - db.now) / DAY;
  const best = BEST[d.reason];
  const docs = best ? [...best, ...DOCS.filter((x) => !best.includes(x))] : DOCS;
  // Only what came before this case: the same merchant's disputes opened strictly earlier, newest first.
  const history = db.disputes.filter((x) => x.merchant === d.merchant && x.id !== d.id && x.openedTs < d.openedTs).sort((a, b) => b.openedTs - a.openedTs);
  const won = history.filter((x) => x.status === 'won').length, lost = history.filter((x) => x.status === 'lost').length;
  return (
    <div className="case-panel" id={`case-${d.id}`}>
      <dl className="case-facts">
        <div><dt>Reason</dt><dd>{d.reason}</dd></div>
        <div><dt>Due</dt><dd className={`num ${days < 3 ? 'tone-bad' : ''}`}>{dateOf(d.dueTs)}{days <= 0 ? ' · overdue' : ''}</dd></div>
        <div><dt>Payment</dt><dd>{t ? <button type="button" className="linkish num" onClick={() => openRecord({ kind: 'tx', id: t.id })}>{t.id}</button> : d.txId}{t ? <span className="muted"> · {t.method} · {t.bank} · {dateOf(t.ts)}</span> : null}</dd></div>
      </dl>
      <div className="case-evidence">
        <div className="eyebrow muted" id={`need-${d.id}`}>Evidence · <span className="num">{d.evidence.length}</span> attached, 2 needed{best && <span className="case-best"> · strongest: {best.join(' + ')}</span>}</div>
        <EvidenceChips d={d} docs={docs} onSubmit={onSubmit} describedBy={`need-${d.id}`} />
      </div>
      <div className="stack-sm">
        <div className="eyebrow muted">Earlier at {d.merchant}{won + lost ? <> · <span className="num">{won} won · {lost} lost</span></> : null}</div>
        {history.length
          ? <ul className="history-list">{history.slice(0, 3).map((x) => (
              <li key={x.id}><button type="button" className="linkish num" onClick={() => openRecord({ kind: 'dispute', id: x.id })}>{x.id}</button><span className="muted">{x.reason}</span><span className="num">{inr(x.amount)}</span><StatusPill s={x.status} /></li>
            ))}</ul>
          : <p className="small muted">No earlier disputes at this merchant.</p>}
      </div>
    </div>
  );
}

/** The documents to attach, with Submit at the end of the same row (it wraps under them, still at the right). */
export function EvidenceChips({ d, docs, onSubmit, describedBy }: { d: Database['disputes'][0]; docs: readonly string[]; onSubmit: () => void; describedBy: string }) {
  const ready = d.evidence.length >= 2;
  return (
    <div className="chips act-row">
      {docs.map((doc) => (
        <button key={doc} type="button" className={`chip ${d.evidence.includes(doc) ? 'on' : ''}`} aria-pressed={d.evidence.includes(doc)} onClick={() => api.attachEvidence(d.id, doc)}><Icon name={d.evidence.includes(doc) ? 'check' : 'plus'} size={12} /> {doc}</button>
      ))}
      <button type="button" className="btn act" disabled={!ready} aria-describedby={describedBy} title={ready ? undefined : 'Attach at least 2 documents first'}
        aria-label={`Submit response for ${d.id}`} onClick={onSubmit}>Submit response</button>
    </div>
  );
}

/** Open cases, soonest deadline first, beside the workbench: picking one opens it there. */
export const disputeQueue: W = ({ db, scope, openRecord }) => {
  const open = scopedDisputes(db, scope).filter(isOpenDispute).sort((a, b) => a.dueTs - b.dueTs);
  const [sel, setSel] = useDisputePick();
  const [all, setAll] = useState(false);
  const grow = useGrow();
  if (!open.length) return <Empty>Nothing waiting for a response.</Empty>;
  const current = open.find((x) => x.id === sel) ?? open[0];
  // As many rows as sit beside the workbench (more if the step has room), then Show all; the picked case always shows.
  const cap = 6 + extraRows(grow, 46);
  const shown = all ? open : [...open.slice(0, cap), ...(open.indexOf(current) >= cap ? [current] : [])];
  return (
    <div {...(open.length > cap ? { 'data-grow': '' } : {})}>
      <ul className="due-list">
        {shown.map((x) => {
          const days = (x.dueTs - db.now) / DAY;
          const tone = days < 3 ? 'bad' : days < 7 ? 'warn' : 'accent';
          const ready = x.evidence.length >= 2;
          return (
            <li key={x.id}>
              <button type="button" className={`due-row ${x.id === current.id ? 'on' : ''}`} aria-pressed={x.id === current.id}
                aria-label={`${x.id}, ${x.merchant}, ${inr(x.amount)}, ${days <= 0 ? 'overdue' : `${days.toFixed(1)} days left`}, ${ready ? 'ready to submit' : `${x.evidence.length} of 2 documents`}`}
                onClick={() => (disputeBench.present() ? setSel(x.id) : openRecord({ kind: 'dispute', id: x.id }))}>
                <span className="due-id"><strong className="num">{x.id}</strong> <span className="muted">{x.merchant}</span></span>
                <span className="num due-amount">{inr(x.amount)}</span>
                <span className={`num small due-days ${tone === 'bad' ? 'tone-bad' : 'muted'}`}>{days <= 0 ? 'Overdue' : `${days.toFixed(1)} days`}</span>
                <span className="small due-docs">{ready ? <><Icon name="check" size={12} /> Ready</> : <span className="muted num">{x.evidence.length}/2 docs</span>}</span>
                <span className="due-bar" aria-hidden><span className={`bar-fill tone-${tone}`} style={{ width: `${Math.max(4, Math.min(100, (1 - days / 14) * 100))}%` }} /></span>
              </button>
            </li>
          );
        })}
      </ul>
      {open.length > cap && (
        <button type="button" className="table-more" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show less' : `Show all (+${open.length - shown.length} more)`} <Icon name={all ? 'caretUp' : 'caretDown'} size={12} />
        </button>
      )}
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
              <header className="act-row"><strong className="decision-id">{c.customer}</strong>
                {d ? <span className="act"><StatusPill s={d} /></span> : <div className="act-group">
                  <button className="btn sm" aria-label={`Block ${c.customer}`} onClick={() => api.blockCustomer(c.customer, at)}>Block</button>
                  <button className="btn ghost sm" aria-label={`Allow ${c.customer}`} onClick={() => api.allowCustomer(c.customer, at)}>Allow</button>
                </div>}
              </header>
              <p className="decision-why">{c.attempts} low-value card attempts in {c.span.toFixed(1)} h · avg {inr(c.avg)} · {c.banks} banks · {c.failed} failed · {c.merchants.join(', ')}</p>
              <ul className="evidence-list" aria-label="Latest attempts">
                {c.list.slice(0, 4).map((t) => (
                  <li key={t.id}><button type="button" className="linkish num" onClick={() => openRecord({ kind: 'tx', id: t.id })}>{timeOf(t.ts)}</button><span className="num">{inr(t.amount)}</span><span className="muted">{t.bank}</span><StatusPill s={t.status} /></li>
                ))}
              </ul>
            </article>
          );
        })}
      </div>
      <aside className="decision-log" aria-label="Decision log">
        <div className="eyebrow muted">Decisions · <span className="num">{decided.length} of {list.length}</span></div>
        {log.length ? <ul className="cards">{log.map((r) => <li key={r.id} className="card-item small"><span><strong>{r.detail}</strong> · <span className="num">{timeOf(r.ts)}</span></span><span className="muted">{r.scope} · <code>{r.id}</code></span></li>)}</ul>
          : <Stakes list={list.filter((c) => !decisionOf(db, c.customer))} />}
        {decided.length === list.length && <div className="callout tone-good"><Icon name="check" /> All suspicious customers reviewed.</div>}
      </aside>
    </div>
  );
};

/** Before the first decision: what already went through, and what each button does. */
function Stakes({ list }: { list: ReturnType<typeof suspiciousCustomers> }) {
  const ok = list.flatMap((c) => c.list.filter((t) => t.status === 'success'));
  return (
    <div className="decision-stakes">
      <div><div className="kpi-value num">{inr(ok.reduce((a, t) => a + t.amount, 0))}</div>
        <p className="small muted">went through on {ok.length} of these attempts</p></div>
      <dl>
        <dt>Block</dt><dd>adds them to the risk denylist</dd>
        <dt>Allow</dt><dd>marks them legitimate</dd>
      </dl>
    </div>
  );
}

/** Every payment in the window by the customers under review — the record behind each Block / Allow. */
export const customerPayments: W = ({ db, scope, openRecord }) => {
  const people = suspiciousCustomers(db, scope).map((c) => c.customer);
  // Risk decisions already says there is no one to review (and what lies outside the filter).
  if (!people.length) return <Gone />;
  const who = new Set(people);
  const list = applyScope(db.transactions, { ...scope, minAmount: undefined, maxAmount: undefined }, { ignoreStatus: true })
    .filter((t) => who.has(t.customerId)).sort((a, b) => b.ts - a.ts);
  // (The decision card beside it already sums these up: attempts, failures, banks, merchant.)
  return (
    <div className="stack">
      <DataTable maxRows={8} columns={['Time', 'Customer', 'Merchant', 'Amount', 'Bank', 'Risk', 'Status']}
        onRow={(i) => openRecord({ kind: 'tx', id: list[i].id })} rowLabel={(i) => `Open payment ${list[i].id}`}
        rows={list.map((t) => {
          const d = decisionOf(db, t.customerId);
          return [`${dateOf(t.ts)} ${timeOf(t.ts)}`, <>{t.customerId}{d && <> <StatusPill s={d} /></>}</>, <BrandName name={t.merchant} />, inr(t.amount), t.bank,
            <span className={t.riskScore >= 80 ? 'tone-bad num' : 'num'}>{t.riskScore}</span>, <StatusPill s={t.status} />];
        })} />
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

/**
 * Card success per gateway over the window (same scale for all three), with what happened after the last routing
 * change — the evidence for a failover and for undoing it.
 */
export const cardSuccessTrend: W = ({ db, scope }) => {
  const card = useMemo<Scope>(() => ({ ...scope, gateways: undefined, methods: ['Card'] }), [scope]);
  const rows = db.gateways.map((g) => ({ g, rate: smoothRate(seriesOf(db, { ...card, gateways: [g.name] }).s) }));
  const lo = Math.min(0.8, ...rows.flatMap((r) => r.rate)) - 0.02;
  const tx = useScoped(db, card);
  // The latest routing change you made (a failover or a restore), and how card payments have done since.
  const moved = db.events.find((e) => e.kind === 'action' && /^(Rerouted card traffic|Restored)/.test(e.title));
  const since = moved ? applyScope(db.transactions, { methods: ['Card'], from: moved.ts, to: db.now }, { ignoreStatus: true }) : [];
  const after = summarize(since);
  const { labels, tips } = seriesOf(db, card);
  return (
    <div className="stack">
      <TrendRows domain={[lo, 1]} ticks={tips} format={(v) => rateText(v)} axis={[labels[0], `${Math.round(lo * 100)}–100 %`, labels[labels.length - 1]]} rows={rows.map(({ g, rate }) => {
        const s = summarize(tx.filter((t) => t.gateway === g.name));
        return {
          key: g.name, name: <><BrandName name={g.name} size={18} /><StatusPill s={g.status} /></>, values: rate, bad: statusTone[g.status] !== 'good',
          label: `${g.name}: card success ${inPeriod(scope.timeLabel) || 'over the period'}, now ${rateText(s.successRate)}`,
          value: rateText(s.successRate), sub: `${pct(g.routingShare, 0)} of card traffic`,
        };
      })} />
      <p className="small muted">
        {moved
          ? <>{moved.title.replace(/^Rerouted card traffic/, 'Card traffic moved')} at <span className="num">{timeOf(moved.ts)}</span>. {since.length
            ? <>Card success since then: <strong className="num">{rateText(after.successRate)}</strong> over {plural(since.length, 'payment')}.</>
            : 'No card payments since then yet.'}</>
          : <>Card payments only. No routing change yet.</>}
      </p>
    </div>
  );
};
