import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { db } from '@/db/db';
import { useLive } from '@/hooks/useLive';
import { DEFAULT_TAXONOMY, type ThemeDef } from '@/domain/taxonomy';
import { normalizeApptId } from '@/ingest/normalize';
import { buildStoreDirectory } from '@/domain/geo';
import { overlayFollowups } from '@/analytics/tracker';
import type { RosterEntry, TrackerCase } from '@/domain/tracker';
import type {
  AppointmentRecord, AttributeWeekly, MedalliaTopic, FollowUpRecord, ImportedFile, LeadershipQuestion, LeadRecord, StoreRecord, SubscriptionDay, SubscriptionSnapshot, SubscriptionWeek, SurveyRecord, ThemeTag, WeekMeta,
} from '@/domain/types';

export interface Dataset {
  surveys: SurveyRecord[];
  /** HomeCare+ subscriptions and completed appointments by store and week (latest export) */
  subscriptionWeeks: SubscriptionWeek[];
  /** one per subscription export, for day-over-day change */
  subscriptionSnapshots: SubscriptionSnapshot[];
  /** subscriptions sold per store per business day (raw transaction export) */
  subscriptionDays: SubscriptionDay[];
  /** product leads by Lead Create Date (HomeCare+ leads export) */
  leads: LeadRecord[];
  /** the leads export's data-through date; null for demo data or before the first import */
  leadsThrough: string | null;
  /** every associate in the appointment file, sorted */
  associates: string[];
  /** appointment file rows by normalized Appointment ID */
  appointments: Map<string, AppointmentRecord>;
  /** follow-up rows: the imported files' rows, with every survey that has a Detractor Tracker case replaced by the case */
  followups: FollowUpRecord[];
  /** the follow-up rows as imported (before the tracker overlay) */
  importedFollowups: FollowUpRecord[];
  /** Detractor Tracker cases by Survey ID */
  trackerCases: Map<string, TrackerCase>;
  /** store SMs and emails set by hand in Settings */
  smRoster: RosterEntry[];
  stores: Map<string, StoreRecord>;
  tags: Map<string, ThemeTag>;
  tagList: ThemeTag[];
  attributeWeekly: AttributeWeekly[];
  /** Medallia Text Analytics topics by week and division (comparison only) */
  medalliaTopics: MedalliaTopic[];
  weeks: Map<number, WeekMeta>;
  files: ImportedFile[];
  taxonomy: ThemeDef[];
  questions: LeadershipQuestion[];
}

interface DatasetState { data: Dataset | undefined; loading: boolean; error: Error | null }
const Ctx = createContext<DatasetState>({ data: undefined, loading: true, error: null });

/** Loads the whole (local, modest-size) dataset once and keeps it live; screens compute from memory. */
export function DatasetProvider({ children }: { children: ReactNode }) {
  const q = useLive(async () => {
    const [surveys, appointments, subscriptionWeeks, subscriptionSnapshots, followups, stores, tagList, attributeWeekly, weeks, files, tax, questions, medalliaTopics, subscriptionDays, leads, leadsThrough, trackerCases, smRoster] = await Promise.all([
      db.surveys.toArray(), db.appointments.toArray(), db.subscriptionWeeks.toArray(), db.subscriptionSnapshots.toArray(), db.followups.toArray(), db.stores.toArray(), db.tags.toArray(),
      db.attributeWeekly.toArray(), db.weeks.toArray(), db.files.orderBy('importedAt').reverse().toArray(),
      db.kv.get('taxonomy'), db.questions.toArray(), db.medalliaTopics.toArray(), db.subscriptionDays.toArray(), db.leads.toArray(), db.kv.get('leadsThrough'), db.trackerCases.toArray(), db.kv.get('smRoster'),
    ]);
    const taxonomy = (tax?.value as ThemeDef[] | undefined) ?? DEFAULT_TAXONOMY;
    // RedVest Associate joined by Appointment ID (the appointment file can be loaded before or after the Tracker).
    // Job ID and customer contact fill in from the appointment file when the survey doesn't carry them.
    const byId = new Map(appointments.map((a) => [a.id, a]));
    // Fallback when a survey has no Appointment ID (or it isn't in the file): the Job ID, when only one appointment has it.
    const byJob = new Map<string, AppointmentRecord | null>();
    for (const a of appointments) if (a.jobId) { const k = a.jobId.trim().toUpperCase(); byJob.set(k, byJob.has(k) && byJob.get(k)?.associate !== a.associate ? null : a); }
    if (byId.size) for (const s of surveys) {
      const a = (s.appointmentId ? byId.get(normalizeApptId(s.appointmentId)) : undefined) ?? (s.jobId ? byJob.get(s.jobId.trim().toUpperCase()) ?? undefined : undefined);
      if (!a) continue;
      if (a.associate) s.associate = a.associate;
      s.jobId ||= a.jobId;
      s.customerName ||= a.customerName;
      s.customerPhone ||= a.customerPhone;
      if (!s.storeNo && a.storeNo) s.storeNo = a.storeNo;
    }
    // A survey without a store number takes it from its follow-up row (same survey ID).
    const fuStore = new Map(followups.filter((f) => f.surveyId && f.storeNo).map((f) => [f.surveyId!, f.storeNo]));
    for (const s of surveys) if (!s.storeNo && fuStore.has(s.id)) s.storeNo = fuStore.get(s.id)!;
    return { trackerCaseList: trackerCases, smRoster: (smRoster?.value as RosterEntry[] | undefined) ?? [], surveys, appointments: byId, subscriptionWeeks, subscriptionSnapshots, subscriptionDays, leads, leadsThrough: (leadsThrough?.value as string | undefined) ?? null, associates: [...new Set(appointments.map((a) => a.associate).filter(Boolean))].sort(), followups, stores, tagList, attributeWeekly, weeks, files, taxonomy, questions, medalliaTopics };
  }, []);
  const data = useMemo<Dataset | undefined>(() => q.data && {
    ...q.data,
    // Store names from every file: stores table first, then the subscription export's names; numbers-only stores too.
    stores: buildStoreDirectory(q.data.stores, q.data.subscriptionWeeks,
      [...q.data.surveys, ...q.data.followups, ...[...q.data.appointments.values()].map((a) => ({ storeNo: a.storeNo }))]),
    followups: overlayFollowups(q.data.followups, q.data.trackerCaseList),
    importedFollowups: q.data.followups,
    trackerCases: new Map(q.data.trackerCaseList.map((c) => [c.id, c])),
    tags: new Map(q.data.tagList.map((t) => [t.recordId, t])),
    weeks: new Map(q.data.weeks.map((w) => [w.fw, w])),
  }, [q.data]);
  return <Ctx.Provider value={{ data, loading: q.loading && !q.data, error: q.error }}>{children}</Ctx.Provider>;
}

export function useDataset(): DatasetState {
  return useContext(Ctx);
}
