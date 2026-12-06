import { useEffect, useRef, type ReactNode } from 'react';
import type { Database, Transaction } from '../data/types';
import { attemptsOf, dateOf, inr, timeOf } from '../data/query';
import { api } from '../data/store';
import { ERROR_CODES } from '../data/generate';
import { TRANSIENT } from '../data/incident';
import { decisionOf, shortOf, txById } from '../data/scoped';
import type { IntentId } from '../engine/intents';
import type { RecordRef } from '../widgets/registry';
import { StatusPill } from '../widgets/shared';
import { EvidenceChips } from '../widgets/operations';
import { BrandName, Icon } from './Icons';
import { Drawer, FOCUSABLE } from './Panels';

const DAY = 86_400_000;
const when = (ts: number) => `${dateOf(ts)}, ${timeOf(ts)}`;

/** Label / value pairs, two to a row; a `wide` one (a code with its description) takes the whole row so it reads on one line. */
function Facts({ items }: { items: [string, ReactNode, 'wide'?][] }) {
  return <dl className="facts record-facts">{items.filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v, wide]) => <div key={k} className={wide}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>;
}

interface Step { ts: number; title: string; detail?: string }
function Timeline({ steps }: { steps: Step[] }) {
  return (
    <ol className="inc-timeline record-timeline">
      {[...steps].sort((a, b) => a.ts - b.ts).map((s, i) => (
        <li key={i}><span className="inc-dot" aria-hidden><Icon name="circle" size={10} /></span><span className="tl-time num">{when(s.ts)}</span><div><strong>{s.title}</strong>{s.detail && <div className="muted small">{s.detail}</div>}</div></li>
      ))}
    </ol>
  );
}

/** One related record: a button that opens it in place (the panel keeps a back stack). */
const Rel = ({ r, label, sub, open }: { r: RecordRef; label: ReactNode; sub?: ReactNode; open: (r: RecordRef) => void }) => (
  <li><button type="button" className="rel-item" onClick={() => open(r)}><span className="grow">{label}</span>{sub && <span className="muted small">{sub}</span>}<Icon name="chevronRight" size={14} /></button></li>
);

/**
 * Record drill-down: a payment, refund, dispute or settlement batch with its timeline, related records and
 * the actions available on it. It opens over the canvas, so closing it returns to the same filters, step
 * and scroll position (focus goes back to the row that opened it).
 */
export function RecordPanel({ db, stack, open, back, onClose, goIntent }: {
  db: Database; stack: RecordRef[]; open: (r: RecordRef) => void; back: () => void; onClose: () => void; goIntent: (i: IntentId, q: string) => void;
}) {
  const ref = stack[stack.length - 1];
  // Keyboard focus follows the trail: a linked record opened from here takes focus to its heading, and Back returns
  // it to the link that opened it (found again by its place in the record, which renders the same way). The link
  // itself unmounts when the record changes, so without this focus would fall to the page.
  const box = useRef<HTMLDivElement>(null);
  const trail = useRef<number[]>([]);
  const depth = useRef(stack.length);
  const focusables = () => [...(box.current?.closest('.drawer')?.querySelector('.drawer-body')?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
  const openHere = (r: RecordRef) => {
    trail.current[stack.length - 1] = focusables().indexOf(document.activeElement as HTMLElement);
    open(r);
  };
  useEffect(() => {
    const was = depth.current;
    depth.current = stack.length;
    if (stack.length === was) return;
    const heading = box.current?.closest('.drawer')?.querySelector<HTMLElement>('.drawer-head h2');
    if (stack.length > was) { heading?.focus(); return; }
    const at = trail.current[stack.length - 1];
    const link = at !== undefined && at >= 0 ? focusables()[at] : undefined;
    (link ?? heading)?.focus();
  }, [stack.length]);
  const body = ref && renderRecord(db, ref, openHere, goIntent);
  return (
    <Drawer title={body?.title ?? 'Record'} onClose={onClose}>
      <div ref={box} className="contents">
        {stack.length > 1 && <button type="button" className="btn ghost sm self-start" onClick={back}><Icon name="arrowLeft" size={14} /> Back</button>}
        {body ? body.content : <p className="muted">This record is no longer in the data (it may have aged out of the retention window).</p>}
      </div>
    </Drawer>
  );
}

export function renderRecord(db: Database, ref: RecordRef, open: (r: RecordRef) => void, goIntent: (i: IntentId, q: string) => void): { title: string; content: ReactNode } | undefined {
  if (ref.kind === 'tx') {
    const t = txById(db).get(ref.id);
    if (!t) return undefined;
    return { title: `Payment ${t.id}`, content: <PaymentView db={db} t={t} open={open} goIntent={goIntent} /> };
  }
  if (ref.kind === 'refund') {
    const r = db.refunds.find((x) => x.id === ref.id);
    if (!r) return undefined;
    const t = txById(db).get(r.txId);
    return {
      title: `Refund ${r.id}`,
      content: (
        <div className="stack">
          <div className="act-row"><StatusPill s={r.status} />{r.flagged && r.status === 'pending' && <span className="pill tone-warn"><span className="pill-dot" />flagged</span>}
            {r.status === 'pending' && <div className="act-group"><button className="btn sm" onClick={() => api.processRefunds([r.id])}>Approve</button><button className="btn ghost sm" onClick={() => api.rejectRefund(r.id)}>Reject</button></div>}</div>
          <Facts items={[['Amount', <span className="num">{inr(r.amount)}</span>], ['Merchant', <BrandName name={r.merchant} />], ['Reason', r.reason], ['Requested', when(r.requestedTs)],
            ['Why flagged', r.flagged ? (r.amount > 6000 ? 'High value' : 'Unusual pattern') : undefined]]} />
          <h3>Timeline</h3>
          <Timeline steps={[...(t ? [{ ts: t.ts, title: 'Payment captured', detail: `${t.id} · ${inr(t.amount)}` }] : []), { ts: r.requestedTs, title: 'Refund requested', detail: r.reason },
            ...db.events.filter((e) => e.kind === 'action' && e.detail.includes(r.id)).map((e) => ({ ts: e.ts, title: e.title }))]} />
          <h3>Related</h3>
          <ul className="rel-list">{t && <Rel r={{ kind: 'tx', id: t.id }} label={`Payment ${t.id}`} sub={inr(t.amount)} open={open} />}
            {db.disputes.filter((d) => d.txId === r.txId).map((d) => <Rel key={d.id} r={{ kind: 'dispute', id: d.id }} label={`Dispute ${d.id}`} sub={d.status} open={open} />)}</ul>
        </div>
      ),
    };
  }
  if (ref.kind === 'dispute') {
    const d = db.disputes.find((x) => x.id === ref.id);
    if (!d) return undefined;
    const t = txById(db).get(d.txId);
    const open_ = d.status === 'open' || d.status === 'evidence';
    return {
      title: `Dispute ${d.id}`,
      content: (
        <div className="stack">
          <div className="row gap"><StatusPill s={d.status} /><span className="muted small">{open_ ? <>due {dateOf(d.dueTs)} · {Math.max(0, (d.dueTs - db.now) / DAY).toFixed(1)} days left</> : <>response was due {dateOf(d.dueTs)}</>}</span></div>
          <Facts items={[['Amount', <span className="num">{inr(d.amount)}</span>], ['Merchant', <BrandName name={d.merchant} />], ['Reason', d.reason], ['Opened', when(d.openedTs)],
            ['Evidence', open_ ? undefined : d.evidence.length ? d.evidence.join(', ') : 'none']]} />
          {open_ && <>
            <h3 id={`rec-need-${d.id}`}>Evidence · <span className="num">{d.evidence.length}</span> attached, 2 needed</h3>
            <EvidenceChips d={d} docs={['Invoice', 'Delivery proof', 'Customer messages', 'Refund policy']} onSubmit={() => api.submitDispute(d.id)} describedBy={`rec-need-${d.id}`} />
          </>}
          <h3>Timeline</h3>
          <Timeline steps={[...(t ? [{ ts: t.ts, title: 'Payment captured', detail: t.id }] : []), { ts: d.openedTs, title: 'Dispute opened', detail: d.reason }, { ts: d.dueTs, title: 'Response due' },
            ...db.events.filter((e) => e.kind === 'action' && e.title.includes(d.id)).map((e) => ({ ts: e.ts, title: e.title }))]} />
          <h3>Related</h3>
          <ul className="rel-list">{t && <Rel r={{ kind: 'tx', id: t.id }} label={`Payment ${t.id}`} sub={inr(t.amount)} open={open} />}
            {db.refunds.filter((x) => x.txId === d.txId).map((x) => <Rel key={x.id} r={{ kind: 'refund', id: x.id }} label={`Refund ${x.id}`} sub={x.status} open={open} />)}</ul>
        </div>
      ),
    };
  }
  const s = db.settlements.find((x) => x.id === ref.id);
  if (!s) return undefined;
  const dayTx = db.transactions.filter((t) => t.gateway === s.gateway && t.status === 'success' && t.ts >= s.date && t.ts < s.date + DAY);
  return {
    title: `Settlement batch ${s.id}`,
    content: (
      <div className="stack">
        <div className="act-row"><StatusPill s={s.status} /><span className="muted small">{s.gateway} · {dateOf(s.date)}</span>
          {s.status === 'mismatch' && <button className="btn sm act" onClick={() => api.reconcileSettlements([s.id])}>Re-request file & reconcile</button>}</div>
        <Facts items={s.status === 'pending'
          ? [['Expected so far', <span className="num">{inr(s.expected)}</span>], ['Settled', 'not yet'], ['Payments so far', <span className="num">{s.txCount}</span>]]
          : [['Expected', <span className="num">{inr(s.expected)}</span>], ['Settled', <span className="num">{inr(s.settled)}</span>],
            ['Difference', shortOf(s) ? <span className="tone-bad num">{inr(shortOf(s))} short</span> : 'none'], ['Payments', <span className="num">{s.txCount}</span>]]} />
        <h3>Timeline</h3>
        <Timeline steps={[{ ts: s.date, title: 'Settlement day opened' }, { ts: s.date + DAY, title: s.status === 'pending' ? 'Settles tomorrow' : 'Settlement file received' },
          ...db.events.filter((e) => (e.kind === 'action' && e.title.includes(s.id)) || (e.source === 'Settlements' && s.status !== 'matched' && s.gateway === 'Nimbus')).map((e) => ({ ts: e.ts, title: e.title, detail: e.detail }))]} />
        <h3>Largest payments in this batch</h3>
        <ul className="rel-list">{dayTx.sort((a, b) => b.amount - a.amount).slice(0, 5).map((t) => <Rel key={t.id} r={{ kind: 'tx', id: t.id }} label={<><code>{t.id}</code> · <BrandName name={t.merchant} /></>} sub={inr(t.amount)} open={open} />)}</ul>
      </div>
    ),
  };
}

export function PaymentView({ db, t, open, goIntent }: { db: Database; t: Transaction; open: (r: RecordRef) => void; goIntent: (i: IntentId, q: string) => void }) {
  const refund = db.refunds.find((r) => r.txId === t.id);
  const dispute = db.disputes.find((d) => d.txId === t.id);
  const batch = db.settlements.find((s) => s.gateway === t.gateway && t.ts >= s.date && t.ts < s.date + DAY);
  const sameCustomer = db.transactions.filter((x) => x.customerId === t.customerId && x.id !== t.id).slice(0, 5);
  const decision = decisionOf(db, t.customerId);
  const retryable = t.status === 'failed' && !t.retried && TRANSIENT.includes(t.errorCode ?? '');
  // Every try at its own time: a recovered payment reads "failed, then retried and authorised", never as a first-time success.
  const tries = attemptsOf(t);
  const steps: Step[] = t.retried
    ? tries.map((a, i) => ({
      ts: a.ts,
      title: i === 0 ? 'Authorisation failed' : `${tries.length > 2 ? `Retry ${i}` : 'Retried'} — ${a.status === 'success' ? 'authorised' : 'failed again'}`,
      detail: [a.gateway && `${a.gateway} → ${t.bank}`, a.latencyMs && `${a.latencyMs} ms`, a.status === 'failed' && (a.errorCode ?? 'error not recorded')].filter(Boolean).join(' · ') || undefined,
    }))
    : [{ ts: t.ts, title: t.status === 'failed' ? 'Authorisation failed' : t.status === 'pending' ? 'Awaiting the bank' : 'Payment authorised', detail: `${t.gateway} → ${t.bank} · ${t.latencyMs} ms${t.errorCode ? ` · ${t.errorCode}` : ''}` }];
  if (refund) steps.push({ ts: refund.requestedTs, title: `Refund ${refund.id} requested`, detail: refund.status });
  if (dispute) steps.push({ ts: dispute.openedTs, title: `Dispute ${dispute.id} opened`, detail: dispute.status });
  return (
    <div className="stack">
      <div className="act-row"><StatusPill s={t.status} /><span className="num record-amount">{inr(t.amount)}</span>
        <div className="act-group">
          {retryable && <button className="btn sm" onClick={() => api.retryFailed([t.id])}><Icon name="retry" size={13} /> Retry payment</button>}
          {t.riskScore >= 80 && !decision && <button className="btn sm" onClick={() => api.blockCustomer(t.customerId)}>Block {t.customerId}</button>}
          <button className="btn ghost sm" onClick={() => goIntent('merchant_health', `How is ${t.merchant} doing?`)}>Open {t.merchant} health</button>
        </div>
      </div>
      <Facts items={[['Time', when(t.ts)], ['Merchant', <BrandName name={t.merchant} />], ['Method', <BrandName name={t.method} />], ['Gateway', <BrandName name={t.gateway} />],
        ['Bank', t.bank], ['Region', t.region], ['Customer', <>{t.customerId}{decision ? <> · <StatusPill s={decision} /></> : null}</>], ['Risk score', <span className="num">{t.riskScore}</span>],
        ['Error', t.errorCode ? <><code>{t.errorCode}</code> <span className="muted small">{ERROR_CODES[t.errorCode]}</span></> : undefined, 'wide']]} />
      <h3>Timeline</h3>
      <Timeline steps={steps} />
      <h3>Related</h3>
      <ul className="rel-list">
        {refund && <Rel r={{ kind: 'refund', id: refund.id }} label={`Refund ${refund.id}`} sub={refund.status} open={open} />}
        {dispute && <Rel r={{ kind: 'dispute', id: dispute.id }} label={`Dispute ${dispute.id}`} sub={dispute.status} open={open} />}
        {batch && <Rel r={{ kind: 'settlement', id: batch.id }} label={`Settlement batch ${batch.id}`} sub={batch.status} open={open} />}
        {sameCustomer.map((x) => <Rel key={x.id} r={{ kind: 'tx', id: x.id }} label={<>Same customer · <code>{x.id}</code></>} sub={<>{inr(x.amount)} · {x.status}</>} open={open} />)}
        {!refund && !dispute && !batch && !sameCustomer.length && <li className="muted small">No related records.</li>}
      </ul>
    </div>
  );
}
