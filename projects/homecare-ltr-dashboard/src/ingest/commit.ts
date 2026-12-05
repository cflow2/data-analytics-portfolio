/** Writes parsed records into IndexedDB: dedupes, merges sources, honours locked weeks, cross-checks follow-ups. */
import { todayISO, type ISODate } from '@/lib/dates';
import { db as defaultDb, type HomeCareDB } from '@/db/db';
import { countsForLtr, isTrackerRecord } from '@/domain/survey';
import type { FollowUpRecord, OriginalText, StoreRecord, SubscriptionWeek, SurveyRecord } from '@/domain/types';
import { normalizeApptId, textKey } from './normalize';
import type { FollowUpCheck, ParsedFile, TopicMeta, ValidationReport } from './types';
import { surveyDivision } from '@/analytics/ltr';
import { countsOff } from '@/analytics/medalliaTopics';
import { mergeFromTracker } from '@/analytics/tracker';
import { DEFAULT_FOLLOWUP_DAYS } from '@/domain/tracker';

export async function lockedWeeks(database: HomeCareDB = defaultDb): Promise<Set<number>> {
  return new Set((await database.weeks.toArray()).filter((w) => w.locked).map((w) => w.fw));
}

const surveyKey = (s: Pick<SurveyRecord, 'date' | 'storeNo' | 'ltr'>) => `${s.date}|${s.storeNo}|${s.ltr}`;

/** Copy attributes / comment from a secondary-source record into the matched record. */
function mergeInto(target: SurveyRecord, from: SurveyRecord): boolean {
  let changed = false;
  if (from.attrs) {
    target.attrs ??= {};
    for (const [k, v] of Object.entries(from.attrs)) {
      if (target.attrs[k as keyof typeof target.attrs] === undefined) { target.attrs[k as keyof typeof target.attrs] = v; changed = true; }
    }
  }
  if (!target.comment && from.comment) { target.comment = from.comment; target.redactionUncertain = from.redactionUncertain; changed = true; }
  if (!target.appointmentId && from.appointmentId) { target.appointmentId = from.appointmentId; changed = true; }
  for (const k of ['jobId', 'customerName', 'customerPhone'] as const) if (!target[k] && from[k]) { target[k] = from[k]; changed = true; }
  if (!target.division && from.division) { target.division = from.division; changed = true; }
  if (!target.topics?.length && from.topics?.length) { target.topics = from.topics; changed = true; }
  return changed;
}

export async function followupCheck(fw: number, database: HomeCareDB = defaultDb): Promise<FollowUpCheck> {
  const [surveys, fus] = await Promise.all([
    database.surveys.where('fw').equals(fw).toArray(),
    database.followups.where('fw').equals(fw).toArray(),
  ]);
  const dets = surveys.filter((s) => countsForLtr(s) && s.ltr !== null && s.ltr < 9);
  const linked = new Map(fus.filter((f) => f.surveyId).map((f) => [f.surveyId!, f]));
  const missing = dets.filter((d) => !linked.has(d.id) || linked.get(d.id)!.status === 'Missing')
    .map((d) => ({ surveyId: d.id, date: d.date, storeNo: d.storeNo, score: d.ltr }));
  const matched = dets.map((d) => linked.get(d.id)).filter((f): f is FollowUpRecord => !!f);
  return {
    fw, trackerNonPromoters: dets.length, inFile: fus.length,
    documented: matched.filter((f) => f.status === 'Documented').length,
    emailOnly: matched.filter((f) => f.status === 'Email only').length,
    missing,
  };
}

export interface LinkStats {
  /** linked by the file's Survey ID column */
  byId: number;
  /** linked by week + store + score (+ date) */
  byMatch: number;
  /** Survey ID not among the loaded surveys and no store/score match: kept, links when that survey loads */
  idNotLoaded: number;
  /** the Survey ID's survey has a different store or score than the follow-up row (likely a typo in the row) */
  disagreements: { surveyId: string; date: ISODate; rowStore: string; rowScore: number | null; surveyStore: string; surveyScore: number | null }[];
}

/**
 * Link follow-up rows to surveys.
 *  1. A Survey ID from the file wins when that survey is loaded (any week). Store/score differences are reported.
 *  2. Otherwise: same week + store + score, preferring the same date.
 *  3. A Survey ID that matches nothing loaded is kept, so the row links when that survey arrives.
 */
export function linkFollowups(fus: FollowUpRecord[], weekSurveys: SurveyRecord[], byId: Map<string, SurveyRecord>): LinkStats {
  const stats: LinkStats = { byId: 0, byMatch: 0, idNotLoaded: 0, disagreements: [] };
  const dets = weekSurveys.filter((s) => countsForLtr(s) && s.ltr !== null && s.ltr < 9);
  const taken = new Set<string>();
  const pending: FollowUpRecord[] = [];
  for (const f of fus) {
    const fileId = f.surveyIdFrom === 'file' ? f.surveyId : undefined;
    const s = fileId ? byId.get(fileId) : undefined;
    if (fileId && s && !taken.has(fileId)) {
      taken.add(fileId); stats.byId++;
      if (s.storeNo !== f.storeNo || s.ltr !== f.score) {
        stats.disagreements.push({ surveyId: fileId, date: f.date, rowStore: f.storeNo, rowScore: f.score, surveyStore: s.storeNo, surveyScore: s.ltr });
      }
    } else pending.push(f);
  }
  for (const f of pending) {
    const pool = dets.filter((d) => d.fw === f.fw && d.storeNo === f.storeNo && d.ltr === f.score && !taken.has(d.id));
    const hit = pool.find((d) => d.date === f.date) ?? (pool.length === 1 ? pool[0] : undefined);
    if (hit) { f.surveyId = hit.id; f.surveyIdFrom = 'match'; taken.add(hit.id); stats.byMatch++; }
    else if (f.surveyIdFrom === 'file') stats.idNotLoaded++;
  }
  return stats;
}

/**
 * The data date of an upload: a Tracker's latest survey date (it is exported daily), else today.
 * Never later than today.
 */
export function observedOn(b: { kind: string; surveys: { date: ISODate }[] }, today: ISODate = todayISO()): ISODate {
  const latest = b.kind === 'tracker' ? b.surveys.reduce<ISODate | null>((m, s) => (!m || s.date > m ? s.date : m), null) : null;
  return latest && latest < today ? latest : today;
}

/**
 * Keep each follow-up's upload history: when it was first seen, the last time it was still open, and when it was
 * first seen Documented. Lets the app time contact (to the precision of how often the Tracker is uploaded).
 */
export function carryHistory(fus: FollowUpRecord[], prev: (FollowUpRecord | undefined)[], on: ISODate): void {
  fus.forEach((f, i) => {
    const p = prev[i];
    f.firstSeenOn = p?.firstSeenOn && p.firstSeenOn < on ? p.firstSeenOn : on;
    if (f.status === 'Documented') {
      f.lastOpenSeenOn = p?.lastOpenSeenOn;
      f.documentedOn = p?.documentedOn && p.documentedOn <= on ? p.documentedOn : on;
    } else {
      f.lastOpenSeenOn = p?.lastOpenSeenOn && p.lastOpenSeenOn > on ? p.lastOpenSeenOn : on;
      f.documentedOn = undefined;
    }
  });
}

export interface CommitOptions {
  database?: HomeCareDB;
  /** Medallia topics export: the division and fiscal week it covers (chosen on the file card) */
  topicMeta?: TopicMeta;
}

export async function commitParsed(parsed: ParsedFile, opts: CommitOptions = {}): Promise<ValidationReport> {
  const database = opts.database ?? defaultDb;
  const b = parsed.build;
  if (!b) throw new Error('Nothing to import: the file has not been parsed or still needs a column mapping.');
  const report: ValidationReport = structuredClone(b.report);
  const locked = await lockedWeeks(database);
  let lockedRows = 0;
  const notLocked = <T extends { fw: number }>(xs: T[]) => xs.filter((x) => (locked.has(x.fw) ? (lockedRows++, false) : true));
  let originals: OriginalText[] = b.originals;
  const touchedWeeks = new Set<number>();
  const surveyStoreNos = new Set<string>();
  let linkedFollowups: FollowUpRecord[] = [];

  await database.transaction('rw', [database.surveys, database.followups, database.stores, database.attributeWeekly, database.originals, database.files, database.weeks, database.tags], async () => {
    // ── surveys ──
    if (b.surveys.length) {
      const incoming = notLocked(b.surveys);
      const fws = [...new Set(incoming.map((s) => s.fw))];
      const existing = (await database.surveys.where('fw').anyOf(fws).toArray());
      const byId = new Map(existing.map((s) => [s.id, s]));
      report.alreadyLoaded = incoming.filter((s) => byId.has(s.id)).length;
      let merged = 0;
      const puts: SurveyRecord[] = [];
      const deletes: string[] = [];
      if (b.kind === 'tracker') {
        // Fold earlier Medallia/commentary rows for the same survey into the Tracker record.
        const secondary = new Map<string, SurveyRecord[]>();
        const secByAppt = new Map<string, SurveyRecord[]>();
        const apptKey = (s: Pick<SurveyRecord, 'appointmentId' | 'date' | 'ltr'>) => `${normalizeApptId(s.appointmentId)}|${s.date}|${s.ltr}`;
        for (const s of existing) if (!isTrackerRecord(s)) {
          secondary.set(surveyKey(s), [...(secondary.get(surveyKey(s)) ?? []), s]);
          if (s.appointmentId) secByAppt.set(apptKey(s), [...(secByAppt.get(apptKey(s)) ?? []), s]);
        }
        const taken = new Set<string>();
        const takeFrom = (list: SurveyRecord[] | undefined) => { const x = list?.find((r) => !taken.has(r.id)); if (x) taken.add(x.id); return x; };
        for (const s of incoming) {
          const prev = byId.get(s.id);
          if (prev?.attrs && !s.attrs) s.attrs = prev.attrs;
          const sec = (s.appointmentId ? takeFrom(secByAppt.get(apptKey(s))) : undefined) ?? takeFrom(secondary.get(surveyKey(s)));
          if (sec) { mergeInto(s, sec); deletes.push(sec.id); merged++; }
          puts.push(s);
        }
        // A newer Tracker replaces the Tracker copy for the weeks it covers: Tracker surveys it no longer contains
        // (dated on or before its last survey) were removed upstream, so they are removed here too.
        const incomingIds = new Set(incoming.map((x) => x.id));
        const lastDate = incoming.reduce((m, x) => (x.date > m ? x.date : m), '');
        const gone = existing.filter((x) => x.source === 'tracker' && !incomingIds.has(x.id) && x.date <= lastDate);
        if (gone.length) {
          deletes.push(...gone.map((x) => x.id));
          const byFw: Record<number, number> = {};
          for (const x of gone) byFw[x.fw] = (byFw[x.fw] ?? 0) + 1;
          report.removedFromTracker = Object.entries(byFw).map(([fw, count]) => ({ fw: Number(fw), count })).sort((x, y) => x.fw - y.fw);
          report.warnings.push(`${gone.length} survey${gone.length === 1 ? '' : 's'} from an earlier Tracker ${gone.length === 1 ? 'is' : 'are'} no longer in this one and ${gone.length === 1 ? 'was' : 'were'} removed: ${report.removedFromTracker.map((r) => `FW${r.fw} ${r.count}`).join(', ')}. Those weeks' LTR may change.`);
          for (const x of gone) touchedWeeks.add(x.fw);
        }
      } else {
        const primary = existing.filter(isTrackerRecord);
        // One appointment can have more than one survey (repeat visits, a second household member), so an
        // appointment match also needs the same date and score, and each Tracker survey takes one match only.
        const apptKey = (s: Pick<SurveyRecord, 'appointmentId' | 'date' | 'ltr'>) => `${normalizeApptId(s.appointmentId)}|${s.date}|${s.ltr}`;
        const byAppt = new Map<string, SurveyRecord[]>();
        for (const s of primary) if (s.appointmentId) byAppt.set(apptKey(s), [...(byAppt.get(apptKey(s)) ?? []), s]);
        const byKey = new Map<string, SurveyRecord[]>();
        for (const s of primary) byKey.set(surveyKey(s), [...(byKey.get(surveyKey(s)) ?? []), s]);
        const byComment = new Map<string, SurveyRecord[]>();
        for (const s of primary) if (s.comment) { const k = `${s.date}|${s.ltr}|${textKey(s.comment)}`; byComment.set(k, [...(byComment.get(k) ?? []), s]); }
        const byDateScoreNoComment = new Map<string, SurveyRecord[]>();
        for (const s of primary) if (!s.comment) { const k = `${s.date}|${s.ltr}`; byDateScoreNoComment.set(k, [...(byDateScoreNoComment.get(k) ?? []), s]); }
        const used = new Set<string>();
        const remap = new Map<string, string>();
        for (const s of incoming) {
          let target = byId.get(s.id);
          if (target && !isTrackerRecord(target)) { puts.push(s); continue; } // same secondary row re-uploaded
          if (!target && s.appointmentId) target = byAppt.get(apptKey(s))?.find((x) => !used.has(x.id));
          if (!target && s.storeNo) target = byKey.get(surveyKey(s))?.find((x) => !used.has(x.id));
          if (!target && s.comment) target = byComment.get(`${s.date}|${s.ltr}|${textKey(s.comment)}`)?.find((x) => !used.has(x.id));
          if (!target && b.kind === 'commentary') {
            const pool = (byDateScoreNoComment.get(`${s.date}|${s.ltr}`) ?? []).filter((x) => !used.has(x.id));
            if (pool.length === 1) target = pool[0];
          }
          if (target) {
            used.add(target.id);
            if (mergeInto(target, s)) puts.push(target);
            remap.set(s.id, target.id);
            merged++;
          } else puts.push(s);
        }
        originals = originals.map((o) => (remap.has(o.recordId) ? { ...o, recordId: remap.get(o.recordId)! } : o));
      }
      report.merged = merged;
      if (deletes.length) {
        await database.surveys.bulkDelete(deletes);
        await database.tags.bulkDelete(deletes);
        await database.originals.where('recordId').anyOf(deletes).delete();
      }
      await database.surveys.bulkPut(puts);
      for (const s of incoming) { touchedWeeks.add(s.fw); if (s.storeNo) surveyStoreNos.add(s.storeNo); }
      // Make sure every store seen in the Tracker exists (district unknown until mapped).
      if (b.kind === 'tracker') {
        const known = new Map((await database.stores.bulkGet([...surveyStoreNos])).filter((x): x is StoreRecord => !!x).map((x) => [x.storeNo, x]));
        const region = new Map(incoming.map((s) => [s.storeNo, s.region]));
        const add: StoreRecord[] = [];
        for (const no of surveyStoreNos) {
          const k = known.get(no);
          if (!k) add.push({ storeNo: no, name: '', city: '', state: '', district: null, region: region.get(no) ?? '' });
          else if (!k.region && region.get(no)) add.push({ ...k, region: region.get(no)! });
        }
        await database.stores.bulkPut(add);
      }
    }

    // ── follow-ups ──
    if (b.followups.length) {
      const fus = notLocked(b.followups);
      const fws = [...new Set(fus.map((f) => f.fw))];
      const fileIds = [...new Set(fus.filter((f) => f.surveyIdFrom === 'file').map((f) => f.surveyId!))];
      const loaded = (await database.surveys.bulkGet(fileIds)).filter((x): x is SurveyRecord => !!x);
      const stats = linkFollowups(fus, await database.surveys.where('fw').anyOf(fws).toArray(), new Map(loaded.map((x) => [x.id, x])));
      report.info ??= [];
      if (fileIds.length) {
        report.info.push(`Follow-ups linked to surveys: ${stats.byId} by Survey ID, ${stats.byMatch} by week, store and score.`
          + (stats.idNotLoaded ? ` ${stats.idNotLoaded} Survey ID(s) are not among the loaded surveys yet; they link when that survey is loaded.` : ''));
      }
      if (stats.disagreements.length) {
        const ex = stats.disagreements.slice(0, 5).map((d) => `survey ${d.surveyId} (${d.date}): row says store ${d.rowStore} score ${d.rowScore ?? '—'}, survey has store ${d.surveyStore} score ${d.surveyScore ?? '—'}`);
        report.warnings.push(`${stats.disagreements.length} follow-up row(s) disagree with their survey on store or score; the survey's values are used. ${ex.join('; ')}.`);
      }
      const existing = await database.followups.bulkGet(fus.map((f) => f.id));
      if (b.kind === 'followup') report.alreadyLoaded = existing.filter(Boolean).length;
      // Upload history: a row keeps its history when its id is unchanged, or (after a typo fix in the row) by its survey.
      const linkedIds = [...new Set(fus.map((f) => f.surveyId).filter((x): x is string => !!x))];
      const bySurvey = new Map((await database.followups.where('surveyId').anyOf(linkedIds).toArray()).map((x) => [x.surveyId!, x]));
      carryHistory(fus, fus.map((f, i) => existing[i] ?? (f.surveyId ? bySurvey.get(f.surveyId) : undefined)), observedOn(b));
      await database.followups.bulkPut(fus);
      linkedFollowups = fus;
      fws.forEach((w) => touchedWeeks.add(w));
    }

    // ── stores ──
    if (b.stores.length) {
      const existing = new Map((await database.stores.bulkGet(b.stores.map((s) => s.storeNo))).filter((x): x is StoreRecord => !!x).map((x) => [x.storeNo, x]));
      await database.stores.bulkPut(b.stores.map((s) => {
        const e = existing.get(s.storeNo);
        return e ? { ...e, ...Object.fromEntries(Object.entries(s).filter(([, v]) => v !== '' && v !== null)), storeNo: s.storeNo } as StoreRecord : s;
      }));
    }

    // ── attributes ──
    if (b.attributeWeekly.length) await database.attributeWeekly.bulkPut(notLocked(b.attributeWeekly));

    await database.originals.bulkPut(originals);
  });

  // ── Detractor Tracker: rows from the Tracker file become cases (new ones) or merge into existing cases field by field
  if (linkedFollowups.length) {
    const settings = (await database.kv.get('settings'))?.value as { followUpDays?: number } | undefined;
    const ids = [...new Set(linkedFollowups.map((f) => f.surveyId).filter((x): x is string => !!x))];
    const existing = new Map((await database.trackerCases.bulkGet(ids)).filter((x): x is NonNullable<typeof x> => !!x).map((c) => [c.id, c]));
    const m = mergeFromTracker(existing, linkedFollowups, parsed.name ?? 'Tracker', new Date().toISOString(), settings?.followUpDays ?? DEFAULT_FOLLOWUP_DAYS);
    if (m.cases.length) await database.trackerCases.bulkPut(m.cases);
    report.info ??= [];
    report.info.push(`Detractor Tracker: ${m.created} new case(s), ${m.updated} updated from the file` + (m.conflicts ? `, ${m.conflicts} field(s) changed in both the app and the file: pick one on the Detractor Tracker screen` : '') + (m.unlinked ? `; ${m.unlinked} row(s) not linked to a survey yet` : '') + '.');
  }

  if (lockedRows) { report.lockedWeekRows = lockedRows; report.dropped['Week is locked'] = lockedRows; report.rowsKept -= lockedRows; }

  // Cross-checks that need the database.
  if (b.kind === 'tracker' || b.kind === 'followup') {
    const weeks = b.kind === 'followup' ? [...new Set(b.followups.map((f) => f.fw))] : [...touchedWeeks].filter((w) => w >= Math.max(...touchedWeeks) - 1);
    report.followupCheck = [];
    for (const w of weeks.sort((a, z) => a - z)) {
      const hasFollowups = (await database.followups.where('fw').equals(w).count()) > 0;
      if (hasFollowups || b.kind === 'followup') report.followupCheck.push(await followupCheck(w, database));
    }
  }
  if (b.kind === 'medallia-analytics') {
    report.medalliaLtrCheck = [];
    for (const m of b.attributeWeekly.filter((a) => a.attr === 'ltr')) {
      const t = (await database.surveys.where('fw').equals(m.fw).toArray()).filter(countsForLtr);
      const valid = t.filter((x) => x.ltr !== null);
      const prom = valid.filter((x) => x.ltr! >= 9).length;
      report.medalliaLtrCheck.push({ fw: m.fw, medalliaPct: m.pct, medalliaN: m.n, trackerPct: valid.length ? (100 * prom) / valid.length : null, trackerN: valid.length });
    }
  }
  if (surveyStoreNos.size) {
    const st = await database.stores.bulkGet([...surveyStoreNos]);
    report.unmappedStores = [...surveyStoreNos].filter((_, i) => !st[i]?.district).sort();
  }
  if (b.kind === 'store-map') {
    report.unmappedStores = (await database.stores.toArray()).filter((s) => !s.district).map((s) => s.storeNo).sort();
  }

  if (b.leads?.length) {
    // The leads export is year to date: it replaces the stored (non-demo) leads.
    await database.leads.filter((l) => !l.demo).delete();
    await database.leads.bulkPut(b.leads);
    if (b.leadsThrough) await database.kv.put({ key: 'leadsThrough', value: b.leadsThrough });
  }
  if (b.kind === 'transactions' && b.subscriptionWeeks?.length) {
    // Raw transactions: sales by day, plus weekly sales merged into the store-weeks. Appointment counts and
    // store geography from the subscription export are kept; only the sales fields are updated.
    if (b.subscriptionDays?.length) await database.subscriptionDays.bulkPut(b.subscriptionDays);
    if (b.subscriptionSnapshots?.length) await database.subscriptionSnapshots.bulkPut(b.subscriptionSnapshots);
    const existing = await database.subscriptionWeeks.bulkGet(b.subscriptionWeeks.map((w) => w.id));
    const stores = new Map<string, SubscriptionWeek>();
    await database.subscriptionWeeks.each((w) => { if (!w.demo && (w.region || w.storeName) && !stores.has(w.storeNo)) stores.set(w.storeNo, w); });
    const merged = b.subscriptionWeeks.map((w, i) => {
      const old = existing[i];
      if (old && !old.demo) return { ...old, subs: w.subs, online: w.online, instore: w.instore, revenue: w.revenue };
      const g = stores.get(w.storeNo);
      return g ? { ...w, storeName: g.storeName, storeSet: g.storeSet || w.storeSet, division: g.division, region: g.region, district: g.district } : w;
    });
    await database.subscriptionWeeks.bulkPut(merged);
  } else if (b.subscriptionWeeks?.length) {
    // The export is year-to-date: it replaces the stored weeks for its fiscal year.
    const fys = [...new Set(b.subscriptionWeeks.map((w) => w.fy))];
    await database.subscriptionWeeks.where('fy').anyOf(fys).filter((w) => !w.demo).delete();
    await database.subscriptionWeeks.bulkPut(b.subscriptionWeeks);
    if (b.subscriptionSnapshot) await database.subscriptionSnapshots.put(b.subscriptionSnapshot);
  }
  if (b.appointments?.length) {
    const appts = b.appointments;
    await database.appointments.bulkPut(appts);
    const ids = new Set(appts.map((a) => a.id));
    const withAppt = (await database.surveys.toArray()).filter((s) => countsForLtr(s) && s.appointmentId);
    report.associateLinks = { linked: withAppt.filter((s) => ids.has(normalizeApptId(s.appointmentId))).length, withAppointment: withAppt.length };
    if (withAppt.length) (report.info ??= []).push(`Linked ${report.associateLinks.linked.toLocaleString('en-US')} of ${withAppt.length.toLocaleString('en-US')} loaded surveys to an associate.`);
  }
  if (b.medalliaTopics) {
    // One export per division and fiscal week: a re-import replaces that division's week.
    const fw = opts.topicMeta?.fw, division = opts.topicMeta?.division;
    if (fw === undefined || !division) throw new Error('Choose the division and fiscal week this Medallia topics export covers.');
    const rows = b.medalliaTopics.map((t) => ({ ...t, fw, division, id: `${fw}:${division}:${t.section}:${t.topic}` }));
    await database.medalliaTopics.where('fw').equals(fw).filter((t) => t.division === division).delete();
    await database.medalliaTopics.bulkPut(rows);
    report.weeks = { [fw]: rows.length };
    // Cross-check: Medallia's comment count vs HomeCare+ Tracker surveys with a comment for the same week and division.
    const base = rows[0]?.base ?? null;
    const app = (fw === 0 ? await database.surveys.toArray() : await database.surveys.where('fw').equals(fw).toArray())
      .filter((x) => countsForLtr(x) && x.comment.trim() && (division === 'ALL' || surveyDivision(x) === division)).length;
    const label = `${fw === 0 ? 'Year to date' : `FW${fw}`} ${division === 'ALL' ? 'all divisions' : division.charAt(0) + division.slice(1).toLowerCase()}`;
    const off = countsOff(base, app);
    if (off) {
      const msg = `${label}: Medallia counted about ${base!.toLocaleString('en-US')} comments; the app has ${app.toLocaleString('en-US')} HomeCare+ surveys with a comment.`;
      if (off === 'ok') (report.info ??= []).push(`${msg} Medallia usually counts somewhat more (it includes responses the Tracker doesn’t).`);
      else if (off === 'high' && fw !== 0 && base! > 4 * app) report.warnings.push(`${msg} That’s many weeks of comments: the export probably covers a longer date range. Re-import it with Fiscal week “Whole export range (year to date)”, or re-run the export for FW${fw} only.`);
      else report.warnings.push(`${msg} That’s far apart: check the export’s Survey Program, Division, dates and Topic filter.`);
    } else if (base !== null) (report.info ??= []).push(`${label}: Medallia counted about ${base.toLocaleString('en-US')} comments. Load the Tracker to compare.`);
  }
  if (b.regionMap) await database.kv.put({ key: 'regionMap', value: b.regionMap });
  if (b.medalliaRange) await database.kv.put({ key: `medalliaRange:${b.medalliaRange.id}`, value: { ...b.medalliaRange, importedAt: new Date().toISOString() } });
  const weeks = Object.keys(report.weeks).map(Number).sort((a, z) => a - z);
  await database.files.put({
    id: parsed.fileId, name: parsed.name, kind: b.kind, importedAt: new Date().toISOString(),
    sheet: parsed.candidate?.sheet, headerRow: (parsed.candidate?.headerIndex ?? 0) + 1,
    rows: report.rowsRead, kept: report.rowsKept, weeks, dateRange: report.dateRange, report,
  });
  return report;
}

export async function setWeekLocked(fw: number, locked: boolean, database: HomeCareDB = defaultDb) {
  const w = await database.weeks.get(fw);
  await database.weeks.put({ ...(w ?? { fw }), fw, locked });
}

/** Delete every record dated in a fiscal week (surveys, follow-ups, attributes, tags, originals). */
export async function deleteWeek(fw: number, database: HomeCareDB = defaultDb): Promise<number> {
  return database.transaction('rw', [database.surveys, database.followups, database.attributeWeekly, database.tags, database.originals, database.weeks], async () => {
    const ids = [
      ...(await database.surveys.where('fw').equals(fw).primaryKeys()),
      ...(await database.followups.where('fw').equals(fw).primaryKeys()),
    ] as string[];
    await database.surveys.where('fw').equals(fw).delete();
    await database.followups.where('fw').equals(fw).delete();
    await database.attributeWeekly.where('fw').equals(fw).delete();
    await database.tags.where('fw').equals(fw).delete();
    await database.originals.where('recordId').anyOf(ids).delete();
    await database.weeks.delete(fw);
    return ids.length;
  });
}
