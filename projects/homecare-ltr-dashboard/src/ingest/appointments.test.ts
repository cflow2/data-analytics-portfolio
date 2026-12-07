import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { HomeCareDB } from '@/db/db';
import { DEFAULT_FY_START } from '@/lib/fiscal';
import { demoFiles } from '@/demo/files';
import { generateDemoData } from '@/demo/generate';
import { geoMatch, ltrSurveys } from '@/analytics/ltr';
import { dailySubs, subsPulse } from '@/analytics/subscriptions';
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
  it('the dashboard export: Associate Name is the associate, Assigned Associate is the ID, Appointment Contact is the customer', () => {
    const p = parseFile(req('Appointments_Dec.xlsx', book([
      ['Appointment Date', 'Fiscal Week', 'Store', 'Appointment ID', 'Appointment Type', 'Scheduling Status', 'Job ID', 'IIQ Status', 'Assigned Associate', 'Associate Name', 'Appointment Contact', 'Contact Phone'],
      ['2026-11-10', 'FW41', 2702, '900000000000000001', 'REGULAR', 'COMPLETE', 'SA000000000000001', 'CLOSED', 5300001, 'Pat Example', 'Avery Sample', '555-555-0101'],
      ['2026-11-11', 'FW41', 2702, '900000000000000002', 'REGULAR', 'CANCELED', '', '', '', '', '', ''],
    ])));
    expect(p.candidate).toMatchObject({ kind: 'appointments', missing: [] });
    const [a, b] = p.build!.appointments!;
    expect(a).toMatchObject({ associate: 'Pat Example', associateId: '5300001', customerName: 'Avery Sample', jobId: 'SA000000000000001' });
    expect(b.associate).toBe('');
  });
  it('a number in the Associate column is an ID, never a name', () => {
    const p = parseFile(req('Appointments_Dec.xlsx', book([
      ['Appointment ID', 'Associate'],
      ['900000000000000003', 5300002],
    ])));
    expect(p.build!.appointments![0]).toMatchObject({ associate: '', associateId: '5300002' });
    expect(p.build!.report.warnings.join(' ')).toMatch(/Associate Name/);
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

describe('raw subscription transactions (made-up rows)', () => {
  const H = ['Fiscal Week', 'Fiscal Year', 'Store Set', 'Store', 'Channel', 'TNS_TYP_CD', 'BUS_DT', 'ITM_DES_TXT', 'Subscription Revenue', 'Subscriptions'];
  const rows = [
    ['FW43', 2026, 'Set A', 101, 'Online', 'SALE', '2026-11-26', 'HomeCare+ Subscription', 99, 1],
    ['FW43', 2026, 'Set A', 101, 'Store', 'SALE', '2026-11-27', 'HomeCare+ Subscription', 99, 1],
    ['FW44', 2026, 'Set A', 101, 'Online', 'SALE', '2026-11-28', 'HomeCare+ Subscription', 89.1, 1],
    ['FW44', 2026, 'Set B', 102, 'Store', 'SALE', '2026-11-28', 'HomeCare+ Subscription', 99, 1],
    ['FW44', 2026, 'Set A', 101, 'Online', 'RETURN', '2026-11-29', 'HomeCare+ Subscription', -99, -1],
    ['FW44', 2026, 'Set B', 102, 'Online', 'SALE', '2026-11-29', 'HomeCare+ Subscription', 99, 1],
    ['FW44', 2026, 'Set B', 102, 'Online', 'SALE', '2026-11-29', 'Some Other Item', 10, 1],
    ['Applied filters:\nfiscal_year is not 2025'],
  ];

  it('totals sales by store and business day, and builds a snapshot per day', async () => {
    const p = parseFile(req('raw_transactions.xlsx', book([H, ...rows])));
    expect(p.candidate).toMatchObject({ kind: 'transactions', missing: [] });
    const b = p.build!;
    expect(b.report.rowsKept).toBe(6);
    expect(b.report.dropped).toEqual({ 'Not a HomeCare+ item': 1 });
    const day = (id: string) => b.subscriptionDays!.find((d) => d.id === id);
    expect(day('2026-11-27:0101')).toMatchObject({ fw: 43, net: 1, sales: 1, returns: 0, instore: 1 });
    expect(day('2026-11-29:0101')).toMatchObject({ fw: 44, net: -1, sales: 0, returns: 1, instore: 0 });
    const wk = (id: string) => b.subscriptionWeeks!.find((w) => w.id === id);
    expect(wk('2026:43:0101')).toMatchObject({ subs: 2, instore: 1, online: 1, revenue: 198 });
    expect(wk('2026:44:0102')).toMatchObject({ subs: 2, instore: 1, online: 1 });
    const snap = b.subscriptionSnapshots!.find((s) => s.through === '2026-11-29')!;
    expect(snap).toMatchObject({ id: 'tx:2026-11-29', fw: 44, cur: { '0101': [0, 0], '0102': [2, 1] }, prior: { '0101': [2, 1] } });
    // “Yesterday” on the Daily Pulse comes from the day-over-day difference, with no subscription export loaded
    const pulse = subsPulse(b.subscriptionSnapshots!, b.subscriptionWeeks!, '2026-11-29', '2026-11-29');
    expect(pulse!.period).toMatchObject({ subs: 0, instore: 0 });
    expect(pulse!.wtd.subs).toBe(2);
    expect(pulse!.priorWeekFull.subs).toBe(2);
    expect(pulse!.fyTotal).toBe(4);
    const sat = subsPulse(b.subscriptionSnapshots!, b.subscriptionWeeks!, '2026-11-28', '2026-11-28');
    expect(sat!.period).toMatchObject({ subs: 2, instore: 1 });
  });

  it('merges into stored store-weeks: keeps appointments and geography, never wipes the year', async () => {
    const db = new HomeCareDB('tx-commit');
    const base = { fy: 2026, storeSet: 'Set A', division: 'NORTH', region: 'R1', district: '11', storeName: 'Store 101', online: 0, revenue: 0, regular: 0, assessments: 0, followUps: 0, exceptions: 0, followUpRequired: 0, sourceFile: 'subs' };
    await db.subscriptionWeeks.bulkPut([
      { ...base, id: '2026:43:0101', fw: 43, storeNo: '0101', subs: 5, instore: 0, appts: 7 },
      { ...base, id: '2026:30:999', fw: 30, storeNo: '999', subs: 3, instore: 1, appts: 2 },
    ]);
    const p = parseFile(req('raw_transactions.xlsx', book([H, ...rows])));
    await commitParsed(p, { database: db });
    await commitParsed(p, { database: db });
    expect(await db.subscriptionWeeks.get('2026:43:0101')).toMatchObject({ subs: 2, instore: 1, appts: 7, region: 'R1' });
    expect(await db.subscriptionWeeks.get('2026:44:0101')).toMatchObject({ subs: 0, region: 'R1', storeName: 'Store 101', appts: 0 });
    expect(await db.subscriptionWeeks.get('2026:30:999')).toMatchObject({ subs: 3, appts: 2 });
    expect(await db.subscriptionDays.count()).toBe(6);
    expect((await db.subscriptionSnapshots.toArray()).every((s) => s.id.startsWith('tx:'))).toBe(true);
  }, 60_000);

  it('daily series: net, sold and returned per day, filtered by store', () => {
    const b = parseFile(req('raw_transactions.xlsx', book([H, ...rows]))).build!;
    expect(dailySubs(b.subscriptionDays!).map((d) => [d.date, d.net, d.returns])).toEqual([['2026-11-26', 1, 0], ['2026-11-27', 1, 0], ['2026-11-28', 2, 0], ['2026-11-29', 0, 1]]);
    expect(dailySubs(b.subscriptionDays!, (no) => no === '0102').map((d) => d.net)).toEqual([1, 1]);
    expect(dailySubs(b.subscriptionDays!, undefined, 2).map((d) => d.date)).toEqual(['2026-11-28', '2026-11-29']);
  });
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
    expect(msg('HC_Leads.xlsx', [['Appointment Date', 'Lead Create Date', 'Region', 'District', 'Store', 'Store Name', 'Category', 'Sale Conversion', 'Converted Sales'], ['2026-11-21', '2026-11-21', 4, 842, 2312, 'X', 'HVAC', 0, 0]])).toBe(''); // leads are imported now (see leads.test.ts)
    expect(msg('HC_Lead_Category.xlsx', [['Category', 'Sub Category', 'Lead Count', 'Leads Converted', 'Conversion Rate %'], ['HVAC', 'Repair', 10, 2, 0.2]])).toMatch(/Lead category summary/);
    expect(msg('cap.xlsx', [['Stores At Risk', 'Utilization', 'Rank'], [489, 1, 1]])).toMatch(/Capacity/);
    expect(msg('data - 2026-11-30T130827.958.xlsx', [['Weeks Out', 2, 4], ['Store', 'Utilization', 'Utilization'], [3617, 0.05, 0.03]])).toMatch(/Capacity/);
    expect(msg('data - x.xlsx', [['Applied filters:\nFiscal_Year is not 2025', ''], ['', ''], ['CapacityStatus', 'Capacity Count'], ['Available', 179]])).toMatch(/Capacity summary/);
    expect(msg('data - y.xlsx', [['Applied filters:\nFiscal_Year is not 2025', ''], ['', ''], ['Appointment Type', 'Scheduled Appointments by Type'], ['Regular', 100]])).toMatch(/Scheduled appointments by type/);
    expect(msg('data - z.xlsx', [['Applied filters:\nFiscal_Year'], [''], ['is_confirmed']])).toMatch(/empty/);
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
