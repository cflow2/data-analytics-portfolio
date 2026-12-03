import { describe, expect, it } from 'vitest';
import type { FollowUpRecord, StoreRecord, SurveyRecord } from '@/domain/types';
import { carryHistory, observedOn } from '@/ingest/commit';
import { agingBuckets, agingSummary, contactTiming, followupCases, median, openKind, responsiveness } from './followupAging';

const survey = (id: string, date: string, storeNo: string, ltr: number, region = 'R5'): SurveyRecord =>
  ({ id, source: 'tracker', fw: 44, date, storeNo, region, ltr, comment: '', sourceFile: 't' });
const fu = (o: Partial<FollowUpRecord>): FollowUpRecord =>
  ({ id: `fu-${o.surveyId}`, date: '2026-11-28', fw: 44, score: 0, comment: '', storeNo: '1117', sm: '', insights: '', region: 'R5', status: 'Missing', sourceFile: 'f', ...o });
const stores = new Map<string, StoreRecord>();

describe('SM names', () => {
  it("uses the survey's own row, else the store's most recent SM", async () => {
    const { smByStore } = await import('./followupAging');
    const rows = [fu({ surveyId: 'x', storeNo: '1117', sm: 'Old Name', date: '2026-10-01' }), fu({ surveyId: 'y', storeNo: '1117', sm: ' New Name ', date: '2026-11-01' }), fu({ surveyId: 'z', storeNo: '2646', sm: '' })];
    expect([...smByStore(rows)]).toEqual([['1117', 'New Name']]);
    const cs = followupCases([survey('x', '2026-10-01', '1117', 2), survey('q', '2026-11-20', '1117', 5), survey('r', '2026-11-20', '2646', 5)], rows, new Map(), stores, '2026-12-03');
    expect(Object.fromEntries(cs.map((c) => [c.id, c.sm]))).toEqual({ x: 'Old Name', q: 'New Name', r: '' });
    expect(responsiveness(cs, 'store').find((g) => g.key === '1117')!.sm).toBe('New Name');
  });
});

describe('upload history', () => {
  it('records first seen, last seen open, and first seen Documented across uploads', () => {
    const day1 = [fu({ surveyId: 'a', status: 'Email only' })];
    carryHistory(day1, [undefined], '2026-11-29');
    expect(day1[0]).toMatchObject({ firstSeenOn: '2026-11-29', lastOpenSeenOn: '2026-11-29', documentedOn: undefined });
    const day3 = [fu({ surveyId: 'a', status: 'Documented' })];
    carryHistory(day3, [day1[0]], '2026-12-01');
    expect(day3[0]).toMatchObject({ firstSeenOn: '2026-11-29', lastOpenSeenOn: '2026-11-29', documentedOn: '2026-12-01' });
    const day5 = [fu({ surveyId: 'a', status: 'Documented' })];
    carryHistory(day5, [day3[0]], '2026-12-03');
    expect(day5[0].documentedOn).toBe('2026-12-01'); // first time seen Documented is kept
  });

  it('a row already Documented the first time it is seen gets no open date', () => {
    const x = [fu({ surveyId: 'b', status: 'Documented' })];
    carryHistory(x, [undefined], '2026-12-03');
    expect(x[0]).toMatchObject({ firstSeenOn: '2026-12-03', documentedOn: '2026-12-03', lastOpenSeenOn: undefined });
  });

  it("dates an upload by the Tracker's latest survey, never after today", () => {
    expect(observedOn({ kind: 'tracker', surveys: [{ date: '2026-12-01' }, { date: '2026-12-02' }] }, '2026-12-03')).toBe('2026-12-02');
    expect(observedOn({ kind: 'followup', surveys: [] }, '2026-12-03')).toBe('2026-12-03');
  });
});

describe('days to contact', () => {
  it('uses Contacted On when present, else the upload history, else nothing', () => {
    expect(contactTiming(fu({ status: 'Documented', contactedOn: '2026-11-30' }), '2026-11-28')).toEqual({ days: 2, exact: true });
    expect(contactTiming(fu({ status: 'Documented', lastOpenSeenOn: '2026-11-29', documentedOn: '2026-12-02' }), '2026-11-28')).toEqual({ days: 4, exact: false });
    expect(contactTiming(fu({ status: 'Documented', documentedOn: '2026-12-02' }), '2026-11-28')).toBeNull();
    expect(contactTiming(fu({ status: 'Email only', contactedOn: '2026-11-30' }), '2026-11-28')).toBeNull();
    expect(contactTiming(undefined, '2026-11-28')).toBeNull();
  });

  it('median', () => {
    expect(median([])).toBeNull();
    expect(median([5, 1, 3])).toBe(3);
    expect(median([1, 2, 3, 10])).toBe(2.5);
  });
});

describe('aging and responsiveness', () => {
  const today = '2026-12-03';
  const surveys = [
    survey('a', '2026-12-02', '1117', 0), // open, not logged, 1 day
    survey('b', '2026-11-28', '1117', 7), // email only, 5 days, overdue
    survey('c', '2026-11-20', '2646', 3), // documented, timed 3 days (exact)
    survey('d', '2026-10-30', '2646', 8), // logged, nothing recorded, 34 days
    survey('e', '2026-11-25', '2646', 10), // promoter: not a case
  ];
  const fus = [
    fu({ surveyId: 'b', status: 'Email only', storeNo: '1117', date: '2026-11-28' }),
    fu({ surveyId: 'c', status: 'Documented', storeNo: '2646', date: '2026-11-20', contactedOn: '2026-11-23' }),
    fu({ surveyId: 'd', status: 'Missing', storeNo: '2646', date: '2026-10-30', dueDate: '2026-12-10' }),
  ];
  const cases = followupCases(surveys, fus, new Map(), stores, today);

  it('builds one case per 0–8 survey with where it stands', () => {
    expect(cases.map((c) => [c.id, c.open, openKind(c), c.daysSince, c.overdue, c.contactDays])).toEqual([
      ['a', true, 'Not logged', 1, false, null],
      ['c', false, 'No follow-up recorded', 13, false, 3],
      ['b', true, 'Email only', 5, true, null],
      ['d', true, 'No follow-up recorded', 34, false, null], // due 12/10: not overdue yet
    ]);
  });

  it('buckets open cases by age', () => {
    const b = agingBuckets(cases);
    expect(b.map((x) => x.total)).toEqual([1, 1, 0, 0, 1]);
    expect(b[0].counts['Not logged']).toBe(1);
    expect(b[1].counts['Email only']).toBe(1);
    expect(b[4].counts['No follow-up recorded']).toBe(1);
  });

  it('ranks stores with overdue cases first and summarises', () => {
    const g = responsiveness(cases, 'store');
    expect(g.map((x) => [x.key, x.cases, x.logged, x.documented, x.open, x.overdue, x.oldestOpen, x.medianContact, x.timed, x.allExact])).toEqual([
      ['1117', 2, 1, 0, 2, 1, 5, null, 0, false],
      ['2646', 2, 2, 1, 1, 0, 34, 3, 1, true],
    ]);
    expect(responsiveness(cases, 'region').map((x) => [x.key, x.cases, x.sm])).toEqual([['R5', 4, '']]);
    expect(agingSummary(cases)).toMatchObject({ cases: 4, open: 3, overdue: 1, documentedPct: 25, medianContact: 3, timed: 1, allExact: true, within2Pct: 0 });
  });
});
