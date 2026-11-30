import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { HomeCareDB } from '@/db/db';
import { DEFAULT_FY_START } from '@/lib/fiscal';
import { demoFiles } from '@/demo/files';
import { generateDemoData } from '@/demo/generate';
import { geoMatch, ltrSurveys } from '@/analytics/ltr';
import { parseFile } from './parse';
import { commitParsed } from './commit';
import { DEFAULT_REDACTION_RULES } from './redact';
import type { ParseRequest } from './types';

const req = (name: string, buffer: ArrayBuffer, extra: Partial<ParseRequest> = {}): ParseRequest => ({
  fileId: name, name, buffer, fyStart: DEFAULT_FY_START, rules: DEFAULT_REDACTION_RULES, salt: 's', remembered: {}, ...extra,
});
const book = (aoa: unknown[][]) => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Sheet1'); return XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer; };

describe('appointment file → associate', () => {
  it('detects common header names and keeps the first associate for a repeated ID', () => {
    const p = parseFile(req('Appointments_Nov.xlsx', book([
      ['Appt ID', 'Job #', 'Technician Name', 'Store', 'Service Date'],
      ['123456789012345678', 'J1', 'Pat Example', '2702 - LOWE\'S OF SOMEWHERE', '11/10/2026'],
      [' 123456789012345678 ', 'J1', 'Sam Other', 2702, '11/10/2026'],
      ['223456789012345678', 'J2', 'Sam Other', 2702, '11/11/2026'],
      ['', 'J3', 'Nobody', 2702, '11/11/2026'],
    ])));
    expect(p.candidate).toMatchObject({ kind: 'appointments', missing: [] });
    const a = p.build!.appointments!;
    expect(a.map((x) => [x.id, x.associate, x.storeNo, x.fw])).toEqual([['123456789012345678', 'Pat Example', '2702', 41], ['223456789012345678', 'Sam Other', '2702', 41]]);
    expect(p.build!.report.warnings.join(' ')).toMatch(/more than one associate/);
    expect(p.build!.report.dropped['No Appointment ID']).toBe(1);
  });
  it('reads customer name (full or first + last), phone and Job ID for the SM email', () => {
    const p = parseFile(req('Appointments_Nov.xlsx', book([
      ['Appointment ID', 'Associate', 'Job ID', 'First Name', 'Last Name', 'Phone Number'],
      ['1', 'Pat Example', 'SA000000000009', 'Avery', 'Sample', '555.555.0109'],
      ['2', 'Pat Example', '', '', '', ''],
    ])));
    const [a, b] = p.build!.appointments!;
    expect(a).toMatchObject({ customerName: 'Avery Sample', customerPhone: '555-555-0109', jobId: 'SA000000000009' });
    expect(b.customerName).toBeUndefined();
    expect(b.customerPhone).toBeUndefined();
  });
  it('Medallia “Project number” becomes the survey Job ID', () => {
    const p = parseFile(req('Responses_Export.xlsx', book([
      ['Date Only', 'Likelihood to Recommend', 'Store #', 'Project number', 'Customer Name'],
      ['11/10/2026', 4, 2702, 'SA000000000007', 'DEMO Riley Example'],
    ])));
    expect(p.candidate?.kind).toBe('medallia-responses');
    expect(p.build!.surveys![0]).toMatchObject({ jobId: 'SA000000000007', customerName: 'DEMO Riley Example' });
  });
  it('a file with other names opens the mapping dialog', () => {
    const p = parseFile(req('Appointments.xlsx', book([['Appointment ID', 'Crew Lead'], ['1', 'A']])));
    expect(p.candidate?.kind).toBe('appointments');
    expect(p.candidate?.missing).toEqual(['associate']);
    const again = parseFile(req('Appointments.xlsx', book([['Appointment ID', 'Crew Lead'], ['1', 'A']]), { remembered: { appointments: { associate: 'crew lead' } } }));
    expect(again.build!.appointments).toHaveLength(1);
  });
  it('links Tracker surveys to associates on import and reports the match rate', async () => {
    const db = new HomeCareDB('appt-test');
    const files = demoFiles(generateDemoData());
    for (const re of [/Tracker/, /Appointments/]) {
      const f = files.find((x) => re.test(x.name))!;
      const r = await commitParsed(parseFile(req(f.name, f.data)), { database: db });
      if (re.source === 'Appointments') expect(r.associateLinks!.linked).toBeGreaterThan(400);
    }
    expect(await db.appointments.count()).toBeGreaterThan(400);
  }, 60_000);
});

describe('division and associate filters', () => {
  const d = generateDemoData();
  const stores = new Map(d.stores.map((s) => [s.storeNo, s]));
  const assoc = new Map(d.appointments.map((a) => [a.id, a.associate]));
  const surveys = d.surveys.map((s) => ({ ...s, source: 'demo' as const, associate: assoc.get(s.appointmentId!) }));
  it('division uses the region config when the survey has no Lowe’s Division', () => {
    const west = ltrSurveys(surveys, { division: 'WEST', region: null, district: null, store: null }, stores);
    expect(new Set(west.map((s) => s.region))).toEqual(new Set(['R5', 'R8', 'R12', 'R14']));
    expect(geoMatch({ ...surveys[0], region: 'R5', division: 'NORTH' }, { division: 'NORTH', region: null, district: null, store: null }, stores)).toBe(true);
  });
  it('associate narrows to that associate’s surveys', () => {
    const name = surveys.find((s) => s.associate)!.associate!;
    const mine = ltrSurveys(surveys, { region: null, district: null, store: null, associate: name }, stores);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((s) => s.associate === name)).toBe(true);
    expect(new Set(mine.map((s) => s.storeNo)).size).toBe(1);
  });
});

describe('subscription export', () => {
  it('demo export parses: store × week, filter note skipped, snapshot through the day before the export', async () => {
    const d = generateDemoData();
    const f = demoFiles(d).find((x) => /^data - /.test(x.name))!;
    const p = parseFile(req(f.name, f.data));
    expect(p.candidate).toMatchObject({ kind: 'subscriptions', missing: [] });
    const b = p.build!;
    expect(b.subscriptionWeeks!.length).toBe(d.subscriptionWeeks.length);
    expect(b.report.dropped).toEqual({});
    expect(b.subscriptionSnapshot).toMatchObject({ through: '2026-11-08', fw: 41, id: '2026-11-09T10:15:00' });
    const last = d.subscriptionSnapshots.find((s) => s.through === '2026-11-08')!;
    const total = (m: Record<string, [number, number]>) => Object.values(m).reduce((a, v) => a + v[0], 0);
    expect(total(b.subscriptionSnapshot!.cur)).toBe(total(last.cur));
    expect(total(b.subscriptionSnapshot!.prior)).toBe(total(last.prior));
    const db = new HomeCareDB('subs-commit');
    await commitParsed(p, { database: db });
    await commitParsed(p, { database: db });
    expect(await db.subscriptionWeeks.count()).toBe(d.subscriptionWeeks.length);
    expect(await db.subscriptionSnapshots.count()).toBe(1);
  }, 60_000);
});

describe('appointment-level export and files the app does not use', () => {
  it('reads status, field status, slot, confirmed, reason (HTML entities decoded), services and the contact', async () => {
    const { parseFile: pf } = await import('./parse');
    const p = pf(req('HCAppointments.xlsx', book([
      ['Appointment Date', 'Fiscal Week', 'Store', 'Appointment ID', 'Appointment Type', 'Slot Time', 'Confirmed', 'Scheduling Status', 'Reason', 'Job ID', 'IIQ Status', 'Assigned Associate', 'Associate Name', 'Appointment Contact', 'Contact Phone', 'Air Filter', 'Dryer Vent', 'Water Heater'],
      ['2026-11-21', 'FW43', 101, '1001', 'REGULAR', 'AM', 1, 'COMPLETE', '', 'SA1', 'COMPLETED_WITH_FOLLOW_UP_NEEDED', 1, 'Pat Example', 'DEMO Avery Sample', '5555550101', 1, 0, 1],
      ['2026-11-22', 'FW43', 101, '1002', 'REGULAR', 'PM', 0, 'CANCELED', 'Can&amp;#39;t make appointment', '', '', 0, '', '', '', 0, 1, 0],
      ['Applied filters: slot_time is AM or PM'],
    ])));
    expect(p.candidate?.kind).toBe('appointments');
    const [a, b] = p.build!.appointments!;
    expect(a).toMatchObject({ associate: 'Pat Example', customerName: 'DEMO Avery Sample', customerPhone: '555-555-0101', status: 'COMPLETE', fieldStatus: 'COMPLETED_WITH_FOLLOW_UP_NEEDED', slot: 'AM', confirmed: true, services: ['Air Filter', 'Water Heater'] });
    expect(b).toMatchObject({ associate: '', status: 'CANCELED', confirmed: false, reason: 'Can\'t make appointment', services: ['Dryer Vent'] });
    expect(p.build!.report.info!.join(' ')).toMatch(/1 complete, 0 scheduled, 1 cancelled \(0 auto-cancelled by the system\)\. 1 completed with follow-up needed/);
  });

  it('names exports it does not use instead of half-importing them', async () => {
    const { parseFile: pf } = await import('./parse');
    const msg = (name: string, aoa: unknown[][]) => pf(req(name, book(aoa))).error ?? '';
    expect(msg('HC_Leads.xlsx', [['Appointment Date', 'Lead Create Date', 'Region', 'District', 'Store', 'Store Name', 'Category', 'Sale Conversion', 'Converted Sales'], ['2026-11-21', '2026-11-21', 4, 842, 2312, 'X', 'HVAC', 0, 0]])).toMatch(/leads export: not used/);
    expect(msg('HC_Lead_Category.xlsx', [['Category', 'Sub Category', 'Lead Count', 'Leads Converted', 'Conversion Rate %'], ['HVAC', 'Repair', 10, 2, 0.2]])).toMatch(/Lead category summary/);
    expect(msg('cap.xlsx', [['Stores At Risk', 'Utilization', 'Rank'], [489, 1, 1]])).toMatch(/Capacity/);
    expect(msg('data - 2026-11-30T130827.958.xlsx', [['Weeks Out', 2, 4], ['Store', 'Utilization', 'Utilization'], [3617, 0.05, 0.03]])).toMatch(/Capacity/);
    expect(msg('data - x.xlsx', [['Applied filters:\nFiscal_Year is not 2025', ''], ['', ''], ['CapacityStatus', 'Capacity Count'], ['Available', 179]])).toMatch(/Capacity summary/);
    expect(msg('data - y.xlsx', [['Applied filters:\nFiscal_Year is not 2025', ''], ['', ''], ['Appointment Type', 'Scheduled Appointments by Type'], ['Regular', 100]])).toMatch(/Scheduled appointments by type/);
    expect(msg('data - z.xlsx', [['Applied filters:\nFiscal_Year'], [''], ['is_confirmed']])).toMatch(/empty/);
    expect(msg('Raw.xlsx', [['Fiscal Week', 'Store', 'Channel', 'ITM_DES_TXT', 'Subscription Revenue', 'Subscriptions'], ['FW44', 757, 'Online', 'HomeCare+ Subscription', 99, 1]])).toMatch(/Raw subscription transactions/);
    expect(msg('ExpressReport - 1.xlsx', [['Title', 'Recent Customer Experience Comments'], ['Response date (Pacific Time)', 'Store', 'Comment', 'Score']])).toMatch(/Express Report/);
  });

  it('Medallia Responses export with “Response date (Pacific Time)” is recognised', async () => {
    const { parseFile: pf } = await import('./parse');
    const p = pf(req('lowes_Responses_Export_11_30_2026_1.xlsx', book([['Survey Export'], [], ['Surveyid for internal use (e.g. RI link)', 'Survey Program', "Lowe's Division", "Lowe's Region", 'Store', 'Response date (Pacific Time)', 'Project number', 'Appointment ID', 'Likelihood to Recommend'],
      ['1', 'MyLowe’s Rewards HomeCare+', 'SOUTH', 'Region 03', "1807 - LOWE'S OF X, GA", '2026-11-30 09:14:50', 'SA1', '9001', 9]])));
    expect(p.candidate).toMatchObject({ kind: 'medallia-responses', missing: [] });
    expect(p.build!.surveys![0]).toMatchObject({ date: '2026-11-30', ltr: 9, jobId: 'SA1', storeNo: '1807' });
  });
});

describe('a Tracker saved as CSV', () => {
  it('is read as follow-ups and says the .xlsx is needed for LTR', async () => {
    const { parseFile: pf } = await import('./parse');
    const csv = 'LL,Score,Comment,Store,SM,Insights,Region,FW,FQ,FP\n11/22/26,7,no comment,2440,DEMO SM Avery,emailed SM,5,43,4,10\n';
    const p = pf(req('LTR Tracker1130.xlsx.csv', new TextEncoder().encode(csv).buffer as ArrayBuffer));
    expect(p.candidate?.kind).toBe('followup');
    expect(p.build!.report.warnings.join(' ')).toMatch(/named like the LTR Tracker.*Medallia Responses export or the original LTR_Tracker \.xlsx/);
  });
});
