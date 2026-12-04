import { describe, expect, it } from 'vitest';
import { converse } from './engine/converse';
import { extractEntities, futureTime, parseTime } from './engine/entities';
import { repairQuery } from './engine/spell';

/**
 * Periods as people say them. From a review where "since last decade", "since last century" and "for this century"
 * fell back to the task's default window without a word, while "last 10 years" worked. Each phrase is read, or the
 * request says it could not be placed; none is dropped silently, and none is read as something else.
 */
const NOW = new Date('2026-12-05T15:30:00').getTime();
const HOUR = 3_600_000, DAY = 24 * HOUR;
const SOD = new Date('2026-12-05T00:00:00').getTime();
const label = (q: string) => parseTime(`failed payments ${q}`, NOW)?.label;
const chips = (q: string) => extractEntities(q, NOW).mentions.map((m) => m.label);

describe('decades, centuries and years', () => {
  it.each([
    ['since last decade', 'Last 10 years'], ['over the last decade', 'Last 10 years'], ['past decade', 'Last 10 years'],
    ['since last century', 'Last 100 years'], ['in the last century', 'Last 100 years'], ['last 2 decades', 'Last 20 years'],
    ['this decade', 'This decade'], ['for this century', 'This century'], ['this millennium', 'This millennium'],
    ['since 2020', 'Since 2020'], ['since 2025', 'Since 2025'], ['in 2025', '2025'], ['during 2026', '2026'], ['for 2026', '2026'],
    ['the year 2026', '2026'], ['last calendar year', '2025'], ['this calendar year', 'This year'],
    ['half year', 'Last 6 months'], ['last half year', 'Last 6 months'], ['this half', 'H2 2026'],
  ])('“%s” → %s', (q, want) => expect(label(q)).toBe(want));

  it('the screenshots’ requests keep their period and the task', () => {
    for (const [q, want] of [['Investigate failed transactions since last decade', 'Last 10 years'], ['Investigate failed transactions since last century', 'Last 100 years'],
      ['Investigate failed transactions for this century', 'This century']]) {
      const turn = converse(q, null, undefined, NOW);
      if (turn.kind !== 'apply') throw new Error(`${q}: ${turn.kind}`);
      expect([turn.result.intent, turn.result.entities.mentions.map((m) => m.label)]).toEqual(['investigate_failures', [want, 'Failed']]);
    }
  });

  it('a year is never a clock time; this century starts in 2001, this decade in 2020', () => {
    expect(label('since 2020')).not.toMatch(/:/);
    expect(parseTime('since 2020', NOW)!.from).toBe(new Date(2020, 0, 1).getTime());
    expect(parseTime('this century', NOW)!.from).toBe(new Date(2001, 0, 1).getTime());
    expect(parseTime('this decade', NOW)!.from).toBe(new Date(2020, 0, 1).getTime());
    expect(label('since 14')).toBe('Since 14:00'); // two digits are still a clock time
  });

  it('a whole year before the data is a gap with choices, not an empty page', () => {
    const turn = converse('failed payments in 2025', null, undefined, NOW);
    expect(turn.kind).toBe('unsupported');
    expect(futureTime('failed payments in 2027', NOW)).toBe('2027');
  });
});

describe('parts of a month and of a day', () => {
  it.each([
    ['first week of dec', '1–7 Dec'], ['last week of november', '24–30 Nov'], ['the second week of november', '8–14 Nov'],
    ['end of november', '21–30 Nov'], ['start of december', '1–10 Dec'], ['mid november', '11–20 Nov'], ['early november 2025', '1–10 Nov 2025'],
  ])('“%s” → %s, not the whole month', (q, want) => expect(label(q)).toBe(want));

  it('a part of a month that has not started is in the future; one under way ends now', () => {
    expect(futureTime('failed payments last week of december', NOW)).toBe('25–31 Dec');
    expect(parseTime('first week of dec', NOW)!.to).toBe(NOW);
  });

  it.each([
    ['since noon', 'Since 12:00', SOD + 12 * HOUR], ['this afternoon', 'This afternoon', SOD + 12 * HOUR], ['since midnight', 'Today', SOD],
    ['last night', 'Last night', SOD - 4 * HOUR], ['overnight', 'Last night', SOD - 4 * HOUR], ['since dawn', 'Since 6 AM', SOD + 6 * HOUR],
  ])('“%s” → %s', (q, want, from) => {
    expect(chips(`failed payments ${q}`)).toEqual([want, 'Failed']);
    expect(parseTime(q, NOW)!.from).toBe(from);
  });

  it('this evening at 15:30 has not started', () => expect(futureTime('failed payments this evening', NOW)).toBe('this evening'));
});

describe('spans said another way', () => {
  it.each([
    ['last quarter hour', 'Last 15 min'], ['last half hour', 'Last 30 min'], ['last half an hour', 'Last 30 min'], ['a few hours', 'Last 3h'],
    ['since 2 hours ago', 'Last 2h'], ['an hour ago', 'Last 1h'], ['recently', 'Last 7 days'], ['lately', 'Last 7 days'], ['in recent weeks', 'Last 4 weeks'],
    ['to date', 'All time'], ['till now', 'All time'], ['last year and this year', 'Last year and this year'],
  ])('“%s” → %s', (q, want) => expect(label(q)).toBe(want));

  it('“since 2 hours ago” is two hours, not 02:00; “last quarter hour” is not three months', () => {
    expect(parseTime('since 2 hours ago', NOW)!.from).toBe(NOW - 2 * HOUR);
    expect(parseTime('last quarter hour', NOW)!.from).toBe(NOW - 15 * 60_000);
  });

  it('“last year and this year” spans both; with “vs” they compare instead', () => {
    expect(parseTime('last year and this year', NOW)!.from).toBe(new Date(2025, 0, 1).getTime());
    expect(extractEntities('failed payments this year vs last year', NOW).periods).toBeDefined();
    expect(chips('refunds today and yesterday')).toEqual(['Since yesterday']);
  });

  it('“month to date” is still this month, not all time', () => {
    expect(label('month to date')).toBe('This month');
    expect(parseTime('since yesterday till now', NOW)!.from).toBe(SOD - DAY);
  });
});

describe('a period that cannot be placed is said, not dropped', () => {
  it.each(['since diwali', 'during the incident', 'after the deploy', 'this festive season', 'weekdays', 'for ages', 'black friday', 'since lunch'])('“%s”', (q) => {
    const e = extractEntities(`failed payments ${q}`, NOW);
    expect(e.scope.timeLabel).toBeUndefined();
    expect(e.ignored?.map((n) => n.chip)).toEqual([`“${q}” not read`]);
    expect(e.ignored![0].note).toContain("showing the task's own window");
  });

  it('a request with a period it can read carries no such note', () => {
    for (const q of ['failed payments since last decade', 'failed payments today', 'investigate the incident', 'refunds for Saffron Kitchen']) expect(extractEntities(q, NOW).ignored ?? []).toEqual([]);
  });

  it('time words are words, not typos', () => {
    for (const w of ['older', 'overnight', 'sunrise', 'daybreak', 'breakfast', 'ages', 'while']) expect(repairQuery(`failed payments ${w}`).text).toBe(`failed payments ${w}`);
  });
});
