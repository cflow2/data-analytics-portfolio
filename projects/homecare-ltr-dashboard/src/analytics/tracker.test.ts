import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { HomeCareDB } from '@/db/db';
import { DEFAULT_FY_START } from '@/lib/fiscal';
import { parseFile, intakeNotes } from '@/ingest/parse';
import { commitParsed } from '@/ingest/commit';
import { DEFAULT_REDACTION_RULES } from '@/ingest/redact';
import { normalizeMarket } from '@/domain/geo';
import { addBusinessDays, followUpDue, TRACKER_COLUMNS, type TrackerCase } from '@/domain/tracker';
import type { FollowUpRecord, SurveyRecord } from '@/domain/types';
import { detractorRows } from './detractors';
import {
  caseState, caseStatus, daysOpen, editCase, guardFormula, inbox, logSurvey, mergeFromTracker, overlayFollowups, resolveConflict, smRoster,
  trackerKpis, trackerRows, trackerTsv, TRACKER_HEADER,
} from './tracker';

// All names, stores and comments below are made up.
const NOW = '2026-12-05T10:00:00.000Z';
const survey = (id: string, date: string, ltr: number, storeNo = '0101', comment = 'Made-up comment'): SurveyRecord =>
  ({ id, source: 'medallia', fw: 44, date, storeNo, region: 'R3', ltr, comment, sourceFile: 'test' }) as SurveyRecord;
const fu = (surveyId: string, over: Partial<FollowUpRecord> = {}): FollowUpRecord => ({
  id: `fu-${surveyId}`, surveyId, surveyIdFrom: 'file', date: '2026-12-01', fw: 44, score: 5, comment: 'Made-up comment', storeNo: '0101', sm: 'Pat Example',
  insights: '', region: 'R3', status: 'Missing', sourceFile: 'LTR_Tracker_test.xlsx', ...over,
});
const roster = smRoster([{ storeNo: '0101', sm: 'Pat Example', email: 'pat@example.com' }], [], []);

describe('Follow-up Due: survey date + 2 business days', () => {
  it('skips Saturday and Sunday', () => {
    expect(followUpDue('2026-12-02')).toBe('2026-12-04'); // Wed → Fri
    expect(followUpDue('2026-12-03')).toBe('2026-12-07'); // Thu → Mon
    expect(followUpDue('2026-12-04')).toBe('2026-12-08'); // Fri → Tue
    expect(followUpDue('2026-12-05')).toBe('2026-12-08'); // Sat → Tue
    expect(addBusinessDays('2026-12-04', 1)).toBe('2026-12-07');
  });

  it('replaces the 48-hour rule for detractors without a tracker case', () => {
    const s = survey('9001', '2026-12-03', 4); // due Mon 12/7
    const rows = (today: string) => detractorRows([s], [], new Map(), new Map(), today);
    expect(rows('2026-12-05')[0]).toMatchObject({ overdue: false, dueDate: '2026-12-07' }); // 48 hours have passed, but it's not due yet
    expect(rows('2026-12-07')[0].overdue).toBe(false);
    expect(rows('2026-12-08')[0].overdue).toBe(true);
  });
});

describe('logging and editing', () => {
  it('inbox lists 0–8 surveys with no case, newest first', () => {
    const ss = [survey('1', '2026-12-01', 5), survey('2', '2026-12-03', 8), survey('3', '2026-12-02', 9), survey('4', '2026-12-02', 0)];
    expect(inbox(ss, new Set(['4'])).map((s) => s.id)).toEqual(['2', '1']);
  });

  it('a logged case takes the SM from the roster and the due date from the business-day rule', () => {
    const c = logSurvey(survey('9001', '2026-12-03', 4), roster, 'Work laptop', NOW);
    expect(c).toMatchObject({ id: '9001', ll: '2026-12-03', sm: 'Pat Example', smEmail: 'pat@example.com', dueDate: '2026-12-07', status: '', contactedOn: '', createdBy: 'Work laptop' });
    expect(c.stamps.sm).toEqual({ at: NOW, by: 'Work laptop' });
    expect(caseState(c, '2026-12-07')).toBe('open');
    expect(caseState(c, '2026-12-08')).toBe('overdue');
    expect(daysOpen(c, '2026-12-08')).toBe(5);
  });

  it('every edit records who and when; Contacted On documents the case and stops it being overdue', () => {
    const c = logSurvey(survey('9001', '2026-12-03', 4), roster, 'Work laptop', NOW);
    const e = editCase(c, 'contactedOn', '2026-12-08', 'Home PC', '2026-12-08T15:00:00Z');
    expect(e.stamps.contactedOn).toEqual({ at: '2026-12-08T15:00:00Z', by: 'Home PC' });
    expect(e.status).toBe('SM Contacted Customer');
    expect(caseStatus(e)).toBe('Documented');
    expect(caseState(e, '2026-12-20')).toBe('contacted');
    expect(daysOpen(e, '2026-12-20')).toBeNull();
    expect(editCase(e, 'contactedOn', '2026-12-08', 'x', 'y')).toBe(e); // unchanged value: no new stamp
    // "Unable to Reach" stays Email only
    expect(caseStatus({ status: 'Unable to Reach - Closed', insights: '', contactedOn: '' })).not.toBe('Documented');
    expect(caseStatus({ status: 'Resolved', insights: '', contactedOn: '' })).toBe('Documented');
  });

  it('KPIs: open, overdue, not logged, contacted % and median days to contact', () => {
    const a = editCase(logSurvey(survey('1', '2026-12-01', 4), roster, 'd', NOW), 'contactedOn', '2026-12-03', 'd', NOW);
    const b = logSurvey(survey('2', '2026-12-01', 6), roster, 'd', NOW); // due 12/3
    const c = logSurvey(survey('3', '2026-12-04', 7), roster, 'd', NOW); // due 12/8
    expect(trackerKpis([a, b, c], 2, '2026-12-05')).toEqual({ cases: 3, open: 2, overdue: 1, notLogged: 2, contactedPct: 100 / 3, medianDaysToContact: 2, timed: 1 });
  });

  it('cases replace imported follow-up rows for the same survey, so every screen uses them', () => {
    const c = editCase(logSurvey(survey('9001', '2026-12-01', 4), roster, 'd', NOW), 'contactedOn', '2026-12-02', 'd', NOW);
    const out = overlayFollowups([fu('9001'), fu('9002')], [c]);
    expect(out).toHaveLength(2);
    expect(out.find((f) => f.surveyId === '9001')).toMatchObject({ status: 'Documented', contactedOn: '2026-12-02', sourceFile: 'Detractor Tracker (app)' });
  });
});

describe('merge with a re-imported LTR Tracker (newest edit wins per field)', () => {
  const seeded = () => {
    const m = mergeFromTracker(new Map(), [fu('9001', { trackerStatus: 'Pending SM Response' })], 'LTR_Tracker_1.xlsx', NOW);
    return m.cases[0];
  };

  it('seeds new cases keyed by Survey ID', () => {
    const m = mergeFromTracker(new Map(), [fu('9001', { trackerStatus: 'Pending SM Response' }), fu('', { surveyId: undefined })], 'LTR_Tracker_1.xlsx', NOW);
    expect(m).toMatchObject({ created: 1, unlinked: 1 });
    expect(m.cases[0]).toMatchObject({ id: '9001', sm: 'Pat Example', status: 'Pending SM Response', dueDate: followUpDue('2026-12-01'), syncedFrom: 'LTR_Tracker_1.xlsx' });
  });

  it('a field changed only in the file is taken; one changed only in the app is kept', () => {
    const c = editCase(seeded(), 'rootCause', 'Scheduling', 'Work laptop', '2026-12-05T11:00:00Z');
    const m = mergeFromTracker(new Map([[c.id, c]]), [fu('9001', { trackerStatus: 'Follow-up Sent' })], 'LTR_Tracker_2.xlsx', '2026-12-06T09:00:00Z');
    expect(m.updated).toBe(1);
    expect(m.conflicts).toBe(0);
    expect(m.cases[0]).toMatchObject({ status: 'Follow-up Sent', rootCause: 'Scheduling' });
    expect(m.cases[0].stamps.status?.by).toBe('Tracker import (LTR_Tracker_2.xlsx)');
  });

  it('a field changed in both is listed as a conflict until the person picks one', () => {
    const c = editCase(seeded(), 'status', 'Resolved', 'Work laptop', '2026-12-05T11:00:00Z');
    const m = mergeFromTracker(new Map([[c.id, c]]), [fu('9001', { trackerStatus: 'Follow-up Sent' })], 'LTR_Tracker_2.xlsx', '2026-12-06T09:00:00Z');
    expect(m.conflicts).toBe(1);
    const x = m.cases[0];
    expect(x.status).toBe('Resolved');
    expect(x.conflicts).toEqual([{ field: 'status', app: 'Resolved', file: 'Follow-up Sent', fileName: 'LTR_Tracker_2.xlsx', at: '2026-12-06T09:00:00Z' }]);
    const r = resolveConflict(x, 'status', 'file', 'Work laptop', NOW);
    expect(r.status).toBe('Follow-up Sent');
    expect(r.conflicts).toBeUndefined();
  });

  it('re-importing the same file changes nothing', () => {
    const c = seeded();
    const m = mergeFromTracker(new Map([[c.id, c]]), [fu('9001', { trackerStatus: 'Pending SM Response' })], 'LTR_Tracker_1.xlsx', NOW);
    expect(m).toMatchObject({ updated: 0, conflicts: 0, created: 0 });
  });
});

describe('export in the Tracker’s exact column order', () => {
  const c: TrackerCase = {
    ...logSurvey(survey('9001', '2026-12-03', 4, '0101', '=SUM(A1) was my bill'), roster, 'd', NOW),
    status: 'Follow-up Sent', rootCause: 'Scheduling', insights: 'Called the member.',
  };

  it('keeps the Detractors tab’s ten columns first, then the new ones', () => {
    expect(TRACKER_HEADER).toEqual(['LL', 'Score', 'Comment', 'Store', 'SM', 'Insights', 'Region', 'FW', 'FQ', 'FP', 'Survey ID', 'Status', 'Root Cause', 'Follow-up Due', 'Contacted On']);
    expect(TRACKER_COLUMNS.slice(0, 10)).toEqual(['LL', 'Score', 'Comment', 'Store', 'SM', 'Insights', 'Region', 'FW', 'FQ', 'FP']);
    const [row] = trackerRows([c]);
    expect(row).toHaveLength(TRACKER_HEADER.length);
    expect(row).toEqual([{ date: '2026-12-03' }, 4, '=SUM(A1) was my bill', 101, 'Pat Example', 'Called the member.', 3, 44, 4, 11, '9001', 'Follow-up Sent', 'Scheduling', { date: '2026-12-07' }, '']);
  });

  it('copy rows: tab-separated, M/D/YYYY dates, formula-like text kept as text', () => {
    const tsv = trackerTsv(trackerRows([c]));
    expect(tsv.split('\t')).toEqual(['12/3/2026', '4', "'=SUM(A1) was my bill", '101', 'Pat Example', 'Called the member.', '3', '44', '4', '11', '9001', 'Follow-up Sent', 'Scheduling', '12/7/2026', '']);
    expect(guardFormula('-5 stars')).toBe("'-5 stars");
    expect(guardFormula('Fine')).toBe('Fine');
  });
});

describe('intake clean-up (Medallia export, made-up rows)', () => {
  const H = ['Surveyid for internal use (e.g. RI link)', 'Survey Program', 'Response date (Pacific Time)', 'Store Number', "Lowe's Region", "Lowe's Market", 'Likelihood to Recommend', "Please provide any additional feedback about the MyLowe's Rewards HomeCare+ subscription"];
  const P = 'MyLowe’s Rewards HomeCare+';
  const rows = [
    ['7000001', P, '12/1/2026', 101, 'Region 3', 'Market 0892', 4, '=Not worth it'],
    ['7000002', P, '12/1/2026', 102, 'R3', 892, 10, 'Great'],
    ['7000001', P, '12/1/2026', 101, 'Region 3', 'Market 0892', 4, '=Not worth it'],
    ['7000003', P, '12/2/2026', 103, 3, 'MKT 77', 8, '-- slow'],
  ];
  const buf = () => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([H, ...rows]), 'Responses'); return XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer; };
  const req = (name: string, buffer: ArrayBuffer) => ({ fileId: name, name, buffer, fyStart: DEFAULT_FY_START, rules: DEFAULT_REDACTION_RULES, salt: 's', remembered: {}, today: '2026-12-05' });

  it('reads region and market text as numbers, drops duplicate Survey IDs, keeps formula-like comments as text, and says so', () => {
    const p = parseFile(req('lowes_Responses_Export_test.xlsx', buf()));
    expect(p.candidate?.kind).toBe('medallia-responses');
    const s = p.build!.surveys;
    expect(s.map((x) => [x.id, x.region, x.market])).toEqual([['7000001', 'R3', '892'], ['7000002', 'R3', '892'], ['7000003', 'R3', '77']]);
    expect(s[0].comment).toBe('=Not worth it');
    expect(p.build!.report.dropped['Duplicate survey ID in file']).toBe(1);
    expect(p.build!.report.info!.join(' ')).toContain('Intake clean-up: 1 region name(s) read as numbers (e.g. "Region 4" → R4); 2 market name(s) read as numbers; 1 duplicate Survey ID row(s) dropped; 2 comment(s) starting with = + - or @ kept as text.');
  });

  it('a clean file gets no clean-up line', () => {
    expect(intakeNotes({ region: 0, market: 0, dupes: 0, formula: 0 })).toBe('');
    expect(normalizeMarket('Market 0892')).toBe('892');
    expect(normalizeMarket('Southeast')).toBe('Southeast');
  });

  it('a follow-up file imported after the surveys seeds tracker cases, and a re-import merges', async () => {
    const db = new HomeCareDB('tracker-commit');
    await commitParsed(parseFile(req('lowes_Responses_Export_test.xlsx', buf())), { database: db });
    const fuBook = (status: string) => {
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
        ['LL', 'Score', 'Comment', 'Store', 'SM', 'Insights', 'Region', 'FW', 'Survey ID', 'Status'],
        ['12/1/2026', 4, 'Not worth it', 101, 'Pat Example', 'Email Sent to SM', 3, 44, '7000001', status],
      ]), 'Detractors');
      return XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
    };
    const r1 = await commitParsed(parseFile(req('FW44.xlsx', fuBook('Pending SM Response'))), { database: db });
    expect(r1.info!.join(' ')).toMatch(/Detractor Tracker: 1 new case/);
    expect(await db.trackerCases.get('7000001')).toMatchObject({ sm: 'Pat Example', status: 'Pending SM Response', dueDate: '2026-12-03' });
    const r2 = await commitParsed(parseFile(req('FW44.xlsx', fuBook('Follow-up Sent'))), { database: db });
    expect(r2.info!.join(' ')).toMatch(/0 new case\(s\), 1 updated/);
    expect((await db.trackerCases.get('7000001'))!.status).toBe('Follow-up Sent');
  }, 60_000);
});
