import { describe, expect, it } from 'vitest';
import type { SurveyRecord } from '@/domain/types';
import { emergingTopics, phrases } from './emerging';

const sv = (id: string, fw: number, comment: string, ltr = 9): SurveyRecord => ({ id, fw, date: `2026-10-${10 + fw - 36}`, storeNo: '1', region: 'R1', ltr, comment, sourceFile: 'f' });

describe('emerging topics', () => {
  it('phrases skip stopwords, praise and redactions', () => {
    expect(phrases('The [name] fixed the garage door opener, great service!')).toEqual(['garage door', 'door opener']);
  });
  const prior = [sv('p1', 38, 'Changed the water filter under the sink.'), sv('p2', 39, 'Smoke detector batteries swapped.'), sv('p3', 40, 'Water filter again, nice.')];
  it('shows topics no survey raised in the previous weeks', () => {
    const cur = [
      sv('c1', 41, 'Asked about the garage door opener, wish you could add drain cleaning.', 7),
      sv('c2', 41, 'The garage door opener squeaks.'),
      sv('c3', 41, 'Water filter changed.'),
    ];
    const t = emergingTopics([...prior, ...cur], new Map(), 41);
    const labels = t.map((x) => x.label);
    expect(labels).toContain('Drain cleaning');
    // 'garage door' and 'door opener' come from the same two surveys: only one is shown
    expect(labels.filter((l) => l === 'garage door' || l === 'door opener')).toEqual(['door opener']);
    expect(labels).not.toContain('water filter');
    expect(t.find((x) => x.label === 'door opener')).toMatchObject({ source: 'Comment phrase', surveys: 2, avgLtr: 8 });
  });
  it('a phrase used once is too noisy; nothing without earlier weeks', () => {
    expect(emergingTopics([...prior, sv('c1', 41, 'Ceiling fan wobble.')], new Map(), 41)).toEqual([]);
    expect(emergingTopics([sv('c1', 41, 'Ceiling fan wobble.'), sv('c2', 41, 'Ceiling fan wobble.')], new Map(), 41)).toEqual([]);
  });
});
