import Dexie, { type EntityTable } from 'dexie';
import type { TrackerCase } from '@/domain/tracker';
import type { RecognitionRecord } from '@/domain/recognition';
import type {
  SurveyRecord, AppointmentRecord, FollowUpRecord, SubscriptionWeek, SubscriptionDay, SubscriptionSnapshot, LeadRecord, AttributeWeekly, StoreRecord, ThemeTag, OriginalText,
  ImportedFile, WeekMeta, LeadershipQuestion, KV, MedalliaTopic,
} from '@/domain/types';

export class HomeCareDB extends Dexie {
  surveys!: EntityTable<SurveyRecord, 'id'>;
  followups!: EntityTable<FollowUpRecord, 'id'>;
  /** Appointment ID → RedVest Associate (from the appointment file) */
  appointments!: EntityTable<AppointmentRecord, 'id'>;
  /** HomeCare+ subscriptions and completed appointments by store and fiscal week (latest export) */
  subscriptionWeeks!: EntityTable<SubscriptionWeek, 'id'>;
  /** one per subscription export: current/prior week by store, for “yesterday” and same-point-last-week */
  subscriptionSnapshots!: EntityTable<SubscriptionSnapshot, 'id'>;
  /** subscriptions sold by store and business day (raw transaction export) */
  subscriptionDays!: EntityTable<SubscriptionDay, 'id'>;
  /** product leads created on visits (HomeCare+ leads export) */
  leads!: EntityTable<LeadRecord, 'id'>;
  /** Detractor Tracker cases (one per 0–8 survey, keyed by Survey ID) */
  trackerCases!: EntityTable<TrackerCase, 'id'>;
  /** InVested recognitions drafted, sent or skipped (keyed by Survey ID) */
  recognitions!: EntityTable<RecognitionRecord, 'id'>;
  attributeWeekly!: EntityTable<AttributeWeekly, 'id'>;
  /** Medallia Text Analytics topics by fiscal week and division (comparison only) */
  medalliaTopics!: EntityTable<MedalliaTopic, 'id'>;
  stores!: EntityTable<StoreRecord, 'storeNo'>;
  tags!: EntityTable<ThemeTag, 'recordId'>;
  /** Unredacted text. Only read by the "Show original" toggle; never exported to AI or WBR. */
  originals!: Dexie.Table<OriginalText, [string, string]>;
  files!: EntityTable<ImportedFile, 'id'>;
  weeks!: EntityTable<WeekMeta, 'fw'>;
  questions!: EntityTable<LeadershipQuestion, 'id'>;
  /** settings, column mappings, WBR drafts, AI cache, etc. */
  kv!: EntityTable<KV, 'key'>;

  constructor(name = 'homecare-ltr') {
    super(name);
    this.version(1).stores({
      surveys: 'id, fw, date, storeNo, region, sourceFile, demo',
      calls: 'id, fw, date, caseNo, driverNorm, isAssociate, storeNo, sourceFile, demo',
      followups: 'id, fw, surveyId, storeNo, sourceFile, demo',
      attributeWeekly: 'id, fw, attr',
      stores: 'storeNo, region, district',
      tags: 'recordId, channel, fw, primary, source',
      originals: '[recordId+field], recordId',
      files: 'id, kind, importedAt',
      weeks: 'fw',
      signals: 'id, theme, firstSeenFw',
      questions: 'id, fw, answered',
      escalations: 'callId, status',
      kv: 'key',
    });
    // v2: the app reports LTR from surveys only. Contact-center calls, their tags, original notes, escalations,
    // the cross-channel signal register and Loyalty Cases file records are deleted once.
    this.version(2).stores({ calls: null, escalations: null, signals: null }).upgrade(async (tx) => {
      const callIds = (await tx.table('tags').where('channel').equals('call').primaryKeys()) as string[];
      await tx.table('tags').where('channel').equals('call').delete();
      if (callIds.length) await tx.table('originals').where('recordId').anyOf(callIds).delete();
      await tx.table('originals').filter((o: { field: string }) => o.field === 'notes').delete();
      await tx.table('files').where('kind').equals('loyalty-cases').delete();
      await tx.table('kv').where('key').startsWith('wbr:').delete(); // WBR Builder drafts
    });
    // v3: appointment file (associate filter)
    this.version(3).stores({ appointments: 'id, associate, storeNo, fw, jobId' });
    // v4: subscription exports
    this.version(4).stores({ subscriptionWeeks: 'id, fy, fw, storeNo, region', subscriptionSnapshots: 'id, through, fw' });
    // v5: Medallia Text Analytics topic exports (one per division and week)
    this.version(5).stores({ medalliaTopics: 'id, fw, division' });
    // v6: daily subscription sales from the raw transaction export
    this.version(6).stores({ subscriptionDays: 'id, date, fw, storeNo' });
    // v7: product leads by day
    this.version(7).stores({ leads: 'id, date, fw, storeNo' });
    // v8: the in-app Detractor Tracker
    this.version(8).stores({ trackerCases: 'id, ll, fw, storeNo, status' });
    // v9: InVested recognitions
    this.version(9).stores({ recognitions: 'id, fw, status' });
  }
}

export const db = new HomeCareDB();

export const DATA_TABLES = [
  'surveys', 'appointments', 'subscriptionWeeks', 'subscriptionSnapshots', 'subscriptionDays', 'leads', 'trackerCases', 'recognitions', 'medalliaTopics', 'followups', 'attributeWeekly', 'stores', 'tags', 'originals', 'files',
  'weeks', 'questions', 'kv',
] as const;
export type DataTable = (typeof DATA_TABLES)[number];
