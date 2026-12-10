import { describe, expect, it } from 'vitest';
import type { AttributeWeekly, FollowUpRecord, SubscriptionWeek, SurveyRecord, ThemeTag } from '@/domain/types';
import { buildSnapshot, cleanQuote } from './snapshot';

let id = 0;
const sv = (fw: number, ltr: number, region: string, comment = '', associate?: string): SurveyRecord =>
  ({ id: `s${++id}`, fw, date: `2026-11-${String(fw - 30).padStart(2, '0')}`, storeNo: '1', region, ltr, comment, sourceFile: 'f', associate });
const tag = (primary: string) => ({ primary, secondary: [] }) as unknown as ThemeTag;
const aw = (fw: number, attr: AttributeWeekly['attr'], pct: number, n = 100): AttributeWeekly => ({ id: `${fw}:${attr}`, fw, attr, top2: 0, n, pct, sourceFile: 'a' });

describe('Director Snapshot', () => {
  const surveys: SurveyRecord[] = [];
  for (let i = 0; i < 18; i++) surveys.push(sv(41, 10, 'R1'));
  surveys.push(sv(41, 3, 'R1', 'Associate arrived three hours late and never called us.'), sv(41, 6, 'R2', 'Took a month to get an appointment scheduled.'));
  for (let i = 0; i < 8; i++) surveys.push(sv(41, 9, 'R2'));
  surveys.push(sv(41, 10, 'R2', 'Jordan was thorough, explained everything and was very professional. Will recommend.', 'Jordan Rivera'));
  for (let i = 0; i < 9; i++) surveys.push(sv(40, 10, 'R1'));
  surveys.push(sv(40, 2, 'R1', 'Nobody showed up.'));
  const tags = new Map<string, ThemeTag>([[surveys[18].id, tag('timeliness')], [surveys[19].id, tag('scheduling')]]);
  const base = {
    surveys, tags, ranges: [], themeName: (t: string) => t.toUpperCase(), storeLabel: (no: string) => `Store ${no}`, fw: 41, goal: 93, now: new Date('2026-11-30T12:00:00'),
  };

  it('uses Medallia LTR when the Analytics export has the week, else the Tracker, and says which', () => {
    const med = buildSnapshot({ ...base, analytics: [aw(41, 'ltr', 92.5, 200), aw(40, 'ltr', 94, 150)], followups: [], subscriptionWeeks: [] });
    expect(med.ltr).toEqual({ fw: 41, pct: 92.5, n: 200, source: 'Medallia' });
    expect(med.prior).toMatchObject({ pct: 94, source: 'Medallia' });
    expect(med.trackerWeek.n).toBe(29);
    const tr = buildSnapshot({ ...base, analytics: [], followups: [], subscriptionWeeks: [] });
    expect(tr.ltr.source).toBe('Tracker');
    expect(tr.ltr.pct).toBeCloseTo((100 * 27) / 29, 5);
    expect(tr.ytd).toMatchObject({ source: 'Tracker', from: 1, n: 39 });
    expect(tr.trend.map((p) => p.fw)).toEqual([40, 41]);
  });

  it('lists regions worst first, top causes with points and a clean quote, weakest drivers', () => {
    const s = buildSnapshot({ ...base, analytics: [aw(41, 'value', 88), aw(41, 'scheduling', 84), aw(41, 'quality', 95), aw(40, 'scheduling', 86)], followups: [], subscriptionWeeks: [] });
    // last 4 weeks pooled: R1 = 18 + 1 + 9 + 1 = 29 surveys (ranked), R2 = 10 (too few to rank)
    expect(s.regionWeeks).toEqual({ from: 38, to: 41 });
    expect(s.regions.map((r) => [r.region, r.n, r.small])).toEqual([['R1', 29, false], ['R2', 10, true]]);
    expect(s.regions[0].pct).toBeCloseTo((100 * 27) / 29, 5); // 93.1: at goal, not below
    expect(s.regions[0].below).toBe(false);
    expect(buildSnapshot({ ...base, goal: 95, analytics: [], followups: [], subscriptionWeeks: [] }).regions[0].below).toBe(true);
    expect(s.regions[1].below).toBe(false); // too few surveys to rank
    expect(s.causes.map((c) => c.label)).toEqual(['SCHEDULING', 'TIMELINESS']);
    expect(s.causes[1].pts).toBeCloseTo(100 / 29, 5);
    expect(s.causes[1].quote).toMatch(/three hours late/);
    expect(s.drivers!.map((d) => [d.key, d.pct, d.prior])).toEqual([['scheduling', 84, 86], ['value', 88, null]]);
  });

  it('optional sections need their files; recognition names the associate, never the customer', () => {
    const fu: FollowUpRecord[] = [{ id: 'f1', surveyId: surveys[18].id, date: '2026-11-11', fw: 41, score: 3, comment: '', storeNo: '1', sm: 'x', insights: '', region: 'R1', status: 'Documented' } as FollowUpRecord];
    const sub = (fw: number, subs: number) => ({ id: `2026:${fw}:1`, fy: 2026, fw, storeNo: '1', storeName: 'S', subs, online: 0, instore: subs, revenue: 0, appts: 0, followUpRequired: 0, exceptions: 0 }) as unknown as SubscriptionWeek;
    const empty = buildSnapshot({ ...base, analytics: [], followups: [], subscriptionWeeks: [] });
    expect(empty.followUp).toBeNull();
    expect(empty.subs).toBeNull();
    const s = buildSnapshot({ ...base, analytics: [], followups: fu, subscriptionWeeks: [sub(40, 30), sub(41, 42)] });
    expect(s.followUp).toEqual({ total: 2, documented: 1, open: 1, overdue: 1 });
    expect(s.subs).toEqual({ net: 42, prior: 30, fytd: 72, instore: 42 });
    expect(s.recognition).toHaveLength(1);
    expect(s.recognition[0]).toMatchObject({ associate: 'Jordan Rivera', store: 'Store 1', score: 10 });
  });

  it('quotes skip redaction tokens and stay short', () => {
    expect(cleanQuote('[name] was late and rude to us today.')).toBeNull();
    const long = 'The visit was fine. '.repeat(20);
    expect(cleanQuote(long)!.length).toBeLessThanOrEqual(160);
  });
});
