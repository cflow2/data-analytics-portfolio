/**
 * Detractor Tracker logic: logging surveys as cases, editing with who/when, the SM roster, KPIs, the three-way merge
 * with a re-imported LTR Tracker, and export rows in the Tracker's column order. Pure functions; tested in tracker.test.ts.
 */
import { diffDays, type ISODate } from '@/lib/dates';
import { fiscalMonth, fiscalQuarter } from '@/lib/fiscal';
import { followUpStatus } from '@/ingest/followup';
import { redact } from '@/ingest/redact';
import type { FollowUpRecord, FollowUpStatus, SurveyRecord } from '@/domain/types';
import {
  CONTACTED_STATUSES, DEFAULT_FOLLOWUP_DAYS, TRACKER_COLUMNS, TRACKER_FIELDS, followUpDue,
  type RosterEntry, type TrackerCase, type TrackerConflict, type TrackerField,
} from '@/domain/tracker';
import { median } from './followupAging';

// ───────── status and state ─────────

/** Follow-up status of a case: a Contacted On date makes it Documented; otherwise the Status and Insights decide. */
export function caseStatus(c: Pick<TrackerCase, 'status' | 'insights' | 'contactedOn'>): FollowUpStatus {
  if (c.contactedOn) return 'Documented';
  return followUpStatus(c.status, c.insights);
}

export type CaseState = 'contacted' | 'overdue' | 'open';
/** Row colour: contacted (green), overdue (red: past Follow-up Due without documented contact), else open (amber). */
export function caseState(c: TrackerCase, today: ISODate): CaseState {
  if (caseStatus(c) === 'Documented') return 'contacted';
  return today > c.dueDate ? 'overdue' : 'open';
}

/** Days open: blank once contacted. */
export const daysOpen = (c: TrackerCase, today: ISODate): number | null => (caseStatus(c) === 'Documented' ? null : Math.max(0, diffDays(today, c.ll)));

// ───────── SM roster ─────────

export interface RosterHit { sm: string; email: string; from: 'Settings' | 'tracker' | 'follow-up file' | '' }

/** Each store's SM and email: Settings first, then the latest case that names one, then the latest follow-up row. */
export function smRoster(overrides: RosterEntry[], cases: TrackerCase[], followups: FollowUpRecord[]): Map<string, RosterHit> {
  const m = new Map<string, RosterHit & { date: string }>();
  const offer = (storeNo: string, sm: string, email: string, date: string, from: RosterHit['from']) => {
    if (!sm.trim() && !email.trim()) return;
    const cur = m.get(storeNo);
    if (!cur || (cur.from === from && date > cur.date)) m.set(storeNo, { sm: sm.trim(), email: email.trim(), date, from });
    else if (cur.from === from && date === cur.date && !cur.email && email) cur.email = email.trim();
  };
  for (const f of followups) if (!m.has(f.storeNo) || m.get(f.storeNo)!.from === 'follow-up file') offer(f.storeNo, f.sm, '', f.date, 'follow-up file');
  for (const c of cases) {
    const cur = m.get(c.storeNo);
    if (cur && cur.from === 'follow-up file') m.delete(c.storeNo);
    offer(c.storeNo, c.sm, c.smEmail, c.ll, 'tracker');
  }
  for (const r of overrides) if (r.storeNo) m.set(r.storeNo, { sm: r.sm.trim(), email: r.email.trim(), date: '9999', from: 'Settings' });
  return new Map([...m].map(([k, v]) => [k, { sm: v.sm, email: v.email, from: v.from }]));
}

// ───────── logging and editing ─────────

/** 0–8 surveys with no case yet, newest first. */
export function inbox(surveys: SurveyRecord[], cases: Map<string, TrackerCase> | Set<string>): SurveyRecord[] {
  return surveys
    .filter((s) => s.ltr !== null && s.ltr <= 8 && !cases.has(s.id))
    .sort((a, b) => b.date.localeCompare(a.date) || a.storeNo.localeCompare(b.storeNo) || a.id.localeCompare(b.id));
}

/** A new case for a survey: SM from the roster, Follow-up Due = LL + the business-day rule. */
export function logSurvey(s: SurveyRecord, roster: Map<string, RosterHit>, by: string, now: string, dueDays = DEFAULT_FOLLOWUP_DAYS): TrackerCase {
  const r = roster.get(s.storeNo);
  const stamps: TrackerCase['stamps'] = { dueDate: { at: now, by } };
  if (r?.sm) stamps.sm = { at: now, by };
  if (r?.email) stamps.smEmail = { at: now, by };
  return {
    id: s.id, ll: s.date, fw: s.fw, storeNo: s.storeNo, region: s.region, score: s.ltr ?? 0, comment: s.comment,
    sm: r?.sm ?? '', smEmail: r?.email ?? '', status: '', rootCause: '', dueDate: followUpDue(s.date, dueDays), contactedOn: '', insights: '',
    createdAt: now, createdBy: by, stamps,
  };
}

/** Change one field, recording who and when. Filling Contacted On also sets the Status to "SM Contacted Customer" unless it already says contact happened. */
export function editCase(c: TrackerCase, field: TrackerField, value: string, by: string, now: string): TrackerCase {
  const v = field === 'insights' ? value : value.trim();
  if ((c[field] ?? '') === v) return c;
  const next: TrackerCase = { ...c, [field]: v, stamps: { ...c.stamps, [field]: { at: now, by } } };
  if (field === 'contactedOn' && v && !CONTACTED_STATUSES.has(c.status)) { next.status = 'SM Contacted Customer'; next.stamps.status = { at: now, by }; }
  return next;
}

/** Resolve a merge conflict by picking the app's or the file's value. */
export function resolveConflict(c: TrackerCase, field: TrackerField, pick: 'app' | 'file', by: string, now: string): TrackerCase {
  const k = (c.conflicts ?? []).find((x) => x.field === field);
  if (!k) return c;
  const rest = (c.conflicts ?? []).filter((x) => x.field !== field);
  const base: TrackerCase = { ...c, conflicts: rest.length ? rest : undefined };
  return pick === 'file' ? editCase(base, field, k.file, by, now) : { ...base, stamps: { ...c.stamps, [field]: { at: now, by } } };
}

// ───────── the rest of the app reads cases as follow-up rows ─────────

export const TRACKER_SOURCE = 'Detractor Tracker (app)';

export function caseToFollowUp(c: TrackerCase, imported?: FollowUpRecord): FollowUpRecord {
  return {
    id: `case-${c.id}`, surveyId: c.id, surveyIdFrom: 'file', date: c.ll, fw: c.fw, score: c.score, comment: c.comment, storeNo: c.storeNo,
    sm: c.sm, insights: c.insights, region: c.region, status: caseStatus(c),
    trackerStatus: c.status || undefined, smRootCause: c.rootCause || undefined, dueDate: c.dueDate, contactedOn: c.contactedOn || undefined,
    // keep the upload history of the imported row, so cases seeded from an old Tracker stay timed
    firstSeenOn: imported?.firstSeenOn, lastOpenSeenOn: imported?.lastOpenSeenOn, documentedOn: imported?.documentedOn,
    sourceFile: TRACKER_SOURCE, demo: c.demo,
  };
}

/** Imported follow-up rows, with every survey that has a case replaced by the case. */
export function overlayFollowups(imported: FollowUpRecord[], cases: TrackerCase[]): FollowUpRecord[] {
  if (!cases.length) return imported;
  const ids = new Set(cases.map((c) => c.id));
  const bySurvey = new Map(imported.filter((f) => f.surveyId).map((f) => [f.surveyId!, f]));
  return [...imported.filter((f) => !f.surveyId || !ids.has(f.surveyId)), ...cases.map((c) => caseToFollowUp(c, bySurvey.get(c.id)))];
}

// ───────── KPIs ─────────

export interface TrackerKpis { cases: number; open: number; overdue: number; notLogged: number; contactedPct: number | null; medianDaysToContact: number | null; timed: number }

/** Header tiles for the cases (already filtered to the range) and the inbox count for the same range. */
export function trackerKpis(cases: TrackerCase[], notLogged: number, today: ISODate): TrackerKpis {
  const states = cases.map((c) => caseState(c, today));
  const contacted = states.filter((s) => s === 'contacted').length;
  const timed = cases.filter((c) => c.contactedOn).map((c) => Math.max(0, diffDays(c.contactedOn as ISODate, c.ll)));
  return {
    cases: cases.length, open: cases.length - contacted, overdue: states.filter((s) => s === 'overdue').length, notLogged,
    contactedPct: cases.length ? (100 * contacted) / cases.length : null, medianDaysToContact: median(timed), timed: timed.length,
  };
}

// ───────── merge with a re-imported LTR Tracker ─────────

/** A follow-up row's values for the tracker fields ('' when the file has no such column or cell). */
function fileValues(f: FollowUpRecord): Partial<Record<TrackerField, string>> {
  return { sm: f.sm.trim(), insights: f.insights, status: f.trackerStatus ?? '', rootCause: f.smRootCause ?? '', dueDate: f.dueDate ?? '', contactedOn: f.contactedOn ?? '' };
}
const FILE_FIELDS: TrackerField[] = ['sm', 'status', 'rootCause', 'dueDate', 'contactedOn', 'insights'];

/** Insights typed in the app are compared after redaction, as the file's are redacted on import. */
const same = (field: TrackerField, app: string, file: string) => app === file || (field === 'insights' && redact(app).text.trim() === file.trim());

export interface MergeResult { cases: TrackerCase[]; created: number; updated: number; conflicts: number; unlinked: number }

/**
 * Merge follow-up rows from a Tracker file into the cases, field by field, using each field's value at the last import
 * as the base: only the app changed it → keep the app's; only the file changed it → take the file's; both changed it
 * (to different values) → a conflict for the person to resolve. Never-synced fields fill blanks from either side.
 * Rows without a linked survey can't be keyed and are counted, not merged. Returns only new or changed cases.
 */
export function mergeFromTracker(existing: Map<string, TrackerCase>, rows: FollowUpRecord[], fileName: string, now: string, dueDays = DEFAULT_FOLLOWUP_DAYS): MergeResult {
  const by = `Tracker import (${fileName})`;
  const out: TrackerCase[] = [];
  let created = 0, updated = 0, conflicts = 0, unlinked = 0;
  for (const f of rows) {
    if (!f.surveyId) { unlinked++; continue; }
    const fv = fileValues(f);
    const cur = existing.get(f.surveyId);
    if (!cur) {
      const stamps: TrackerCase['stamps'] = {};
      for (const k of FILE_FIELDS) if (fv[k]) stamps[k] = { at: now, by };
      const c: TrackerCase = {
        id: f.surveyId, ll: f.date, fw: f.fw, storeNo: f.storeNo, region: f.region, score: f.score ?? 0, comment: f.comment,
        sm: fv.sm!, smEmail: '', status: fv.status!, rootCause: fv.rootCause!, dueDate: fv.dueDate || followUpDue(f.date, dueDays), contactedOn: fv.contactedOn as ISODate | '',
        insights: fv.insights!, createdAt: now, createdBy: by, stamps, synced: fv, syncedAt: now, syncedFrom: fileName, exportedAt: now, demo: f.demo,
      };
      existing.set(c.id, c); out.push(c); created++;
      continue;
    }
    let c: TrackerCase = { ...cur, stamps: { ...cur.stamps } };
    const found: TrackerConflict[] = [];
    let changed = false;
    for (const k of FILE_FIELDS) {
      const a = (cur[k] ?? '') as string, file = fv[k] ?? '', base = cur.synced?.[k];
      if (same(k, a, file)) continue;
      const take = () => { c = { ...c, [k]: file, stamps: { ...c.stamps, [k]: { at: now, by } } }; changed = true; };
      if (base === undefined) { if (!a) take(); else if (file) found.push({ field: k, app: a, file, fileName, at: now }); }
      else if (file === base || (k === 'dueDate' && !file)) { /* the file didn't change it: keep the app's value */ }
      else if (same(k, a, base)) take();
      else found.push({ field: k, app: a, file, fileName, at: now });
    }
    const prior = (cur.conflicts ?? []).filter((x) => !found.some((y) => y.field === x.field));
    const allConflicts = [...prior, ...found];
    c = { ...c, synced: { ...cur.synced, ...fv }, syncedAt: now, syncedFrom: fileName, conflicts: allConflicts.length ? allConflicts : undefined };
    if (changed) updated++;
    conflicts += found.length;
    existing.set(c.id, c); out.push(c);
  }
  return { cases: out, created, updated, conflicts, unlinked };
}

// ───────── export in the Tracker's column order ─────────

const usDate = (d: string) => { if (!d) return ''; const [y, m, day] = d.split('-'); return `${Number(m)}/${Number(day)}/${y}`; };
const oneLine = (t: string) => t.replace(/[\t\r\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
/** Text Excel would read as a formula (= + - @) is kept as text with a leading apostrophe when pasted. */
export const guardFormula = (t: string) => (/^[=+\-@]/.test(t) ? `'${t}` : t);
const regionNo = (r: string) => { const m = /^R(\d+)$/.exec(r); return m ? Number(m[1]) : r; };
const storeNum = (s: string) => (/^\d+$/.test(s) ? Number(s) : s);

export type ExportCell = string | number | { date: ISODate };

/** One row per case, columns as TRACKER_COLUMNS. `textFor` gives the comment/insights to write (the original words when available). */
export function trackerRows(cases: TrackerCase[], textFor: (c: TrackerCase, field: 'comment' | 'insights') => string = (c, f) => c[f]): ExportCell[][] {
  return [...cases].sort((a, b) => a.ll.localeCompare(b.ll) || a.storeNo.localeCompare(b.storeNo) || a.id.localeCompare(b.id)).map((c) => [
    { date: c.ll }, c.score, oneLine(textFor(c, 'comment')), storeNum(c.storeNo), c.sm, oneLine(textFor(c, 'insights')), regionNo(c.region), c.fw, fiscalQuarter(c.fw), fiscalMonth(c.fw),
    c.id, c.status, c.rootCause, c.dueDate ? { date: c.dueDate } : '', c.contactedOn ? { date: c.contactedOn } : '',
  ]);
}

/** Tab-separated rows for pasting into the shared workbook (no header; dates M/D/YYYY; formula-like text guarded). */
export function trackerTsv(rows: ExportCell[][]): string {
  return rows.map((r) => r.map((v) => (typeof v === 'object' ? usDate(v.date) : typeof v === 'number' ? String(v) : guardFormula(v))).join('\t')).join('\n');
}

export const TRACKER_HEADER = [...TRACKER_COLUMNS];
export { TRACKER_FIELDS };
