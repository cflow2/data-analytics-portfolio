import { diffDays, type ISODate } from '@/lib/dates';
import { detractorBand, type DetractorBand } from '@/lib/ltr';
import type { FollowUpRecord, FollowUpStatus, StoreRecord, SurveyRecord, ThemeTag } from '@/domain/types';
import { districtFor } from './ltr';
import { DEFAULT_FOLLOWUP_DAYS, followUpDue } from '@/domain/tracker';

export interface DetractorRow {
  id: string;
  date: ISODate;
  fw: number;
  storeNo: string;
  region: string;
  district: string;
  /** RedVest Associate from the appointment file, when loaded */
  associate?: string;
  score: number;
  band: DetractorBand;
  comment: string;
  rootCause: string | null;
  rootCauseSource?: ThemeTag['source'];
  followUp: FollowUpStatus;
  followUpId?: string;
  smInsight: string;
  /** the Tracker's Status dropdown, as typed */
  trackerStatus?: string;
  /** the root cause the store confirmed on the Tracker (Root Cause column) */
  smRootCause?: string;
  /** the Tracker's Follow-up Due date */
  dueDate?: ISODate;
  daysSince: number;
  /** no documented SM contact after the Follow-up Due date (the case's, else survey date + 2 business days) */
  overdue: boolean;
}

export function detractorRows(
  surveys: SurveyRecord[], followups: FollowUpRecord[], tags: Map<string, ThemeTag>,
  stores: Map<string, StoreRecord>, today: ISODate, dueDays = DEFAULT_FOLLOWUP_DAYS,
): DetractorRow[] {
  const fuBySurvey = new Map(followups.filter((f) => f.surveyId).map((f) => [f.surveyId!, f]));
  return surveys
    .filter((s) => s.ltr !== null && s.ltr < 9)
    .map((s) => {
      const fu = fuBySurvey.get(s.id);
      const tag = tags.get(s.id);
      const followUp: FollowUpStatus = fu?.status ?? 'Missing';
      const daysSince = Math.max(0, diffDays(today, s.date));
      return {
        id: s.id, date: s.date, fw: s.fw, storeNo: s.storeNo, region: s.region, district: districtFor(s.storeNo, stores), associate: s.associate,
        score: s.ltr!, band: detractorBand(s.ltr!)!, comment: s.comment, rootCause: tag?.primary ?? null, rootCauseSource: tag?.source,
        followUp, followUpId: fu?.id, smInsight: fu?.insights ?? '', daysSince,
        trackerStatus: fu?.trackerStatus, smRootCause: fu?.smRootCause, dueDate: fu?.dueDate ?? followUpDue(s.date, dueDays),
        overdue: followUp !== 'Documented' && today > (fu?.dueDate ?? followUpDue(s.date, dueDays)),
      };
    })
    .sort((a, b) => a.score - b.score || a.date.localeCompare(b.date));
}

export function rootCauseMix(rows: DetractorRow[]): { theme: string; count: number }[] {
  const m = new Map<string, number>();
  for (const r of rows) m.set(r.rootCause ?? 'untagged', (m.get(r.rootCause ?? 'untagged') ?? 0) + 1);
  return [...m].map(([theme, count]) => ({ theme, count })).sort((a, b) => b.count - a.count);
}

/** Copy-paste list for stores: detractors past their Follow-up Due date without documented SM contact. */
export function closedLoopText(rows: DetractorRow[], label: (storeNo: string) => string): string {
  const overdue = rows.filter((r) => r.overdue);
  if (!overdue.length) return 'All detractors have documented SM follow-up.';
  const byStore = new Map<string, DetractorRow[]>();
  for (const r of overdue) byStore.set(r.storeNo, [...(byStore.get(r.storeNo) ?? []), r]);
  const lines = ['HomeCare+ detractor follow-up needed (past the follow-up due date with no documented SM contact):', ''];
  for (const [store, rs] of [...byStore].sort()) {
    lines.push(`${label(store)}`);
    for (const r of rs) lines.push(`  • Survey ${r.id} · ${r.date} · score ${r.score} · follow-up: ${r.followUp} · ${r.daysSince} days ago`);
  }
  return lines.join('\n');
}

/** 0–8 surveys with no row on the Tracker's Detractors tab (no follow-up linked to them), newest first. */
export function notLogged(surveys: SurveyRecord[], followups: FollowUpRecord[], since: ISODate | null, until: ISODate | null = null): SurveyRecord[] {
  const linked = new Set(followups.filter((f) => f.surveyId).map((f) => f.surveyId!));
  return surveys
    .filter((s) => s.ltr !== null && s.ltr < 9 && !linked.has(s.id) && (!since || s.date >= since) && (!until || s.date <= until))
    .sort((a, b) => b.date.localeCompare(a.date) || a.storeNo.localeCompare(b.storeNo));
}

/** Earliest survey date on the Tracker's Detractors tab: where logging started. */
export function firstLoggedDate(followups: FollowUpRecord[]): ISODate | null {
  return followups.reduce<ISODate | null>((m, f) => (!m || f.date < m ? f.date : m), null);
}

const usDate = (d: ISODate) => { const [y, m, day] = d.split('-'); return `${Number(m)}/${Number(day)}/${y}`; };
const oneLine = (t: string) => t.replace(/[\t\r\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim();

/**
 * Tab-separated rows for the Tracker's Detractors tab, in its column order:
 * LL · Store · Score · Comment · Survey ID (columns A–E). No header row: paste into the first empty row.
 * `commentFor` returns the comment to use (the customer's original words when available).
 */
export function trackerPasteRows(rows: SurveyRecord[], commentFor: (s: SurveyRecord) => string): string {
  return rows.map((s) => [
    usDate(s.date),
    /^\d+$/.test(s.storeNo) ? String(Number(s.storeNo)) : s.storeNo,
    s.ltr ?? '',
    oneLine(commentFor(s)),
    /^\d+$/.test(s.id) ? s.id : '',
  ].join('\t')).join('\n');
}
