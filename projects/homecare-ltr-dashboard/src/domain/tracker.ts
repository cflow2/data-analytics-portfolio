/**
 * Detractor Tracker: the in-app version of the LTR Tracker's Detractors tab.
 * One case per 0–8 survey, keyed by Survey ID. Every edit records who and when, so a later Tracker import can merge
 * field by field (see analytics/tracker.ts).
 */
import { addDays, weekday, type ISODate } from '@/lib/dates';

/** The Tracker's Status values (decision of 12/5/2026). */
export const TRACKER_STATUSES = [
  'Pending SM Response',
  'Emailed SM - included ASMs',
  'Follow-up Sent',
  'SM Contacted Customer',
  'Resolved',
  'Unable to Reach - Closed',
] as const;

/** Statuses that mean the store reached the member (the case counts as Documented). "Unable to Reach" stays Email only. */
export const CONTACTED_STATUSES: ReadonlySet<string> = new Set(['SM Contacted Customer', 'Resolved']);

/** Follow-up Due = survey date (LL) + this many business days (Mon–Fri). Decision of 12/5/2026; editable in Settings. */
export const DEFAULT_FOLLOWUP_DAYS = 2;

/** `n` business days after `d` (Saturdays and Sundays skipped). */
export function addBusinessDays(d: ISODate, n: number): ISODate {
  let x = d;
  for (let k = 0; k < n;) {
    x = addDays(x, 1);
    const w = weekday(x);
    if (w !== 0 && w !== 6) k++;
  }
  return x;
}

export const followUpDue = (ll: ISODate, days = DEFAULT_FOLLOWUP_DAYS) => addBusinessDays(ll, days);

/** Fields a person edits on a case. */
export type TrackerField = 'sm' | 'smEmail' | 'status' | 'rootCause' | 'dueDate' | 'contactedOn' | 'insights';
export const TRACKER_FIELDS: TrackerField[] = ['sm', 'smEmail', 'status', 'rootCause', 'dueDate', 'contactedOn', 'insights'];
export const FIELD_LABEL: Record<TrackerField, string> = {
  sm: 'SM', smEmail: 'SM email', status: 'Status', rootCause: 'Root Cause', dueDate: 'Follow-up Due', contactedOn: 'Contacted On', insights: 'Insights',
};

/** Who changed a field and when (this device's name from Settings). */
export interface FieldStamp { at: string; by: string }

/** A field the app and the re-imported Tracker both changed since the last sync: the person picks one. */
export interface TrackerConflict { field: TrackerField; app: string; file: string; fileName: string; at: string }

export interface TrackerCase {
  /** = Survey ID */
  id: string;
  /** survey date (the Tracker's LL column) */
  ll: ISODate;
  fw: number;
  storeNo: string;
  region: string;
  score: number;
  /** redacted comment (as everywhere in the app); the customer's exact words stay in the originals table */
  comment: string;
  sm: string;
  smEmail: string;
  status: string;
  rootCause: string;
  dueDate: ISODate;
  /** '' until the store reaches the member */
  contactedOn: ISODate | '';
  insights: string;
  createdAt: string;
  createdBy: string;
  stamps: Partial<Record<TrackerField, FieldStamp>>;
  /** each field's value in the Tracker file at the last import (the base for the three-way merge) */
  synced?: Partial<Record<TrackerField, string>>;
  syncedAt?: string;
  syncedFrom?: string;
  /** last time the row was exported or copied for the shared workbook */
  exportedAt?: string;
  conflicts?: TrackerConflict[];
  demo?: boolean;
}

/** A store's SM and email, set by hand in Settings (wins over what the files say). */
export interface RosterEntry { storeNo: string; sm: string; email: string }

/** The Tracker's Detractors tab columns, in order: the ten it has today (A–J), then the new ones (K–O). */
export const TRACKER_COLUMNS = ['LL', 'Score', 'Comment', 'Store', 'SM', 'Insights', 'Region', 'FW', 'FQ', 'FP', 'Survey ID', 'Status', 'Root Cause', 'Follow-up Due', 'Contacted On'] as const;
