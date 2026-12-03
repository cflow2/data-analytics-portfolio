import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { DEFAULT_FY_START } from '@/lib/fiscal';
import type { FollowUpRecord, SurveyRecord } from '@/domain/types';
import { firstLoggedDate, notLogged, trackerPasteRows } from '@/analytics/detractors';
import { followUpStatus, statusFromTracker } from './followup';
import { linkFollowups } from './commit';
import { parseFile } from './parse';
import { DEFAULT_REDACTION_RULES } from './redact';
import type { ParseRequest } from './types';

const req = (name: string, buffer: ArrayBuffer): ParseRequest => ({
  fileId: name, name, buffer, fyStart: DEFAULT_FY_START, rules: DEFAULT_REDACTION_RULES, salt: 'test', remembered: {},
});

describe('Tracker Status dropdown', () => {
  it('maps the standard statuses', () => {
    expect(statusFromTracker('Resolved')).toBe('Documented');
    expect(statusFromTracker('SM Contacted Customer')).toBe('Documented');
    expect(statusFromTracker('Emailed SM - included ASMs')).toBe('Email only');
    expect(statusFromTracker('Pending SM Response')).toBe('Email only');
    expect(statusFromTracker('Follow-up Sent')).toBe('Email only');
    expect(statusFromTracker('Unable to Reach - Closed')).toBe('Email only');
    expect(statusFromTracker('')).toBeNull();
    expect(statusFromTracker('Something new')).toBeNull();
  });

  it('takes whichever of Status and Insights shows more progress', () => {
    expect(followUpStatus('Resolved', '')).toBe('Documented');
    expect(followUpStatus('Pending SM Response', 'Called the member and apologized.')).toBe('Documented');
    expect(followUpStatus('Emailed SM - included ASMs', '')).toBe('Email only');
    expect(followUpStatus('', 'Email sent to SM')).toBe('Email only');
    expect(followUpStatus(undefined, '')).toBe('Missing');
  });
});

describe('redesigned Detractors tab (header band above the table)', () => {
  it('finds the header on row 6 and reads Survey ID, Status, Root Cause and Follow-up Due', () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
      ['HomeCare+ LTR Detractors', null, null, null, null, 'OPEN CASES', 'OVERDUE FOLLOW-UPS'],
      ['FY2026 · FW44 | 2 detractors logged', null, null, null, null, 1, 0],
      ['Score badge: red 0-4, amber 5-8'],
      ['Slicer area'],
      [],
      ['LL', 'Store', 'Score', 'Comment', 'Survey ID', 'SM', 'Status', 'Root Cause', 'Follow-up Due', 'Days Open', 'Insights', 'Email SM',
        'SM Email', 'Region', 'FW', 'FQ', 'FP', 'FY', 'Card Label'],
      ['12/1/26', 1117, 8, 'Plan only covers basic services.', 1483000001, 'Pat Example', 'Resolved', 'Sales Explanation / Expectations', '12/4/26', '', 'Short note', '✉ Email SM',
        'pat@example.com', 5, 44, 4, 11, 2026, '#1'],
      ['12/1/26', 1120, 0, 'They were late.', 1483000002, 'Sam Sample', 'Emailed SM - included ASMs', 'Scheduling / No-Show / Late', '', 2, '', '✉ Email SM',
        'sam@example.com', 2, 44, 4, 11, 2026, '#2'],
      ['12/1/26', 1120, 0, 'Late again.', 1483000002, 'Sam Sample', '', '', '', '', 'dup', '', '', 2, 44, 4, 11, 2026, '#3'],
    ]), 'Detractors');
    const p = parseFile(req('FW44.xlsx', XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer));
    expect(p.candidate).toMatchObject({ kind: 'followup', headerIndex: 5, missing: [] });
    const f = p.build!.followups;
    expect(f).toHaveLength(2);
    expect(f.map((x) => [x.surveyId, x.surveyIdFrom, x.status, x.trackerStatus])).toEqual([
      ['1483000001', 'file', 'Documented', 'Resolved'],
      ['1483000002', 'file', 'Email only', 'Emailed SM - included ASMs'],
    ]);
    expect(f[0].smRootCause).toBe('Sales Explanation / Expectations');
    expect(f[0].dueDate).toBe('2026-12-04');
    expect(f[1].dueDate).toBeUndefined();
    expect(p.build!.report.dropped['Duplicate survey ID']).toBe(1);
  });
});

const survey = (id: string, date: string, fw: number, storeNo: string, ltr: number): SurveyRecord =>
  ({ id, source: 'tracker', fw, date, storeNo, region: 'R5', ltr, comment: 'text', sourceFile: 't' });
const fu = (o: Partial<FollowUpRecord>): FollowUpRecord =>
  ({ id: `fu-${Math.random()}`, date: '2026-12-01', fw: 44, score: 8, comment: '', storeNo: '1117', sm: '', insights: '', region: 'R5', status: 'Missing', sourceFile: 'f', ...o });

describe('linking follow-ups to surveys', () => {
  it('uses the Survey ID first, reports store/score typos, and falls back to week + store + score', () => {
    const a = survey('1001', '2026-11-09', 41, '1873', 8);
    const b = survey('1002', '2026-12-01', 44, '1120', 0);
    const fus = [
      fu({ surveyId: '1001', surveyIdFrom: 'file', fw: 41, date: '2026-11-09', storeNo: '1853', score: 8 }), // store typo
      fu({ storeNo: '1120', score: 0 }), // no Survey ID column
      fu({ surveyId: '9999', surveyIdFrom: 'file', storeNo: '2000', score: 3 }), // survey not loaded yet
    ];
    const stats = linkFollowups(fus, [b], new Map([[a.id, a]]));
    expect(stats).toMatchObject({ byId: 1, byMatch: 1, idNotLoaded: 1 });
    expect(stats.disagreements).toEqual([{ surveyId: '1001', date: '2026-11-09', rowStore: '1853', rowScore: 8, surveyStore: '1873', surveyScore: 8 }]);
    expect(fus.map((x) => [x.surveyId, x.surveyIdFrom])).toEqual([['1001', 'file'], ['1002', 'match'], ['9999', 'file']]);
  });
});

describe('detractors not on the Tracker yet', () => {
  const surveys = [
    survey('1001', '2026-12-01', 44, '0627', 3),
    survey('1002', '2026-12-02', 44, '1120', 9), // promoter: never listed
    survey('1003', '2026-11-20', 42, '1117', 7),
    survey('1004', '2026-12-03', 44, '1909', 0),
    { ...survey('medallia-abc', '2026-12-03', 44, '0033', 8), comment: 'Line one\nline\ttwo' },
  ];
  const fus = [fu({ surveyId: '1004', date: '2026-11-15' })];

  it('lists 0–8 surveys with no linked follow-up, newest first, within the range', () => {
    expect(notLogged(surveys, fus, '2026-11-28', '2026-12-04').map((s) => s.id)).toEqual(['medallia-abc', '1001']);
    expect(notLogged(surveys, fus, firstLoggedDate(fus)).map((s) => s.id)).toEqual(['medallia-abc', '1001', '1003']);
  });

  it('copies rows in the Detractors tab column order: LL, Store, Score, Comment, Survey ID', () => {
    const rows = notLogged(surveys, fus, '2026-11-28', '2026-12-04');
    expect(trackerPasteRows(rows, (s) => s.comment).split('\n')).toEqual([
      '12/3/2026\t33\t8\tLine one line two\t',
      '12/1/2026\t627\t3\ttext\t1001',
    ]);
  });
});
