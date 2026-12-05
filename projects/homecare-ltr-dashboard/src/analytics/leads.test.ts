import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { HomeCareDB } from '@/db/db';
import { DEFAULT_FY_START } from '@/lib/fiscal';
import { parseFile } from '@/ingest/parse';
import { commitParsed } from '@/ingest/commit';
import { DEFAULT_REDACTION_RULES } from '@/ingest/redact';
import { demoDataset } from '@/test/demoDataset';
import { pulseFacts, pulseDoc, plainText } from '@/writing/pulse';
import type { AppointmentRecord, LeadRecord } from '@/domain/types';
import { categoryText, dailyLeads, leadCategories, leadTotals, leadsPulse, topLeadAssociates } from './leads';

const book = (aoa: unknown[][]) => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Export'); return XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer; };
const req = (name: string, buffer: ArrayBuffer) => ({ fileId: name, name, buffer, fyStart: DEFAULT_FY_START, rules: DEFAULT_REDACTION_RULES, salt: 's', remembered: {}, today: '2026-12-05' });

// Made-up leads. FW44 = Sat Nov 28 – Fri Dec 4; FW43 = Nov 21 – 27.
const H = ['Appointment Date', 'Lead Create Date', 'Region', 'District', 'Store', 'Store Name', 'Associate ID', 'Appointment Type', 'Appointment ID', 'Job ID', 'Category', 'Sub Category', 'Sale Conversion', 'Eligibility', 'Contest Eligible', 'Converted Date', 'Converted Sales'];
const ROWS = [
  ['2026-11-21', '2026-11-21', 3, 892, 101, 'STORE A', '9001', 'REGULAR', '5001', 'SA1', 'HVAC', 'Repair', 1, 'Eligible', '', '2026-11-30', 5000],
  ['2026-11-22', '2026-11-22', 3, 892, 101, 'STORE A', '9001', 'REGULAR', '5002', 'SA2', 'Water Heaters', 'Water Heaters', 0, 'Ineligible', '', '', 0],
  ['2026-11-28', '2026-11-28', 3, 892, 101, 'STORE A', '9001', 'REGULAR', '5003', 'SA3', 'HVAC', 'Repair', 0, 'Ineligible', '', '', 0],
  ['2026-11-28', '2026-11-28', 3, 892, 101, 'STORE A', '9001', 'REGULAR', '5003', 'SA3', 'Water Heaters', 'Water Heaters', 0, 'Ineligible', '', '', 0],
  ['2026-12-03', '2026-12-03', 15, 1257, 102, 'STORE B', '9002', 'ASSESSMENT', '5004', 'SA4', 'HVAC', 'Repair', 0, 'Eligible', 'Eligible', '', 0],
  ['2026-12-04', '2026-12-04', 15, 1257, 102, 'STORE B', '9002', 'REGULAR', '5005', 'SA5', 'Fencing', 'Fencing', 0, 'Ineligible', '', '', 0],
  [null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null],
  ['Applied filters:\nFiscal_Year is not 2025'],
];

describe('leads export import (made-up rows)', () => {
  it('is recognised as leads, one record per row, dated by Lead Create Date', () => {
    const p = parseFile(req('leads.xlsx', book([H, ...ROWS])));
    expect(p.error).toBeUndefined();
    expect(p.candidate).toMatchObject({ kind: 'leads', missing: [] });
    const b = p.build!;
    expect(b.leads).toHaveLength(6);
    expect(b.report.dropped).toEqual({});
    expect(new Set(b.leads!.map((l) => l.id)).size).toBe(6); // two leads on one appointment stay separate
    expect(b.leads![0]).toMatchObject({ date: '2026-11-21', fw: 43, storeNo: '0101', region: 'R3', district: '892', appointmentId: '5001', category: 'HVAC', converted: true, convertedDate: '2026-11-30', sales: 5000 });
    expect(b.leadsThrough).toBe('2026-12-04');
    expect(b.report.info!.join(' ')).toMatch(/6 lead\(s\) from 2 stores; 1 converted \(17%\) for \$5,000/);
  });

  it('a re-import replaces the stored leads instead of adding to them', async () => {
    const db = new HomeCareDB('leads-commit');
    const p = parseFile(req('leads.xlsx', book([H, ...ROWS])));
    await commitParsed(p, { database: db });
    await commitParsed(parseFile(req('leads.xlsx', book([H, ...ROWS.slice(0, 2)]))), { database: db });
    expect(await db.leads.count()).toBe(2);
    expect((await db.kv.get('leadsThrough'))?.value).toBe('2026-12-04');
  }, 60_000);

  it('a lead-category summary is still refused (it has no dates)', () => {
    const p = parseFile(req('HC_Lead_Category.xlsx', book([['Category', 'Sub Category', 'Lead Count', 'Leads Converted', 'Conversion Rate %'], ['HVAC', 'Repair', 10, 2, 0.2]])));
    expect(p.error).toMatch(/Lead category summary/);
  });
});

describe('leads analytics', () => {
  const leads = parseFile(req('leads.xlsx', book([H, ...ROWS]))).build!.leads!;

  it('daily series fills days with no leads with 0', () => {
    const d = dailyLeads(leads, '2026-12-04', 7);
    expect(d.map((x) => x.leads)).toEqual([2, 0, 0, 0, 0, 1, 1]);
    expect(d[0].date).toBe('2026-11-28');
  });

  it('pulse: yesterday, week to date, same point last week, fiscal year to date', () => {
    const p = leadsPulse(leads, '2026-12-04', '2026-12-04', '2026-12-04')!;
    expect(p).toMatchObject({ fw: 44, days: 7, stale: false });
    expect(p.period).toMatchObject({ leads: 1, from: '2026-12-04' });
    expect(p.wtd.leads).toBe(4);
    expect(p.samePointLastWeek!.leads).toBe(2);
    expect(p.priorWeekFull!.leads).toBe(2);
    expect(p.fytd).toEqual({ leads: 6, converted: 1, sales: 5000 });
    expect(categoryText(p.wtd.byCategory)).toBe('HVAC 2, Fencing 1, Water Heaters 1');
    // a weekend period (Sat + Sun) counts both days
    expect(leadsPulse(leads, '2026-11-28', '2026-11-29', '2026-12-04')!.period!.leads).toBe(2);
  });

  it('pulse: an export older than the period gives no period count instead of a false 0', () => {
    const p = leadsPulse(leads, '2026-12-05', '2026-12-05', '2026-12-04')!;
    expect(p.stale).toBe(true);
    expect(p.period).toBeNull();
  });

  it('categories, totals and associates (named through the appointment file)', () => {
    expect(leadCategories(leads).map((c) => [c.category, c.leads, c.converted])).toEqual([['HVAC', 3, 1], ['Water Heaters', 2, 0], ['Fencing', 1, 0]]);
    expect(leadTotals(leads)).toEqual({ leads: 6, converted: 1, sales: 5000 });
    const appts = new Map<string, AppointmentRecord>([['5003', { id: '5003', associate: 'Pat Example', sourceFile: 't' }], ['5004', { id: '5004', associate: 'Sam Sample', sourceFile: 't' }]]);
    expect(topLeadAssociates(leads, appts)).toEqual([{ name: 'Pat Example', storeNo: '0101', leads: 2, converted: 0 }, { name: 'Sam Sample', storeNo: '0102', leads: 1, converted: 0 }]);
  });
});

describe('leads in the Daily Pulse (demo data)', () => {
  it('Monday’s pulse names the weekend’s leads and the week so far', () => {
    const ds = demoDataset();
    const f = pulseFacts(ds, '2026-11-09');
    expect(f.leads).not.toBeNull();
    const weekend = ds.leads.filter((l: LeadRecord) => l.date >= '2026-11-07' && l.date <= '2026-11-08').length;
    expect(f.leads!.period!.leads).toBe(weekend);
    const text = plainText(pulseDoc(f).text);
    expect(text).toMatch(weekend ? /RedVest Associates created \d+ leads? over the weekend/ : /No new leads over the weekend/);
  });

  it('no leads loaded: no leads card and no leads line', () => {
    const ds = { ...demoDataset(), leads: [] };
    const f = pulseFacts(ds, '2026-11-09');
    expect(f.leads).toBeNull();
    expect(plainText(pulseDoc(f).text)).not.toMatch(/\bleads?\b/i);
  });
});
