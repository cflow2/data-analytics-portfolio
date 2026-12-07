import { describe, expect, it } from 'vitest';
import type { SurveyRecord, ThemeTag } from '@/domain/types';
import { memberRequests, requestsIn } from './memberRequests';

const sv = (id: string, fw: number, ltr: number, comment: string): SurveyRecord => ({ id, fw, date: `2026-10-${10 + fw - 36}`, storeNo: '1', region: 'R1', ltr, comment, sourceFile: 'f' });

describe('what members ask for', () => {
  it('program items count by wording; services need an ask', () => {
    expect(requestsIn('I would love to have the same associate every visit.').map((r) => r.id)).toContain('same-associate');
    expect(requestsIn('He cleaned the drains and it looks great.').map((r) => r.id)).not.toContain('drains');
    expect(requestsIn('I wish you offered drain cleaning.').map((r) => r.id)).toContain('drains');
    const tag = { primary: 'service-add', secondary: [] } as unknown as ThemeTag;
    expect(requestsIn('Handyman work for small repairs.', tag).map((r) => r.id)).toContain('handyman');
  });
  it('ranks items by surveys, with this week, last 4 weeks and promoter share', () => {
    const rows = memberRequests([
      sv('a', 36, 10, 'Please add more services to choose from.'),
      sv('b', 40, 9, 'Would be nice to offer more options.'),
      sv('c', 41, 6, 'Wish there were more services. Also want the same tech every time.'),
      sv('d', 41, 10, 'Can we get the same technician next visit?'),
      sv('e', 41, 10, 'Lovely visit.'),
    ], 41);
    expect(rows[0]).toMatchObject({ id: 'more-options', surveys: 3, thisWeek: 1, last4: 2 });
    expect(Math.round(rows[0].promoterPct!)).toBe(67);
    expect(rows.find((r) => r.id === 'same-associate')).toMatchObject({ surveys: 2, thisWeek: 2 });
    expect(rows[0].examples[0].id).toBe('c');
    expect(memberRequests([], 41)).toEqual([]);
  });
});
