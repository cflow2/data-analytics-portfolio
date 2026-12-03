/**
 * Follow-up aging and store responsiveness: how long detractors stay open, and how quickly each store reaches the
 * member. Pure functions; the Follow-up Aging screen renders them.
 */
import { diffDays, type ISODate } from '@/lib/dates';
import type { FollowUpRecord, FollowUpStatus, StoreRecord, SurveyRecord, ThemeTag } from '@/domain/types';
import { detractorRows, type DetractorRow } from './detractors';

export interface CaseRow extends DetractorRow {
  /** a row for this survey exists on the Tracker's Detractors tab */
  logged: boolean;
  open: boolean;
  /** days from the survey to documented contact; null when it can't be timed */
  contactDays: number | null;
  /** true when the Tracker's Contacted On date gave the day; false when it is "by" the upload that first showed it */
  contactExact: boolean;
}

/**
 * Days from the survey to documented contact.
 *  - Contacted On (Tracker column) gives the exact day.
 *  - Otherwise the upload history: the row was seen open on an earlier upload and Documented on a later one, so contact
 *    happened by that later upload's data date. Rows that were already Documented the first time the app saw them
 *    can't be timed and are left out.
 */
export function contactTiming(f: FollowUpRecord | undefined, surveyDate: ISODate): { days: number; exact: boolean } | null {
  if (!f || f.status !== 'Documented') return null;
  if (f.contactedOn) return { days: Math.max(0, diffDays(f.contactedOn, surveyDate)), exact: true };
  if (f.documentedOn && f.lastOpenSeenOn && f.lastOpenSeenOn < f.documentedOn) return { days: Math.max(0, diffDays(f.documentedOn, surveyDate)), exact: false };
  return null;
}

export function followupCases(
  surveys: SurveyRecord[], followups: FollowUpRecord[], tags: Map<string, ThemeTag>, stores: Map<string, StoreRecord>, today: ISODate,
): CaseRow[] {
  const bySurvey = new Map(followups.filter((f) => f.surveyId).map((f) => [f.surveyId!, f]));
  return detractorRows(surveys, followups, tags, stores, today).map((r) => {
    const f = bySurvey.get(r.id);
    const t = contactTiming(f, r.date);
    return { ...r, logged: !!f, open: r.followUp !== 'Documented', contactDays: t?.days ?? null, contactExact: t?.exact ?? false };
  });
}

export const AGE_BUCKETS: { label: string; max: number }[] = [
  { label: '0–2 days', max: 2 }, { label: '3–7 days', max: 7 }, { label: '8–14 days', max: 14 }, { label: '15–30 days', max: 30 }, { label: '31+ days', max: Infinity },
];

/** Where an open case stands: not on the Tracker at all, on it with nothing recorded, or emailed with no contact yet. */
export type OpenKind = 'Not logged' | 'No follow-up recorded' | 'Email only';
export const OPEN_KINDS: OpenKind[] = ['Not logged', 'No follow-up recorded', 'Email only'];
export function openKind(c: Pick<CaseRow, 'logged' | 'followUp'>): OpenKind {
  if (!c.logged) return 'Not logged';
  return c.followUp === 'Email only' ? 'Email only' : 'No follow-up recorded';
}

/** Open cases by age, split by where they stand. */
export function agingBuckets(cases: CaseRow[]): { label: string; counts: Record<OpenKind, number>; total: number }[] {
  const out = AGE_BUCKETS.map((b) => ({ label: b.label, counts: { 'Not logged': 0, 'No follow-up recorded': 0, 'Email only': 0 } as Record<OpenKind, number>, total: 0 }));
  for (const c of cases) {
    if (!c.open) continue;
    const i = AGE_BUCKETS.findIndex((b) => c.daysSince <= b.max);
    out[i].counts[openKind(c)]++;
    out[i].total++;
  }
  return out;
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export type GroupBy = 'store' | 'district' | 'region';
export interface GroupRow {
  key: string;
  region: string;
  district: string;
  cases: number;
  logged: number;
  documented: number;
  documentedPct: number;
  open: number;
  overdue: number;
  /** days the oldest open case has been open; null when none is open */
  oldestOpen: number | null;
  /** median days to documented contact over the timed cases */
  medianContact: number | null;
  timed: number;
  /** every timed case has an exact Contacted On date */
  allExact: boolean;
}

/** Responsiveness by store, district or region; most overdue first. */
export function responsiveness(cases: CaseRow[], by: GroupBy): GroupRow[] {
  const keyOf = (c: CaseRow) => (by === 'store' ? c.storeNo : by === 'district' ? c.district || 'Unmapped' : c.region || 'Unmapped');
  const groups = new Map<string, CaseRow[]>();
  for (const c of cases) groups.set(keyOf(c), [...(groups.get(keyOf(c)) ?? []), c]);
  return [...groups].map(([key, cs]) => {
    const open = cs.filter((c) => c.open);
    const timed = cs.filter((c) => c.contactDays !== null);
    const documented = cs.length - open.length;
    return {
      key, region: cs[0].region, district: cs[0].district,
      cases: cs.length, logged: cs.filter((c) => c.logged).length, documented, documentedPct: (100 * documented) / cs.length,
      open: open.length, overdue: cs.filter((c) => c.overdue).length,
      oldestOpen: open.length ? Math.max(...open.map((c) => c.daysSince)) : null,
      medianContact: median(timed.map((c) => c.contactDays!)), timed: timed.length, allExact: timed.length > 0 && timed.every((c) => c.contactExact),
    };
  }).sort((a, b) => b.overdue - a.overdue || (b.oldestOpen ?? -1) - (a.oldestOpen ?? -1) || a.documentedPct - b.documentedPct || a.key.localeCompare(b.key, undefined, { numeric: true }));
}

export interface AgingSummary {
  cases: number;
  open: number;
  overdue: number;
  documentedPct: number | null;
  medianContact: number | null;
  timed: number;
  allExact: boolean;
  /** share of timed cases contacted within 2 days */
  within2Pct: number | null;
}

export function agingSummary(cases: CaseRow[]): AgingSummary {
  const timed = cases.filter((c) => c.contactDays !== null);
  const open = cases.filter((c) => c.open).length;
  return {
    cases: cases.length, open, overdue: cases.filter((c) => c.overdue).length,
    documentedPct: cases.length ? (100 * (cases.length - open)) / cases.length : null,
    medianContact: median(timed.map((c) => c.contactDays!)), timed: timed.length, allExact: timed.length > 0 && timed.every((c) => c.contactExact),
    within2Pct: timed.length ? (100 * timed.filter((c) => c.contactDays! <= 2).length) / timed.length : null,
  };
}

export const STATUS_ORDER: FollowUpStatus[] = ['Missing', 'Email only', 'Documented'];
