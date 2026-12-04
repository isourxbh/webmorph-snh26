import type { Entities } from '../engine/entities';
import { INTENTS, type IntentId } from '../engine/intents';
import type { RecordRef } from '../widgets/registry';

/** A page: its task and the request that opened it. */
export type Page = { intent: IntentId; query: string };
/** Where a task opened from a record drawer came from: that page as it was (step included), its drawer stack, and the page it led to. */
export type Stop<S> = { session: S; records: RecordRef[]; to: Page };

const same = (a: Page, b: Page) => a.intent === b.intent && a.query === b.query;

/**
 * The way back from the page on screen. Each task opened from a drawer adds a stop, so Back can be pressed once per
 * hop ("refunds → Verde Grocers → Orbit Electronics" goes back to Verde Grocers, then refunds). The trail holds only
 * while you are on the page its last stop led to; going anywhere else by another route ends it.
 */
export function trailAt<S>(trail: Stop<S>[], here: Page): Stop<S>[] {
  const last = trail[trail.length - 1];
  return last && same(last.to, here) ? trail : [];
}

/** Opening `to` from a drawer on `here`: one more stop, unless it is the page already on screen. */
export function pushStop<S>(trail: Stop<S>[], here: Page & { session: S; records: RecordRef[] }, to: Page): Stop<S>[] {
  const kept = trailAt(trail, here);
  return same(here, to) ? kept : [...kept, { session: here.session, records: here.records, to }];
}

/** What the Back button names: the merchant for a merchant review (two of them can be on the trail), else the task. */
export function stopLabel(s: { intent: IntentId; entities: Entities }): string {
  const m = s.entities.scope.merchants;
  return s.intent === 'merchant_health' && m?.length === 1 ? m[0] : INTENTS[s.intent].label;
}
