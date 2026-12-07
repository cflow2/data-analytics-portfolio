/**
 * Pure parsing pipeline (runs inside the Web Worker; also called directly by tests).
 * workbook bytes → sheets → detected kind/header row → canonical records (redacted) + validation report.
 */
import * as XLSX from 'xlsx';
import Papa from 'papaparse';
import { fiscalMonth, fiscalQuarter, fiscalWeek, fiscalWeekInYear, weekEnd, weekStart } from '@/lib/fiscal';
import { expectedScore100 } from '@/lib/ltr';
import { normalizeMarket, normalizeRegion, normalizeStoreNo, parseStoreName } from '@/domain/geo';
import { ATTRIBUTES } from '@/domain/attributes';
import type {
  AppointmentRecord, AttributeKey, AttributeWeekly, FollowUpRecord, LeadRecord, MedalliaTopic, SubscriptionDay, SubscriptionSnapshot, SubscriptionWeek, OriginalText, StoreRecord, SurveyRecord, SurveySource,
} from '@/domain/types';
import { addDays, diffDays, monthDay, todayISO, weekday, type ISODate } from '@/lib/dates';
import {
  cellText, cleanComment, formatPhone, hashString, normalizeApptId, isBlank, normalizeHeader, parseDateCell, parseNumber, parseScore, textKey,
} from './normalize';
import { ATTR_FIELDS, ATTR_FIELD_KEYS, SPEC_BY_KIND, detectCandidates, matchFields, type Candidate } from './specs';
import { redact, knownNamesRule, type RedactionRule } from './redact';
import { followUpStatus } from './followup';
import type { BuildResult, MedalliaRange, ParsedFile, ParseRequest, TopicMeta, ValidationReport } from './types';

export interface Sheet { name: string; rows: unknown[][] }

/** A workbook read once; rows are converted lazily (head rows for detection, full rows only for sheets we use). */
export interface Book { names: string[]; head: (name: string, n: number) => unknown[][]; rows: (name: string) => unknown[][] }

export function openBook(name: string, buffer: ArrayBuffer): Book {
  if (/\.(csv|txt)$/i.test(name)) {
    const text = new TextDecoder('utf-8').decode(buffer).replace(/^\uFEFF/, '');
    const rows = Papa.parse<unknown[]>(text, { skipEmptyLines: false }).data as unknown[][];
    return { names: ['CSV'], head: (_n, k) => rows.slice(0, k), rows: () => rows };
  }
  // cellText/cellNF off: the app reads raw values only; formatting every cell as text took ~80% of the read on big exports.
  const wb = XLSX.read(new Uint8Array(buffer), { type: 'array', dense: true, cellDates: false, cellHTML: false, cellFormula: false, cellStyles: false, cellText: false, cellNF: false });
  const cache = new Map<string, unknown[][]>();
  const conv = (sn: string, range?: number) => {
    const ws = wb.Sheets[sn];
    if (!ws || !ws['!ref']) return [];
    const opts: XLSX.Sheet2JSONOpts = { header: 1, raw: true, defval: null, blankrows: true };
    if (range !== undefined) {
      const r = XLSX.utils.decode_range(ws['!ref']);
      r.e.r = Math.min(r.e.r, r.s.r + range - 1);
      r.e.c = Math.min(r.e.c, r.s.c + 400); // header detection never needs more than 400 columns
      opts.range = r;
    }
    return XLSX.utils.sheet_to_json<unknown[]>(ws, opts);
  };
  return {
    names: wb.SheetNames.filter((sn) => wb.Sheets[sn]),
    head: (sn, n) => cache.get(sn)?.slice(0, n) ?? conv(sn, n),
    rows: (sn) => { if (!cache.has(sn)) cache.set(sn, conv(sn)); return cache.get(sn)!; },
  };
}

/** All sheets, fully converted (used by tests and small files). */
export function readSheets(name: string, buffer: ArrayBuffer): Sheet[] {
  const book = openBook(name, buffer);
  return book.names.map((n) => ({ name: n, rows: book.rows(n) }));
}

// ───────────────────────── helpers ─────────────────────────
function newReport(kind: ValidationReport['kind']): ValidationReport {
  return { kind, rowsRead: 0, rowsKept: 0, dropped: {}, weeks: {}, redactions: {}, redactionUncertain: 0, warnings: [], info: [] };
}

/** Compare the Tracker's own "Fiscal Calendar" sheet (WE-Date | FY | FQ | FM | FW) with the app's calendar. */
export function checkFiscalCalendar(rows: unknown[][], fyStart: ISODate): { checked: number; mismatches: string[] } | null {
  const hi = rows.findIndex((r) => r && r.some((c) => normalizeHeader(c) === 'fw') && r.some((c) => normalizeHeader(c) === 'fq'));
  if (hi < 0) return null;
  const h = rows[hi].map(normalizeHeader);
  const col = (n: string) => h.indexOf(n);
  const iD = h.findIndex((x) => /date/.test(x)), iY = col('fy'), iQ = col('fq'), iM = col('fm'), iW = col('fw');
  if (iD < 0 || iW < 0) return null;
  const body = rows.slice(hi + 1).filter((r) => r && !isBlank(r[iW]));
  const fw1 = body.find((r) => parseNumber(r[iW]) === 1 && parseDateCell(r[iD]) === fyStart);
  const fy = fw1 && iY >= 0 ? cellText(fw1[iY]) : null;
  const target = body.filter((r) => (fy !== null ? cellText(r[iY]) === fy : true));
  const mismatches: string[] = [];
  for (const r of target) {
    const fw = parseNumber(r[iW]);
    if (!fw || fw < 1 || fw > 52) continue;
    const d = parseDateCell(r[iD]);
    if (d && d !== weekStart(fw, fyStart) && d !== weekEnd(fw, fyStart)) mismatches.push(`FW${fw}: sheet date ${d}, app ${weekStart(fw, fyStart)}`);
    if (iQ >= 0 && parseNumber(r[iQ]) !== fiscalQuarter(fw)) mismatches.push(`FW${fw}: sheet FQ ${cellText(r[iQ])}, app Q${fiscalQuarter(fw)}`);
    if (iM >= 0 && parseNumber(r[iM]) !== fiscalMonth(fw)) mismatches.push(`FW${fw}: sheet FM ${cellText(r[iM])}, app M${fiscalMonth(fw)}`);
  }
  return fy === null && !target.length ? null : { checked: target.length, mismatches };
}
const drop = (r: ValidationReport, reason: string) => { r.dropped[reason] = (r.dropped[reason] ?? 0) + 1; };
function trackDate(r: ValidationReport, d: ISODate, fw: number) {
  r.weeks[fw] = (r.weeks[fw] ?? 0) + 1;
  if (!r.dateRange) r.dateRange = [d, d];
  else { if (d < r.dateRange[0]) r.dateRange[0] = d; if (d > r.dateRange[1]) r.dateRange[1] = d; }
}

interface StoreInfo { name: string; city: string; state: string; region: string }

interface Ctx {
  /** Store name/city/state seen in the Tracker's "Store" column. */
  storeInfo?: Map<string, StoreInfo>;
  fileName: string;
  fyStart: ISODate;
  rules: RedactionRule[];
  salt: string;
  originals: OriginalText[];
  report: ValidationReport;
}

function doRedact(ctx: Ctx, recordId: string, field: OriginalText['field'], raw: string): { text: string; uncertain: boolean } {
  if (!raw) return { text: '', uncertain: false };
  const res = redact(raw, ctx.rules);
  for (const [k, v] of Object.entries(res.hits)) ctx.report.redactions[k] = (ctx.report.redactions[k] ?? 0) + v;
  if (res.uncertain) ctx.report.redactionUncertain++;
  if (res.text !== raw || res.uncertain) ctx.originals.push({ recordId, field, text: raw });
  return res;
}

const rowIsBlank = (row: unknown[] | undefined) => !row || row.every(isBlank);
/** Rows where only formula/helper columns are filled (e.g. FW/FQ/FP dragged down) are not data. */
const noContent = (row: unknown[], map: Record<string, number>, keys: string[]) => keys.every((k) => !(k in map) || isBlank(row[map[k]]));

/** "2968 - LOWE'S OF CARROLLTON, GA" → Carrollton, GA */
export { parseStoreName };
const get = (row: unknown[], map: Record<string, number>, key: string): unknown => (key in map ? row[map[key]] : undefined);

/** Shared date → fiscal-week step; returns null (and records why) when the row must be dropped. */
function dateAndWeek(ctx: Ctx, raw: unknown): { date: ISODate; fw: number } | null {
  const date = parseDateCell(raw);
  if (!date) { drop(ctx.report, isBlank(raw) ? 'Missing date' : 'Unreadable date'); return null; }
  const fw = fiscalWeekInYear(date, ctx.fyStart);
  if (fw === null) { drop(ctx.report, 'Date outside the fiscal year'); return null; }
  return { date, fw };
}

// ───────────────────────── builders ─────────────────────────
/** Customer name and phone from optional columns (full name, or first + last). Kept local for the SM email. */
function contactFrom(row: unknown[], map: Record<string, number>): { customerName?: string; customerPhone?: string } {
  const clean = (v: unknown) => cellText(v).replace(/\s+/g, ' ').trim();
  const full = clean(get(row, map, 'customerName'));
  const name = full || [clean(get(row, map, 'customerFirst')), clean(get(row, map, 'customerLast'))].filter(Boolean).join(' ');
  const phone = clean(get(row, map, 'customerPhone'));
  return { ...(name ? { customerName: name } : {}), ...(phone ? { customerPhone: formatPhone(phone) } : {}) };
}


function buildSurveys(ctx: Ctx, rows: unknown[][], map: Record<string, number>, source: SurveySource): SurveyRecord[] {
  const out: SurveyRecord[] = [];
  const seen = new Set<string>();
  const occurrence = new Map<string, number>();
  const r = ctx.report;
  r.scoreMismatches = [];
  r.fwMismatches = 0;
  r.noScore = 0;
  // intake clean-up counts (reported on the import card)
  const clean = { region: 0, market: 0, dupes: 0, formula: 0 };
  for (const row of rows) {
    if (rowIsBlank(row) || noContent(row, map, ['surveyId', 'ltr', 'comment'])) continue;
    r.rowsRead++;
    const dw = dateAndWeek(ctx, get(row, map, 'date'));
    if (!dw) continue;
    const ltr = parseScore(get(row, map, 'ltr'));
    const rawComment = cleanComment(get(row, map, 'comment'));
    if (ltr === null && !rawComment) { drop(r, 'No valid score and no comment'); continue; }
    if (ltr === null) r.noScore++;
    // A Medallia export can include other survey programs; only HomeCare+ responses count.
    if ('surveyProgram' in map) { const prog = cellText(get(row, map, 'surveyProgram')); if (prog && !/home\s*care/i.test(prog)) { drop(r, 'Not a HomeCare+ survey program'); continue; } }
    const storeNo = normalizeStoreNo(get(row, map, 'storeNo'));
    const givenId = cellText(get(row, map, 'surveyId'));
    // Without a survey ID, identical rows are different surveys: number them by occurrence (stable on re-upload).
    let id = givenId;
    if (!id) {
      const base = `${source}-${hashString(`${dw.date}|${storeNo}|${ltr}|${textKey(rawComment)}`)}`;
      const n = (occurrence.get(base) ?? 0) + 1;
      occurrence.set(base, n);
      id = n === 1 ? base : `${base}-${n}`;
    }
    if (seen.has(id)) { drop(r, 'Duplicate survey ID in file'); clean.dupes++; continue; }
    seen.add(id);
    // Text that starts like a formula (= + - @) is only ever read as text; it's guarded again on export.
    if (/^[=+\-@]/.test(rawComment)) clean.formula++;
    const rawRegion = get(row, map, 'region');
    if (typeof rawRegion === 'string' && rawRegion.trim() && /\D/.test(rawRegion.trim()) && normalizeRegion(rawRegion) !== rawRegion.trim()) clean.region++;
    const { text, uncertain } = doRedact(ctx, id, 'comment', rawComment);
    const rec: SurveyRecord = {
      id, source, fw: dw.fw, date: dw.date, storeNo, region: normalizeRegion(get(row, map, 'region')),
      ltr, comment: text, sourceFile: ctx.fileName,
    };
    if (ctx.storeInfo && 'storeName' in map && !ctx.storeInfo.has(storeNo)) {
      const sn = cellText(get(row, map, 'storeName'));
      if (sn) ctx.storeInfo.set(storeNo, { ...parseStoreName(sn), region: rec.region });
    }
    const division = cellText(get(row, map, 'division')).toUpperCase();
    if (division) rec.division = division;
    const topics = cellText(get(row, map, 'topics'));
    if (topics) rec.topics = topics.split(/,\s*(?=[A-Z][^,]* - )/).map((x) => x.trim()).filter(Boolean);
    const rawMarket = cellText(get(row, map, 'market'));
    const market = normalizeMarket(rawMarket);
    if (market && market !== rawMarket) clean.market++;
    if (market) rec.market = market;
    const appt = cellText(get(row, map, 'appointmentId'));
    if (appt) rec.appointmentId = appt;
    const job = cellText(get(row, map, 'jobId')).trim();
    if (job) rec.jobId = job;
    Object.assign(rec, contactFrom(row, map));
    if (uncertain) rec.redactionUncertain = true;
    if ('score100' in map) {
      const sc = parseNumber(get(row, map, 'score100'));
      rec.score100 = sc;
      if (sc !== null && ltr !== null && sc !== expectedScore100(ltr)) r.scoreMismatches.push({ id, ltr, score100: sc });
    }
    if ('fw' in map) {
      const given = parseNumber(get(row, map, 'fw'));
      if (given !== null && given !== dw.fw) r.fwMismatches++;
    }
    const attrs: Partial<Record<AttributeKey, number>> = {};
    for (const k of ATTR_FIELD_KEYS) {
      if (!(k in map)) continue;
      const v = parseScore(get(row, map, k));
      if (v !== null) attrs[k] = v;
    }
    if (Object.keys(attrs).length) rec.attrs = attrs;
    trackDate(r, dw.date, dw.fw);
    r.rowsKept++;
    out.push(rec);
  }
  const notes = intakeNotes(clean);
  if (notes) (r.info ??= []).push(notes);
  return out;
}

/** One line for the import card: what the intake clean-up changed (nothing when the file was already clean). */
export function intakeNotes(c: { region: number; market: number; dupes: number; formula: number }): string {
  const parts: string[] = [];
  if (c.region) parts.push(`${c.region} region name(s) read as numbers (e.g. "Region 4" → R4)`);
  if (c.market) parts.push(`${c.market} market name(s) read as numbers`);
  if (c.dupes) parts.push(`${c.dupes} duplicate Survey ID row(s) dropped`);
  if (c.formula) parts.push(`${c.formula} comment(s) starting with = + - or @ kept as text`);
  return parts.length ? `Intake clean-up: ${parts.join('; ')}.` : '';
}

function buildFollowups(baseCtx: Ctx, rows: unknown[][], map: Record<string, number>): FollowUpRecord[] {
  const out: FollowUpRecord[] = [];
  // Names this file lists (SM column) are redacted wherever they appear in comments and insights.
  const known = knownNamesRule(rows.filter((x) => !rowIsBlank(x)).map((x) => cellText(get(x, map, 'sm'))));
  const ctx: Ctx = known ? { ...baseCtx, rules: [...baseCtx.rules, known] } : baseCtx;
  const r = ctx.report;
  const seen = new Set<string>();
  const seenSurvey = new Set<string>();
  let fqMismatch = 0, fpMismatch = 0;
  const fqExample: string[] = [];
  for (const row of rows) {
    if (rowIsBlank(row) || noContent(row, map, ['score', 'storeNo', 'insights', 'comment'])) continue;
    r.rowsRead++;
    const dw = dateAndWeek(ctx, get(row, map, 'date'));
    if (!dw) continue;
    const storeNo = normalizeStoreNo(get(row, map, 'storeNo'));
    const score = parseScore(get(row, map, 'score'));
    const rawComment = cleanComment(get(row, map, 'comment'));
    const rawInsights = cellText(get(row, map, 'insights'));
    const fq = parseNumber(get(row, map, 'fq')), fp = parseNumber(get(row, map, 'fp'));
    if (fq !== null && fq !== fiscalQuarter(dw.fw)) { fqMismatch++; if (fqExample.length < 1) fqExample.push(`FW${dw.fw}: file FQ ${fq}, calendar Q${fiscalQuarter(dw.fw)}`); }
    if (fp !== null && fp !== fiscalMonth(dw.fw)) fpMismatch++;
    const id = `fu-${hashString(`${dw.date}|${storeNo}|${score}|${textKey(rawComment)}`)}`;
    if (seen.has(id)) { drop(r, 'Duplicate row'); continue; }
    const surveyId = cellText(get(row, map, 'surveyId')).replace(/\.0+$/, '');
    if (surveyId && seenSurvey.has(surveyId)) { drop(r, 'Duplicate survey ID'); continue; }
    seen.add(id);
    if (surveyId) seenSurvey.add(surveyId);
    const c = doRedact(ctx, id, 'comment', rawComment);
    const i = doRedact(ctx, id, 'insights', rawInsights);
    const givenFw = parseNumber(get(row, map, 'fw'));
    if (givenFw !== null && givenFw !== dw.fw) r.fwMismatches = (r.fwMismatches ?? 0) + 1;
    const rec: FollowUpRecord = {
      id, date: dw.date, fw: dw.fw, score, comment: c.text, storeNo, sm: cellText(get(row, map, 'sm')),
      insights: i.text, region: normalizeRegion(get(row, map, 'region')), status: 'Missing',
      sourceFile: ctx.fileName,
    };
    const trackerStatus = cellText(get(row, map, 'trackerStatus'));
    if (trackerStatus) rec.trackerStatus = trackerStatus;
    rec.status = followUpStatus(trackerStatus, rawInsights);
    const smRootCause = cellText(get(row, map, 'smRootCause'));
    if (smRootCause) rec.smRootCause = smRootCause;
    const due = parseDateCell(get(row, map, 'dueDate'));
    if (due) rec.dueDate = due;
    const contacted = parseDateCell(get(row, map, 'contactedOn'));
    if (contacted) { rec.contactedOn = contacted; if (rec.status !== 'Documented') rec.status = 'Documented'; }
    if (surveyId) { rec.surveyId = surveyId; rec.surveyIdFrom = 'file'; }
    if (c.uncertain || i.uncertain) rec.redactionUncertain = true;
    trackDate(r, dw.date, dw.fw);
    r.rowsKept++;
    out.push(rec);
  }
  if (fqMismatch) r.warnings.push(`FQ column differs from the fiscal calendar on ${fqMismatch} row(s) (${fqExample[0]}). The calendar (quarter = ceil(FW ÷ 13)) was used.`);
  if (fpMismatch) r.warnings.push(`FP column differs from the fiscal calendar's month on ${fpMismatch} row(s). The calendar was used.`);
  return out;
}

/** Export timestamp in the file name ("data - 2026-11-25T102510.873.xlsx") → ISO date-time, if present. */
export function exportStamp(name: string): { date: ISODate; iso: string } | null {
  const m = /(\d{4})-(\d{2})-(\d{2})(?:T(\d{2})(\d{2})(\d{2}))?/.exec(name);
  if (!m) return null;
  return { date: `${m[1]}-${m[2]}-${m[3]}`, iso: `${m[1]}-${m[2]}-${m[3]}T${m[4] ?? '00'}:${m[5] ?? '00'}:${m[6] ?? '00'}` };
}

function buildSubscriptions(ctx: Ctx, rows: unknown[][], map: Record<string, number>, today: ISODate): { weeks: SubscriptionWeek[]; snapshot: SubscriptionSnapshot | null } {
  const r = ctx.report;
  const num = (row: unknown[], k: string) => parseNumber(get(row, map, k)) ?? 0;
  const stamp = exportStamp(ctx.fileName);
  const exportDate = stamp?.date ?? today;
  const defaultFy = Number(exportDate.slice(0, 4));
  const out = new Map<string, SubscriptionWeek>();
  for (const row of rows) {
    if (rowIsBlank(row)) continue;
    const wk = /(\d{1,2})/.exec(cellText(get(row, map, 'week')));
    const store = normalizeStoreNo(get(row, map, 'storeNo'));
    if (!wk && /applied filters/i.test(row.map((c) => cellText(c)).join(' '))) continue; // Looker filter note
    r.rowsRead++;
    if (!wk) { drop(r, 'No fiscal week'); continue; }
    if (!store) { drop(r, 'No store'); continue; }
    const fw = Number(wk[1]);
    if (fw < 1 || fw > 53) { drop(r, 'Fiscal week out of range'); continue; }
    const fy = parseNumber(get(row, map, 'fy')) ?? defaultFy;
    const id = `${fy}:${fw}:${store}`;
    const rec: SubscriptionWeek = {
      id, fy, fw, storeNo: store, storeName: cellText(get(row, map, 'storeName')), storeSet: cellText(get(row, map, 'storeSet')),
      division: cellText(get(row, map, 'division')).toUpperCase(), region: normalizeRegion(cellText(get(row, map, 'region'))) || '',
      district: cellText(get(row, map, 'district')).replace(/\.0+$/, ''),
      subs: num(row, 'subs'), online: num(row, 'online'), instore: num(row, 'instore'), revenue: num(row, 'revenue'),
      appts: num(row, 'appts'), regular: num(row, 'regular'), assessments: num(row, 'assessments'), followUps: num(row, 'followUps'),
      exceptions: num(row, 'exceptions'), followUpRequired: num(row, 'followUpRequired'), sourceFile: ctx.fileName,
    };
    if (out.has(id)) { drop(r, 'Duplicate store-week row'); continue; }
    out.set(id, rec);
    r.weeks[fw] = (r.weeks[fw] ?? 0) + 1;
    r.rowsKept++;
  }
  const weeks = [...out.values()];
  if (!weeks.length) return { weeks, snapshot: null };
  const fy = Math.max(...weeks.map((w) => w.fy));
  const fw = Math.max(...weeks.filter((w) => w.fy === fy).map((w) => w.fw));
  const pick = (f: number) => Object.fromEntries(weeks.filter((w) => w.fy === fy && w.fw === f && (w.subs || w.instore)).map((w) => [w.storeNo, [w.subs, w.instore] as [number, number]]));
  const through = addDays(exportDate, -1);
  const snapshot: SubscriptionSnapshot = { id: stamp?.iso ?? `${today}T00:00:00`, through, fy, fw, cur: pick(fw), prior: pick(fw - 1), sourceFile: ctx.fileName };
  const sum = (m: Record<string, [number, number]>, i: 0 | 1) => Object.values(m).reduce((a, v) => a + v[i], 0);
  (r.info ??= []).push(`FY${fy} FW1–FW${fw}: ${weeks.length.toLocaleString('en-US')} store-weeks, ${new Set(weeks.map((w) => w.storeNo)).size.toLocaleString('en-US')} stores. FW${fw} to date: ${sum(snapshot.cur, 0).toLocaleString('en-US')} net subscriptions (${sum(snapshot.cur, 1)} in store), treated as data through ${through}${stamp ? ' (the day before the export time in the file name)' : ' (yesterday; the file name has no export time)'}.`);
  const neg = weeks.filter((w) => w.subs < 0).length;
  if (neg) r.info!.push(`${neg} store-week(s) have negative net subscriptions (cancellations/refunds exceeded sales).`);
  return { weeks, snapshot };
}

/** HomeCare+ leads export → one record per lead, dated by Lead Create Date. */
function buildLeads(ctx: Ctx, rows: unknown[][], map: Record<string, number>): LeadRecord[] {
  const r = ctx.report;
  const out: LeadRecord[] = [];
  const ids = new Map<string, number>();
  let converted = 0, sales = 0;
  for (const row of rows) {
    if (rowIsBlank(row)) continue;
    const date = parseDateCell(get(row, map, 'leadDate'));
    if (!date && /applied filters/i.test(row.map((c) => cellText(c)).join(' '))) continue; // Looker filter note
    r.rowsRead++;
    if (!date) { drop(r, 'No lead create date'); continue; }
    const fw = fiscalWeekInYear(date, ctx.fyStart);
    if (fw === null) { drop(r, 'Lead date outside this fiscal year'); continue; }
    const storeNo = normalizeStoreNo(get(row, map, 'storeNo'));
    if (!storeNo) { drop(r, 'No store'); continue; }
    const category = cellText(get(row, map, 'category'));
    const subCategory = cellText(get(row, map, 'subCategory'));
    const appointmentId = normalizeApptId(get(row, map, 'apptId'));
    // One appointment can carry several leads; a repeated row is kept and numbered, so counts match the export.
    const base = `lead-${hashString(`${appointmentId}|${date}|${storeNo}|${category}|${subCategory}`)}`;
    const k = (ids.get(base) ?? 0) + 1; ids.set(base, k);
    const isConv = (parseNumber(get(row, map, 'converted')) ?? 0) > 0;
    const amt = parseNumber(get(row, map, 'sales')) ?? 0;
    const rec: LeadRecord = {
      id: k > 1 ? `${base}-${k}` : base, date, fw, storeNo, storeName: cellText(get(row, map, 'storeName')),
      region: normalizeRegion(get(row, map, 'region')), district: cellText(get(row, map, 'district')).replace(/\.0+$/, ''),
      associateId: cellText(get(row, map, 'associateId')).replace(/\.0+$/, ''), appointmentId, jobId: cellText(get(row, map, 'jobId')),
      apptType: cellText(get(row, map, 'apptType')).toUpperCase(), category, subCategory, converted: isConv, sales: amt,
      eligibility: cellText(get(row, map, 'eligibility')), contestEligible: cellText(get(row, map, 'contest')), sourceFile: ctx.fileName,
    };
    const ad = parseDateCell(get(row, map, 'apptDate')); if (ad) rec.apptDate = ad;
    const cd = parseDateCell(get(row, map, 'convertedDate')); if (cd) rec.convertedDate = cd;
    if (isConv) { converted++; sales += amt; }
    trackDate(r, date, fw);
    r.rowsKept++;
    out.push(rec);
  }
  if (out.length) {
    const f = (n: number) => n.toLocaleString('en-US');
    const last = out.reduce((m, l) => (l.date > m ? l.date : m), out[0].date);
    (r.info ??= []).push(`${f(out.length)} lead(s) from ${f(new Set(out.map((l) => l.storeNo)).size)} stores; ${f(converted)} converted (${Math.round((100 * converted) / out.length)}%) for $${f(Math.round(sales))} in sales. Latest lead date ${last}. Each upload replaces the stored leads (the export is year to date).`);
  }
  return out;
}

/** How many recent days get a daily snapshot (enough for “yesterday”, last week's same day and a few weeks of history). */
const TX_SNAPSHOT_DAYS = 42;

/**
 * Raw HomeCare+ transactions → subscriptions sold per store per business day.
 * BUS_DT is the sales day (it always agrees with the export's Fiscal Week). Returns are −1 rows, so net = sum.
 * From the days it also builds one snapshot per day (week-to-date by store, plus the full prior week), which is what
 * the Daily Pulse reads, and store × week totals for the Subscriptions screen.
 */
function buildTransactions(ctx: Ctx, rows: unknown[][], map: Record<string, number>): { days: SubscriptionDay[]; snapshots: SubscriptionSnapshot[]; weeks: SubscriptionWeek[] } {
  const r = ctx.report;
  const defaultFy = Number(ctx.fyStart.slice(0, 4));
  const days = new Map<string, SubscriptionDay>();
  let weekMismatch = 0, skippedItems = 0;
  for (const row of rows) {
    if (rowIsBlank(row)) continue;
    const date = parseDateCell(get(row, map, 'busDate'));
    if (!date && /applied filters/i.test(row.map((c) => cellText(c)).join(' '))) continue; // Looker filter note
    r.rowsRead++;
    const item = cellText(get(row, map, 'item'));
    if (item && !/home\s*care/i.test(item)) { skippedItems++; drop(r, 'Not a HomeCare+ item'); continue; }
    if (!date) { drop(r, 'No business date (BUS_DT)'); continue; }
    const fw = fiscalWeekInYear(date, ctx.fyStart);
    if (fw === null) { drop(r, 'Business date outside this fiscal year'); continue; }
    const store = normalizeStoreNo(get(row, map, 'storeNo'));
    if (!store) { drop(r, 'No store'); continue; }
    const type = cellText(get(row, map, 'type')).toUpperCase();
    let n = parseNumber(get(row, map, 'subs'));
    if (n === null) n = type === 'RETURN' ? -1 : type === 'SALE' ? 1 : null;
    if (n === null) { drop(r, 'No subscription count'); continue; }
    const wk = /(\d{1,2})/.exec(cellText(get(row, map, 'week')));
    if (wk && Number(wk[1]) !== fw) weekMismatch++;
    const fy = parseNumber(get(row, map, 'fy')) ?? defaultFy;
    const id = `${date}:${store}`;
    const d = days.get(id) ?? { id, date, fy, fw, storeNo: store, storeSet: cellText(get(row, map, 'storeSet')), net: 0, sales: 0, returns: 0, instore: 0, revenue: 0, sourceFile: ctx.fileName };
    d.net += n;
    if (n > 0) d.sales += n; else d.returns += -n;
    if (/^store$/i.test(cellText(get(row, map, 'channel')))) d.instore += n;
    d.revenue = Math.round((d.revenue + (parseNumber(get(row, map, 'revenue')) ?? 0)) * 100) / 100;
    days.set(id, d);
    trackDate(r, date, fw);
    r.rowsKept++;
  }
  const all = [...days.values()];
  if (!all.length) return { days: all, snapshots: [], weeks: [] };

  // store × week totals
  const wk = new Map<string, SubscriptionWeek>();
  for (const d of all) {
    const id = `${d.fy}:${d.fw}:${d.storeNo}`;
    const w = wk.get(id) ?? {
      id, fy: d.fy, fw: d.fw, storeNo: d.storeNo, storeName: '', storeSet: d.storeSet, division: '', region: '', district: '',
      subs: 0, online: 0, instore: 0, revenue: 0, appts: 0, regular: 0, assessments: 0, followUps: 0, exceptions: 0, followUpRequired: 0, sourceFile: ctx.fileName,
    };
    w.subs += d.net; w.instore += d.instore; w.online = w.subs - w.instore; w.revenue = Math.round((w.revenue + d.revenue) * 100) / 100;
    wk.set(id, w);
  }
  const weeks = [...wk.values()];

  // one snapshot per day for the most recent days: week-to-date through that day, and the full prior week
  const dates = [...new Set(all.map((d) => d.date))].sort();
  const last = dates[dates.length - 1];
  const byDate = new Map<ISODate, SubscriptionDay[]>();
  for (const d of all) (byDate.get(d.date) ?? byDate.set(d.date, []).get(d.date)!).push(d);
  const weekTotals = (fy: number, fw: number) => Object.fromEntries(weeks.filter((w) => w.fy === fy && w.fw === fw && (w.subs || w.instore)).map((w) => [w.storeNo, [w.subs, w.instore] as [number, number]]));
  const snapshots: SubscriptionSnapshot[] = [];
  const first = dates[0] > addDays(last, -(TX_SNAPSHOT_DAYS - 1)) ? dates[0] : addDays(last, -(TX_SNAPSHOT_DAYS - 1));
  let wtd: Record<string, [number, number]> = {};
  let curFw = -1, curFy = -1;
  for (let day = weekStart(fiscalWeekInYear(first, ctx.fyStart)!, ctx.fyStart); day <= last; day = addDays(day, 1)) {
    const fw = fiscalWeekInYear(day, ctx.fyStart);
    if (fw === null) continue;
    const fy = byDate.get(day)?.[0]?.fy ?? (curFy > 0 ? curFy : defaultFy);
    if (fw !== curFw || fy !== curFy) { wtd = {}; curFw = fw; curFy = fy; }
    for (const d of byDate.get(day) ?? []) {
      const v = wtd[d.storeNo] ?? [0, 0];
      wtd[d.storeNo] = [v[0] + d.net, v[1] + d.instore];
    }
    if (day < first || day < dates[0]) continue;
    snapshots.push({ id: `tx:${day}`, through: day, fy, fw, cur: { ...wtd }, prior: weekTotals(fy, fw - 1), sourceFile: ctx.fileName });
  }

  const tot = (xs: SubscriptionDay[]) => xs.reduce((a, d) => ({ net: a.net + d.net, sales: a.sales + d.sales, returns: a.returns + d.returns }), { net: 0, sales: 0, returns: 0 });
  const f = (n: number) => n.toLocaleString('en-US');
  const y = tot(byDate.get(last) ?? []);
  const all3 = tot(all);
  (r.info ??= []).push(`${f(all3.sales)} sales and ${f(all3.returns)} returns from ${dates[0]} to ${last} (${f(dates.length)} business days, ${f(new Set(all.map((d) => d.storeNo)).size)} stores): ${f(all3.net)} net subscriptions.`);
  r.info.push(`${last}: ${f(y.net)} net (${f(y.sales)} sold, ${f(y.returns)} returned). The Daily Pulse now reads each day from this file, so the previous day’s subscription export isn’t needed.`);
  if (weekMismatch) r.warnings.push(`${f(weekMismatch)} row(s) have a Fiscal Week that doesn’t match their business date; the business date was used.`);
  if (skippedItems) r.info.push(`${f(skippedItems)} row(s) were for other items and were skipped.`);
  return { days: all, snapshots, weeks };
}

const SERVICE_COLS: [string, string][] = [['svc_air', 'Air Filter'], ['svc_dryer', 'Dryer Vent'], ['svc_garage', 'Garage Door'], ['svc_bulb', 'Light Bulb'], ['svc_fridge', 'Refrigerator Filter'], ['svc_smoke', 'Smoke Detector'], ['svc_wh', 'Water Heater']];
/** “Can&amp;#39;t make appointment” → “Can't make appointment” (exports sometimes carry HTML entities). */
export const decodeEntities = (s: string) => s.replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');

function buildAppointments(ctx: Ctx, rows: unknown[][], map: Record<string, number>): AppointmentRecord[] {
  const out = new Map<string, AppointmentRecord>();
  const r = ctx.report;
  let conflicts = 0, idOnly = 0;
  for (const row of rows) {
    if (rowIsBlank(row)) continue;
    r.rowsRead++;
    const id = normalizeApptId(get(row, map, 'appointmentId'));
    let associate = cellText(get(row, map, 'associate')).replace(/\s+/g, ' ').trim();
    let associateId = cellText(get(row, map, 'associateId')).replace(/\.0+$/, '').trim();
    // A number in the name column is the Assigned Associate ID (wrong column mapped): never show it as a name.
    if (/^\d+$/.test(associate)) { associateId ||= associate; associate = ''; idOnly++; }
    if (!id) { drop(r, 'No Appointment ID'); continue; }
    // Unassigned and cancelled visits are kept (associate blank): they matter for cancellations and confirmations.
    const rec: AppointmentRecord = { id, associate, sourceFile: ctx.fileName };
    if (associateId) rec.associateId = associateId;
    const txt = (k: string) => decodeEntities(cellText(get(row, map, k))).trim();
    for (const k of ['status', 'fieldStatus', 'slot', 'type', 'reason'] as const) { const v = txt(k); if (v) rec[k] = v; }
    if ('confirmed' in map) { const c = txt('confirmed').toLowerCase(); if (c) rec.confirmed = ['1', 'true', 'yes', 'y'].includes(c); }
    const svc = SERVICE_COLS.filter(([k]) => k in map && ['1', 'true', 'yes', 'y', 'x'].includes(txt(k).toLowerCase())).map(([, label]) => label);
    if (SERVICE_COLS.some(([k]) => k in map)) rec.services = svc;
    const job = cellText(get(row, map, 'jobId')).trim();
    if (job) rec.jobId = job;
    Object.assign(rec, contactFrom(row, map));
    const store = normalizeStoreNo(get(row, map, 'storeNo'));
    if (store) rec.storeNo = store;
    const rawDate = get(row, map, 'date');
    const date = isBlank(rawDate) ? null : parseDateCell(rawDate);
    if (date) { rec.date = date; const fw = fiscalWeekInYear(date, ctx.fyStart); if (fw !== null) { rec.fw = fw; trackDate(r, date, fw); } }
    const prev = out.get(id);
    if (prev && prev.associate && associate && prev.associate !== associate) { conflicts++; continue; } // first row wins; reported below
    if (!prev) r.rowsKept++;
    out.set(id, rec);
  }
  const all = [...out.values()];
  const names = new Set(all.map((a) => a.associate).filter(Boolean));
  if (idOnly) (r.warnings ??= []).push(`${idOnly.toLocaleString('en-US')} row(s) had a number in the Associate column (the Assigned Associate ID). Map Associate to the "Associate Name" column so surveys get the associate's name.`);
  (r.info ??= []).push(`${out.size.toLocaleString('en-US')} appointment(s), ${names.size} associate(s)${all.some((a) => !a.associate) ? ` (${all.filter((a) => !a.associate).length.toLocaleString('en-US')} unassigned or cancelled)` : ''}. Surveys are linked by Appointment ID.`);
  if (all.some((a) => a.status)) {
    const by = (f: (a: AppointmentRecord) => boolean) => all.filter(f).length.toLocaleString('en-US');
    r.info!.push(`Status: ${by((a) => a.status === 'COMPLETE')} complete, ${by((a) => a.status === 'SCHEDULED')} scheduled, ${by((a) => a.status === 'CANCELED' || a.status === 'CANCELLED')} cancelled (${by((a) => /auto.?cancel/i.test(a.reason ?? ''))} auto-cancelled by the system). ${by((a) => /follow.?up.?needed/i.test(a.fieldStatus ?? ''))} completed with follow-up needed.`);
  }
  if (conflicts) r.warnings.push(`${conflicts} appointment ID(s) list more than one associate; the first one listed was kept.`);
  return [...out.values()];
}

function buildStores(ctx: Ctx, rows: unknown[][], map: Record<string, number>, countRows = true): StoreRecord[] {
  const out = new Map<string, StoreRecord>();
  for (const row of rows) {
    if (rowIsBlank(row)) continue;
    if (countRows) ctx.report.rowsRead++;
    const storeNo = normalizeStoreNo(get(row, map, 'storeNo'));
    if (!/^\d{4}$/.test(storeNo)) { if (countRows) drop(ctx.report, 'Not a store number'); continue; }
    const district = cellText(get(row, map, 'district'));
    out.set(storeNo, {
      storeNo, name: cellText(get(row, map, 'storeName')), city: cellText(get(row, map, 'city')),
      state: cellText(get(row, map, 'state')).toUpperCase(), district: district || null,
      region: normalizeRegion(get(row, map, 'region')),
    });
    if (countRows) ctx.report.rowsKept++;
  }
  return [...out.values()];
}

function attributeKeyFor(label: string): AttributeKey | null {
  const n = normalizeHeader(label);
  for (const f of ATTR_FIELDS) {
    if (f.aliases.includes(n) || f.contains?.some((g) => g.every((t) => n.includes(t)))) return f.key as AttributeKey;
  }
  const exact = ATTRIBUTES.find((a) => normalizeHeader(a.label) === n);
  return exact?.key ?? null;
}

function pct(v: unknown): number | null {
  const n = parseNumber(v);
  if (n === null) return null;
  return n <= 1 && !String(v).includes('%') ? n * 100 : n;
}

function buildAnalyticsLong(ctx: Ctx, rows: unknown[][], map: Record<string, number>): AttributeWeekly[] {
  const out = new Map<string, AttributeWeekly>();
  for (const row of rows) {
    if (rowIsBlank(row)) continue;
    ctx.report.rowsRead++;
    const fwRaw = cellText(get(row, map, 'fw'));
    const fw = parseNumber(fwRaw.replace(/^fw\s*#?/i, ''));
    const attr = attributeKeyFor(cellText(get(row, map, 'attribute')));
    const p = pct(get(row, map, 'pct'));
    if (!fw || fw < 1 || fw > 52) { drop(ctx.report, 'Missing fiscal week'); continue; }
    if (!attr) { drop(ctx.report, 'Not one of the nine attributes'); continue; }
    if (p === null) { drop(ctx.report, 'Missing top-2-box %'); continue; }
    const n = parseNumber(get(row, map, 'n')) ?? 0;
    out.set(`${fw}:${attr}`, { id: `${fw}:${attr}`, fw, attr, pct: p, n, top2: Math.round((p / 100) * n), sourceFile: ctx.fileName });
    ctx.report.weeks[fw] = (ctx.report.weeks[fw] ?? 0) + 1;
    ctx.report.rowsKept++;
  }
  return [...out.values()];
}

// ───────── Medallia Analytics (wide): one row per measure, one column per day or week ─────────
const DAY_HEADER = /^\s*(\d{1,2})\s+(sat|sun|mon|tue|wed|thu|fri)[a-z]*\.?\s*$/i;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_HEADER = /^\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?[\s,'-]+(\d{4}|\d{2})\s*$/i;
/** “Week of 07/26”, “Week of\n07/26/2026”, “Week ending 08/01” */
const WEEK_OF_HEADER = /^\s*week\s+(of|ending|beginning|starting)\s+(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\s*$/i;
const DOW: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

interface PeriodCol {
  col: number; fw: number; date?: ISODate;
  /** month columns span several weeks: used for the range total only */ end?: ISODate; month?: boolean;
  /** a whole 7-day week column ("Week of 07/26"); `offset` = days it starts after the fiscal week (Medallia Sun–Sat = 1) */
  week?: boolean; offset?: number;
}
interface WideLayout {
  sheet: Sheet;
  headerIndex: number;
  periods: PeriodCol[];
  totalCol: number | null;
  anchorNote?: string;
}

/** Export timestamp in the file name, e.g. "Analytics - 2026-11-23T114201.994.xlsx". */
function dateFromFileName(name: string): ISODate | null {
  const m = /(\d{4})-(\d{2})-(\d{2})/.exec(name);
  return m ? parseDateCell(`${m[1]}-${m[2]}-${m[3]}`) : null;
}

/**
 * Resolve period columns. Day headers ("14 Sat") carry no month/year: date them as the most recent matching
 * day on or before the export date (file name timestamp, else today), then step forward one day per column.
 */
export function resolvePeriodColumns(header: unknown[], refDate: ISODate, fyStart: ISODate): { periods: PeriodCol[]; totalCol: number | null; anchorNote?: string } {
  let prevWeek: ISODate | null = null;
  const periods: PeriodCol[] = [];
  let totalCol: number | null = null;
  let prev: ISODate | null = null;
  let anchorNote: string | undefined;
  header.forEach((cell, col) => {
    const t = cellText(cell);
    if (!t) return;
    if (/^total$/i.test(t)) { totalCol = col; return; }
    const fwm = /^\s*fw\s*#?\s*(\d{1,2})\s*$/i.exec(t);
    if (fwm) { periods.push({ col, fw: Number(fwm[1]) }); return; }
    const dm = DAY_HEADER.exec(t);
    if (dm) {
      const day = Number(dm[1]);
      const dow = DOW[dm[2].slice(0, 3).toLowerCase()];
      let d: ISODate | null = null;
      if (prev) {
        for (let k = 1; k <= 31 && !d; k++) { const c = addDays(prev, k); if (Number(c.slice(8)) === day && weekday(c) === dow) d = c; }
      } else {
        for (let k = 0; k <= 400 && !d; k++) { const c = addDays(refDate, -k); if (Number(c.slice(8)) === day && weekday(c) === dow) d = c; }
        if (d) anchorNote = `Day columns have no month or year; dated from ${monthDay(refDate)}, ${refDate.slice(0, 4)}, so “${t}” = ${monthDay(d)}, ${d.slice(0, 4)}.`;
      }
      if (d) { periods.push({ col, fw: fiscalWeek(d, fyStart), date: d }); prev = d; }
      return;
    }
    const wo = WEEK_OF_HEADER.exec(t);
    if (wo) {
      // No year: the first column is the latest such date on or before the export date; later columns move forward.
      const md = `${wo[2].padStart(2, '0')}-${wo[3].padStart(2, '0')}`;
      const inYear = (y: number) => `${y}-${md}`;
      const d: ISODate | null = wo[4] ? parseDateCell(inYear(wo[4].length === 2 ? 2000 + Number(wo[4]) : Number(wo[4])))
        : prevWeek ? (inYear(Number(prevWeek.slice(0, 4))) >= prevWeek ? inYear(Number(prevWeek.slice(0, 4))) : inYear(Number(prevWeek.slice(0, 4)) + 1))
          : inYear(Number(refDate.slice(0, 4))) <= refDate ? inYear(Number(refDate.slice(0, 4))) : inYear(Number(refDate.slice(0, 4)) - 1);
      if (!d) return;
      const start = /ending/i.test(wo[1]) ? addDays(d, -6) : d;
      // Assign to the fiscal week holding most of its days (its middle day); Medallia's Sun–Sat weeks overlap 6 of 7.
      const fw = fiscalWeek(addDays(start, 3), fyStart);
      const offset = diffDays(start, weekStart(fw, fyStart));
      periods.push({ col, fw, date: start, end: addDays(start, 6), week: true, offset });
      prevWeek = d;
      return;
    }
    const mm = MONTH_HEADER.exec(t);
    if (mm) {
      const mi = MONTHS.indexOf(mm[1].slice(0, 3).toLowerCase());
      const yr = mm[2].length === 2 ? 2000 + Number(mm[2]) : Number(mm[2]);
      // "Market 0892" is not March of year 892
      if (mi < 0 || yr < 2000 || yr > 2100) return;
      const first = `${yr}-${String(mi + 1).padStart(2, '0')}-01`;
      const next = mi === 11 ? `${yr + 1}-01-01` : `${yr}-${String(mi + 2).padStart(2, '0')}-01`;
      periods.push({ col, fw: fiscalWeek(first, fyStart), date: first, end: addDays(next, -1), month: true });
      return;
    }
    const asDate = typeof cell === 'number' ? parseDateCell(cell) : parseDateCell(t.replace(/^week (of|ending)\s*/i, ''));
    if (asDate) periods.push({ col, fw: fiscalWeek(asDate, fyStart), date: asDate });
  });
  return { periods, totalCol, anchorNote };
}

function rowLabel(row: unknown[]): string {
  const c = row.find((x) => typeof x === 'string' && x.trim() !== '');
  return c ? String(c) : '';
}

function detectWideAnalytics(sheets: Sheet[], name: string, today: ISODate, fyStart: ISODate): WideLayout | null {
  const ref = dateFromFileName(name) ?? today;
  for (const sheet of sheets) {
    for (let r = 0; r < Math.min(15, sheet.rows.length); r++) {
      const { periods, totalCol, anchorNote } = resolvePeriodColumns(sheet.rows[r] ?? [], ref, fyStart);
      if (!periods.length) continue;
      const attrRows = sheet.rows.slice(r + 1, r + 40).filter((rw) => rw && attributeKeyFor(rowLabel(rw)));
      if (attrRows.length >= 3) return { sheet, headerIndex: r, periods, totalCol, anchorNote };
    }
  }
  return null;
}

function buildAnalyticsWide(ctx: Ctx, w: WideLayout, today: ISODate = todayISO()): { aw: AttributeWeekly[]; range: MedalliaRange | null } {
  const body = w.sheet.rows.slice(w.headerIndex + 1);
  const sizeRow = body.find((r) => r && /sample size|^n$|responses/i.test(rowLabel(r)));
  const size = (col: number) => (sizeRow ? parseNumber(sizeRow[col]) : null);
  const measures: { attr: AttributeKey | 'ltr'; row: unknown[] }[] = [];
  for (const row of body) {
    if (!row || row === sizeRow) continue;
    const label = rowLabel(row);
    const hasNumbers = w.periods.some((p) => parseNumber(row[p.col]) !== null);
    if (!label || !hasNumbers) continue; // section headers like "Drivers of LTR"
    ctx.report.rowsRead++;
    const attr: AttributeKey | 'ltr' | null = /likelihood to recommend|^ltr\b/i.test(label) ? 'ltr' : attributeKeyFor(label);
    if (!attr) { drop(ctx.report, `Not one of the nine attributes (“${label}”)`); continue; }
    measures.push({ attr, row });
    ctx.report.rowsKept++;
  }
  // Values are 0–100 unless every value in the row is a fraction (0–1).
  const scaleOf = (row: unknown[]) => {
    const vals = w.periods.map((p) => parseNumber(row[p.col])).filter((v): v is number => v !== null);
    return vals.length && vals.every((v) => v <= 1) && !w.periods.some((p) => String(row[p.col] ?? '').includes('%')) ? 100 : 1;
  };
  const weeks = [...new Set(w.periods.filter((p) => !p.month).map((p) => p.fw))].filter((fw) => fw >= 1 && fw <= 52);
  const out: AttributeWeekly[] = [];
  const totalMismatch: string[] = [];
  for (const fw of weeks) {
    const cols = w.periods.filter((p) => p.fw === fw && !p.month);
    const n = sizeRow ? cols.reduce((a, p) => a + (size(p.col) ?? 0), 0) : 0;
    for (const m of measures) {
      const scale = scaleOf(m.row);
      // Weighted by each day's Sample Size (this reproduces Medallia's own Total column).
      let num = 0, den = 0;
      for (const p of cols) {
        const v = parseNumber(m.row[p.col]);
        if (v === null) continue;
        const wgt = sizeRow ? size(p.col) ?? 0 : 1;
        if (wgt <= 0) continue;
        num += v * scale * wgt; den += wgt;
      }
      if (!den) continue;
      const pctV = num / den;
      out.push({ id: `${fw}:${m.attr}`, fw, attr: m.attr, pct: pctV, n, top2: Math.round((pctV / 100) * n), nApprox: true, sourceFile: ctx.fileName });
      ctx.report.weeks[fw] = (ctx.report.weeks[fw] ?? 0) + 1;
      if (weeks.length === 1 && w.totalCol !== null && cols.length === w.periods.length) {
        const total = parseNumber(m.row[w.totalCol]);
        if (total !== null && Math.abs(total * scale - pctV) > 0.15) totalMismatch.push(`${m.attr} (file Total ${total}, computed ${pctV.toFixed(1)})`);
      }
    }
  }
  const dates = w.periods.flatMap((p) => [p.date, p.end]).filter((d): d is ISODate => !!d).sort();
  if (dates.length) ctx.report.dateRange = [dates[0], dates[dates.length - 1]];
  // Whole-range LTR: Medallia's Total column when present, else Sample-Size-weighted across every column.
  let range: MedalliaRange | null = null;
  const ltrRow = measures.find((m) => m.attr === 'ltr')?.row;
  const fwsAll = w.periods.flatMap((p) => [p.fw, ...(p.end && p.month ? [fiscalWeek(p.end, ctx.fyStart)] : [])]).filter((fw) => fw >= 1 && fw <= 52);
  if (ltrRow && fwsAll.length && (w.periods.length > 7 || w.periods.some((p) => p.month) || new Set(fwsAll).size > 1)) {
    const scale = scaleOf(ltrRow);
    const total = w.totalCol !== null ? parseNumber(ltrRow[w.totalCol]) : null;
    const nTotal = sizeRow ? (w.totalCol !== null ? size(w.totalCol) : null) ?? w.periods.reduce((a, p) => a + (size(p.col) ?? 0), 0) : null;
    let num = 0, den = 0;
    for (const p of w.periods) { const v = parseNumber(ltrRow[p.col]); const wgt = sizeRow ? size(p.col) ?? 0 : 1; if (v !== null && wgt > 0) { num += v * scale * wgt; den += wgt; } }
    const ltr = total !== null ? total * scale : den ? num / den : null;
    if (ltr !== null) {
      const fwFrom = Math.min(...fwsAll), fwTo = Math.max(...fwsAll);
      const last = [...w.periods].sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '')).at(-1);
      range = { id: `${fwFrom}-${fwTo}`, fwFrom, fwTo, from: dates[0], to: dates[dates.length - 1], ltr, n: nTotal, basis: total !== null ? 'total' : 'computed', sourceFile: ctx.fileName,
        ...(last?.month ? { openEnd: { lastStartFw: last.fw } } : {}) };
      (ctx.report.info ??= []).push(`Whole-range LTR FW${fwFrom}–FW${fwTo}: ${ltr.toFixed(2)}%${nTotal !== null ? ` on ${nTotal.toLocaleString('en-US')} surveys` : ''} (${range.basis === 'total' ? 'from the Total column' : 'weighted by Sample Size'}). The LTR Slide uses it as YTD when it starts at the beginning of the fiscal year.`);
    }
  }
  const outside = w.periods.filter((p) => p.fw < 1 || p.fw > 52).length;
  if (outside) drop(ctx.report, 'Column outside the fiscal year');
  if (w.anchorNote) ctx.report.warnings.push(w.anchorNote);
  const weekCols = w.periods.filter((p) => p.week);
  if (weekCols.length) {
    const fmt = (p: PeriodCol) => `${monthDay(p.date!)} → FW${p.fw}`;
    (ctx.report.info ??= []).push(`“Week of” columns mapped to fiscal weeks: ${weekCols.length > 6 ? `${fmt(weekCols[0])}, ${fmt(weekCols[1])} … ${fmt(weekCols[weekCols.length - 1])}` : weekCols.map(fmt).join(', ')}.`);
    const off = weekCols.find((p) => p.offset);
    if (off) ctx.report.warnings.push(`Medallia's weeks start ${off.offset! > 0 ? `${off.offset} day${off.offset === 1 ? '' : 's'} after` : `${-off.offset!} day${off.offset === -1 ? '' : 's'} before`} the fiscal week (fiscal weeks run Sat–Fri). Each “Week of” column was assigned to the fiscal week sharing most of its days (${7 - Math.abs(off.offset!)} of 7), so weekly values can differ slightly from fiscal-week totals. For exact fiscal weeks, export the Analytics report split by day.`);
    const lastCol = weekCols[weekCols.length - 1];
    // Export date from the file name; a renamed file falls back to today (a week not over today wasn't over at export either).
    const ref = dateFromFileName(ctx.fileName) ?? today;
    if (lastCol.end! >= ref) ctx.report.warnings.push(`The last column (week of ${monthDay(lastCol.date!)}, FW${lastCol.fw}) was still in progress when exported, so it covers only part of the week.`);
  }
  if (weeks.length > 1 || w.periods.some((p) => p.date)) {
    const isDay = (p: PeriodCol) => !!p.date && !p.week && !p.month;
    const partial = weeks.filter((fw) => w.periods.some((p) => p.fw === fw && isDay(p)) && w.periods.filter((p) => p.fw === fw && isDay(p)).length < 7);
    if (partial.length) ctx.report.warnings.push(`Partial week(s) in this export: ${partial.map((x) => `FW${x}`).join(', ')}. Values cover only the days present.`);
  }
  if (!sizeRow) ctx.report.warnings.push('No Sample Size row: days are weighted equally and n is unknown.');
  else ctx.report.warnings.push('n per attribute is Medallia’s survey Sample Size (the export has no per-question count).');
  if (totalMismatch.length) ctx.report.warnings.push(`Computed weekly values differ from the file’s Total column: ${totalMismatch.join('; ')}.`);
  return { aw: out, range };
}

// ───────────────────────── Medallia Text Analytics topics ─────────────────────────
/** Division and fiscal week from a file name like “Top and Bottom Topics FW43 WEST.xlsx”. */
export function topicGuessFromName(name: string): TopicMeta {
  const d = /\b(north|south|west)\b/i.exec(name.replace(/[_.-]/g, ' '));
  const w = /\bfw\s?(\d{1,2})\b/i.exec(name.replace(/[_.-]/g, ' '));
  return { ...(d ? { division: d[1].toUpperCase() } : {}), ...(w ? { fw: Number(w[1]) } : {}) };
}

/**
 * Every topic table in the sheet (“Top Topics”, “Bottom Topics”, or a single list). A block starts at a header row
 * with # of Responses / # Positive / # Negative; its section is the nearest title above it; it ends at the first
 * row without a response count. The topic name is the first text cell left of the counts.
 */
function buildTopics(ctx: Ctx, rows: unknown[][]): { topics: MedalliaTopic[]; base: number | null } {
  const r = ctx.report;
  const spec = SPEC_BY_KIND['medallia-topics'];
  const out: MedalliaTopic[] = [];
  let base: number | null = null;
  const seen = new Set<string>();
  for (let h = 0; h < rows.length; h++) {
    const { map, missing } = matchFields(rows[h] ?? [], spec);
    if (missing.length) continue;
    let title = '';
    for (let k = h - 1; k >= Math.max(0, h - 3) && !title; k--) title = (rows[k] ?? []).map(cellText).find((x) => x.trim()) ?? '';
    const section: MedalliaTopic['section'] = /bottom/i.test(title) ? 'bottom' : /top/i.test(title) ? 'top' : 'list';
    for (let i = h + 1; i < rows.length; i++) {
      const row = rows[i] ?? [];
      const n = parseNumber(get(row, map, 'responses'));
      if (n === null) break;
      r.rowsRead++;
      const firstNum = Math.min(...Object.values(map));
      const topic = row.slice(0, firstNum).map(cellText).map((x) => x.trim()).find((x) => x && !/^\d+$/.test(x)) ?? '';
      if (!topic) { drop(r, 'No topic name'); continue; }
      const key = `${section}:${topic}`;
      if (seen.has(key)) { drop(r, 'Topic listed twice'); continue; }
      seen.add(key);
      const pct = parseNumber(get(row, map, 'pctResponses'));
      if (base === null && pct && pct > 0) base = Math.round((n * 100) / pct);
      out.push({
        id: '', fw: 0, division: '', section, topic, impact: parseNumber(get(row, map, 'impact')),
        responses: n, positive: parseNumber(get(row, map, 'positive')) ?? 0, negative: parseNumber(get(row, map, 'negative')) ?? 0,
        base: null, sourceFile: ctx.fileName,
      });
      r.rowsKept++;
    }
  }
  for (const t of out) t.base = base;
  const by = (s: string) => out.filter((t) => t.section === s).length;
  (r.info ??= []).push(`${out.length} Medallia topic(s)${by('top') || by('bottom') ? ` (${by('top')} top, ${by('bottom')} bottom)` : ''}${base !== null ? ` from about ${base.toLocaleString('en-US')} comments` : ''}. Choose the division and fiscal week this export covers before importing.`);
  if (out.some((t) => /\b(by|associate)\s+[a-z]+$/i.test(t.topic))) r.warnings.push('Some topic names include a person’s first name; they are shown as Medallia wrote them.');
  return { topics: out, base };
}

// ───────────────────────── exports the app doesn't use ─────────────────────────
/**
 * Exports that look like data the app reads but aren't (they would otherwise half-match a spec, e.g. a leads file
 * has Store / District / Region and would be taken for a store map). Returns a plain explanation, or null.
 */
export function notUsedReason(sheets: { name: string; rows: unknown[][] }[]): string | null {
  for (const sh of sheets) {
    const top = sh.rows.slice(0, 12).flat().map((c) => normalizeHeader(c)).filter(Boolean);
    const has = (...h: string[]) => h.every((x) => top.includes(x));
    const first = normalizeHeader(sh.rows.find((r) => r?.some((c) => cellText(c)))?.find((c) => cellText(c)) ?? '');
    const nonEmpty = sh.rows.filter((r) => r?.some((c) => cellText(c)));
    if (first.startsWith('applied filters') && !nonEmpty.slice(1).some((r) => r.some((c) => parseNumber(c) !== null)))
      return 'This export is empty: it only contains the “Applied filters” text, no data. Re-run the export in the source report.';
    if (has('capacitystatus') || has('capacity count'))
      return 'Capacity summary (available vs unavailable slots): not used by the app. It is a company total with no store or week.';
    if (has('scheduled appointments by type'))
      return 'Scheduled appointments by type (a company total): not used. The appointment-level export (HCAppointments) has the detail the app uses.';
    if (has('lead count', 'leads converted'))
      return 'Lead category summary: not used by the app.';
    if (has('stores at risk') || (has('weeks out') && top.includes('utilization')))
      return 'Capacity / utilization export: not used by the app yet. The app reads LTR, comments, appointments and subscriptions.';
    if (/^recent customer experience/i.test(sh.name.trim()) || top.some((x) => x.startsWith('recent customer experience')))
      return 'Medallia Express Report (recent comments): not needed. The LTR Tracker and the Medallia Responses export carry the same surveys and comments.';
  }
  return null;
}

// ───────────────────────── entry point ─────────────────────────
export function parseFile(req: ParseRequest): ParsedFile {
  const t0 = performance.now();
  const base: ParsedFile = { fileId: req.fileId, name: req.name, size: req.buffer.byteLength, sheets: [], candidate: null, headers: [], ms: 0 };
  try {
    // Read once; detect from the top rows of each sheet; fully convert only the sheets we use.
    const book = openBook(req.name, req.buffer);
    const sheets: Sheet[] = book.names.map((n) => ({ name: n, rows: book.head(n, 60) }));
    base.sheets = book.names;
    let cand: Candidate | null = null;
    const skip = req.force ? null : notUsedReason(sheets);
    if (skip) return { ...base, error: skip, ms: performance.now() - t0 };
    if (req.force) {
      const sheet = sheets.find((s) => s.name === req.force!.sheet) ?? sheets[0];
      const { map, missing } = matchFields(sheet.rows[req.force.headerIndex] ?? [], SPEC_BY_KIND[req.force.kind], req.force.mapping);
      cand = { kind: req.force.kind, sheet: sheet.name, headerIndex: req.force.headerIndex, map, missing, score: 0 };
    } else {
      cand = detectCandidates(req.name, sheets, req.remembered)[0] ?? null;
      const wide = detectWideAnalytics(sheets, req.name, req.today ?? todayISO(), req.fyStart);
      if (wide && (!cand || cand.missing.length > 0)) {
        const report = newReport('medallia-analytics');
        const ctx: Ctx = { fileName: req.name, fyStart: req.fyStart, rules: req.rules, salt: req.salt, originals: [], report };
        const { aw, range } = buildAnalyticsWide(ctx, wide, req.today ?? todayISO());
        return {
          ...base,
          candidate: { kind: 'medallia-analytics', sheet: wide.sheet.name, headerIndex: wide.headerIndex, map: {}, missing: [], score: 99 },
          headers: (wide.sheet.rows[wide.headerIndex] ?? []).map(cellText),
          build: { kind: 'medallia-analytics', surveys: [], followups: [], stores: [], attributeWeekly: aw, originals: [], report, medalliaRange: range },
          ms: performance.now() - t0,
        };
      }
    }
    if (!cand) return { ...base, error: 'Could not recognise this file. None of the sheets has the expected columns.', ms: performance.now() - t0 };
    base.candidate = cand;
    base.headers = (sheets.find((s) => s.name === cand!.sheet)!.rows[cand.headerIndex] ?? []).map(cellText);
    if (cand.missing.length) return { ...base, ms: performance.now() - t0 };

    // A Tracker carries large irrelevant hidden sheets: convert only the ones we use.
    const TRACKER_EXTRA = /servicing selling stores|region divi|^detractors$|fiscal calendar/i;
    const wanted = [cand.sheet, ...(cand.kind === 'tracker' ? base.sheets.filter((n) => n !== cand!.sheet && TRACKER_EXTRA.test(n.trim())) : [])];
    const full: Sheet[] = wanted.map((n) => ({ name: n, rows: book.rows(n) }));
    const sheet = full.find((s) => s.name === cand!.sheet)!;

    const report = newReport(cand.kind);
    const ctx: Ctx = { fileName: req.name, fyStart: req.fyStart, rules: req.rules, salt: req.salt, originals: [], report };
    const body = sheet.rows.slice(cand.headerIndex + 1);
    const result: BuildResult = { kind: cand.kind, surveys: [], followups: [], stores: [], attributeWeekly: [], originals: ctx.originals, report };
    switch (cand.kind) {
      case 'tracker': {
        ctx.storeInfo = new Map();
        result.surveys = buildSurveys(ctx, body, cand.map, 'tracker');
        // Store→district from the Tracker's own sheets, when they carry it.
        for (const s of full) {
          if (!/servicing selling stores|region divi/i.test(s.name)) continue;
          const c = detectCandidates('', [s], req.remembered).find((x) => x.kind === 'store-map' && x.missing.length === 0);
          if (c) result.stores.push(...buildStores(ctx, s.rows.slice(c.headerIndex + 1), c.map, false));
        }
        report.storesFromSheets = result.stores.length;
        // Add name/city/state from the Export Data "Store" column; stores missing from the mapping stay unmapped.
        const byNo = new Map(result.stores.map((x) => [x.storeNo, x]));
        for (const [no, info] of ctx.storeInfo) {
          const st = byNo.get(no);
          if (st) Object.assign(st, { name: info.name, city: info.city, state: info.state, region: st.region || info.region });
          else result.stores.push({ storeNo: no, name: info.name, city: info.city, state: info.state, district: null, region: info.region });
        }
        const cal = full.find((x) => /^fiscal calendar$/i.test(x.name.trim()));
        const calCheck = cal ? checkFiscalCalendar(cal.rows, req.fyStart) : null;
        if (calCheck) {
          if (calCheck.mismatches.length) report.warnings.push(`“Fiscal Calendar” sheet disagrees with the app on ${calCheck.mismatches.length} item(s): ${calCheck.mismatches.slice(0, 4).join('; ')}.`);
          else report.info!.push(`“Fiscal Calendar” sheet matches the app’s calendar for all ${calCheck.checked} weeks of this fiscal year (dates, FQ, FM).`);
        }
        if (!report.storesFromSheets) report.warnings.push('No store→district mapping found in the Tracker’s “Servicing Selling Stores” / “Region Divison” sheets. Upload a mapping CSV.');
        // SM follow-up notes on the Tracker's "Detractors" sheet
        const det = full.find((s) => /^detractors$/i.test(s.name.trim()));
        if (det) {
          const c = detectCandidates('', [det], req.remembered).find((x) => x.kind === 'followup' && x.missing.length === 0);
          if (c) {
            const sub: Ctx = { ...ctx, report: newReport('followup') };
            result.followups = buildFollowups(sub, det.rows.slice(c.headerIndex + 1), c.map);
            for (const [k, n] of Object.entries(sub.report.redactions)) report.redactions[k] = (report.redactions[k] ?? 0) + n;
            report.redactionUncertain += sub.report.redactionUncertain;
            report.info!.push(`“Detractors” sheet: ${sub.report.rowsKept} SM follow-up row(s) read.`);
            const subDrops = Object.entries(sub.report.dropped);
            if (subDrops.length) report.warnings.push(`“Detractors” sheet: dropped ${subDrops.map(([k, n]) => `${n} (${k.toLowerCase()})`).join(', ')}.`);
            report.warnings.push(...sub.report.warnings.map((w) => `“Detractors” sheet: ${w}`));
          }
        }
        break;
      }
      case 'medallia-responses': result.surveys = buildSurveys(ctx, body, cand.map, 'medallia'); break;
      case 'commentary': result.surveys = buildSurveys(ctx, body, cand.map, 'commentary'); break;
      case 'followup':
        result.followups = buildFollowups(ctx, body, cand.map);
        if (/ltr[\s_-]*tracker/i.test(req.name) && /\.csv$/i.test(req.name))
          report.warnings.push('This file is named like the LTR Tracker but only has the Detractors tab: saving the Tracker as .csv keeps one sheet. It was read as follow-ups. For LTR, upload the Medallia Responses export or the original LTR_Tracker .xlsx.');
        break;
      case 'store-map': result.stores = buildStores(ctx, body, cand.map); break;
      case 'appointments': result.appointments = buildAppointments(ctx, body, cand.map); break;
      case 'subscriptions': { const s = buildSubscriptions(ctx, body, cand.map, req.today ?? todayISO()); result.subscriptionWeeks = s.weeks; result.subscriptionSnapshot = s.snapshot; break; }
      case 'leads': {
        result.leads = buildLeads(ctx, body, cand.map);
        const stamp = exportStamp(req.name);
        result.leadsThrough = addDays(stamp?.date ?? req.today ?? todayISO(), -1);
        break;
      }
      case 'transactions': { const t = buildTransactions(ctx, body, cand.map); result.subscriptionDays = t.days; result.subscriptionSnapshots = t.snapshots; result.subscriptionWeeks = t.weeks; break; }
      case 'medallia-analytics': result.attributeWeekly = buildAnalyticsLong(ctx, body, cand.map); break;
      case 'medallia-topics': {
        // Topic tables can sit anywhere in the sheet (two blocks for Top/Bottom), so read the whole sheet.
        const t = buildTopics(ctx, sheet.rows);
        result.medalliaTopics = t.topics;
        result.topicGuess = { ...topicGuessFromName(req.name), base: t.base };
        break;
      }
    }
    if (report.rowsKept === 0) report.warnings.push('No usable rows were found under the header row.');
    return { ...base, build: result, ms: performance.now() - t0 };
  } catch (e) {
    return { ...base, error: `Could not read this file: ${(e as Error).message}`, ms: performance.now() - t0 };
  }
}

