import { describe, expect, it } from 'vitest';
import { inPeriod } from './data/periods';
import { extractEntities } from './engine/entities';

/** A period label inside a sentence: "in the last 7 days", never "in Since yesterday" or "for All time". */
const NOW = new Date('2026-12-05T15:30:00').getTime();
describe('period labels read as part of a sentence', () => {
  it.each([
    ['today', 'today'], ['yesterday', 'yesterday'], ['since yesterday', 'since yesterday'], ['this week', 'this week'],
    ['last 7 days', 'in the last 7 days'], ['past 3 hours', 'in the last 3h'], ['this month', 'this month'], ['in 2025', 'in 2025'],
    ['december 2025', 'in December 2025'], ['this century', 'this century'], ['H2 2025', 'in H2 2025'], ['all time', 'across all time'],
    ['older than 2 days', 'more than 2 days ago'], ['on wednesday', 'on Wed, 2 Dec'], ['since monday', 'since Mon, 30 Nov'],
    ['until wednesday', 'until Wed, 2 Dec'], ['last weekend', 'on the weekend of 28–29 Nov'], ['last night', 'last night'],
    ['this morning', 'since 6 AM'], ['jan to mar', 'from Jan to Mar 2026'], ['between 1 and 3 dec', 'on 1–3 Dec'],
    ['last year and this year', 'last year and this year'],
  ])('“%s” → “%s”', (q, phrase) => {
    expect(inPeriod(extractEntities(q, NOW).scope.timeLabel)).toBe(phrase);
  });
  it('no period is no phrase', () => expect(inPeriod(undefined)).toBe(''));
  it('a week reads as “in the week of …”', () => {
    expect(inPeriod('Week of 23 Nov')).toBe('in the week of 23 Nov');
  });
});
