/**
 * Insights for the teams that own the causes behind LTR: what members say points at Training, Resources, Field Support,
 * Contact Center & Technology, Scheduling, store sales and the plan itself (P&L). Every insight is shown only when the
 * data supports it (enough mentions, and a clear LTR gap or a clear trend); otherwise it stays hidden.
 *
 * Signals come from the (redacted) survey comment with keyword rules, never from the score alone. Rules are deliberately
 * narrow: a mention means the member described the problem, not just used a word. Edit OWNERS to tune them.
 */
import type { AppointmentRecord, SurveyRecord, ThemeTag } from '@/domain/types';
import { normalizeApptId } from '@/ingest/normalize';
import { addDays, weekday, type ISODate } from '@/lib/dates';
import { weekStart } from '@/lib/fiscal';

export interface OwnerDef {
  id: string; owner: string; what: string; re: RegExp; action: string;
  /** the WBR section this belongs in */
  wbr: string;
}

export const OWNERS: OwnerDef[] = [
  {
    id: 'churn', owner: 'P&L / Retention', what: 'Members saying they’ll cancel, want a refund, or it isn’t worth it',
    re: /\bcancel(l?ing|l?ed)? (my|the|our|this)? ?(membership|subscription|plan|service|homecare)|\bwill (not|n'?t) (renew|continue)|\bwon'?t (renew|continue|be renewing)|\bnot (going to|gonna) renew|\b(don'?t|do not) (know|think) (if|that) i('?ll| will) (continue|renew|keep)|\bwill be cancel|\brefund|\bnot worth (it|the|\$)|\bwaste of (money|time)|\bmy money back/,
    action: 'A retention call list: these members are telling us they may not renew.',
    wbr: 'P&L (cancellations)',
  },
  {
    id: 'scope', owner: 'Product / P&L (what the plan covers)', what: 'Services members expected but the plan doesn’t cover',
    re: /\bnot covered|\bisn'?t covered|\bwasn'?t covered|\bnot included|\bexclu(ded|sion)|\btankless|\bgas (water heater|dryer|appliance|hot water|heater)|\b(second|2nd|upper) (floor|story|level)|\bonly (able to )?(use|schedule|get|do) (\d|one|two|three|half)\b|\b(\d|two|three|four) of (the )?(7|seven)\b|\blimited in what|\bcould(n'?t| not) (service|do) (my|the|our)/,
    action: 'Evidence for which services to add or price, and which members are at risk because a core reason they joined isn’t covered.',
    wbr: 'Pilots & Contact Center (exclusions)',
  },
  {
    id: 'sales', owner: 'Store sales & Marketing (what members were told)', what: 'Members who say they weren’t told how the plan works when they signed up',
    re: /\b(wasn'?t|was not|weren'?t|were not) (told|informed|made aware)|\bno idea (that|the|what)|\bdidn'?t realize|\bdid not realize|\bmisleading|\badvertis\w* (did not|didn'?t|said|says)|\bwhen i signed up|\bsales (associate|person|rep)\b.{0,40}(said|told|didn'?t|did not)|\bhomeowner (has|had|must|needs?) to (have|provide|supply|buy)|\bhad to (buy|purchase|provide) (the|my|our)? ?(own )?(filter|batter|supplies|parts)/,
    action: 'Tighten the sign-up conversation: supplies are the member’s, gas and tankless aren’t covered, what a visit includes.',
    wbr: 'Selling stores & Marketing',
  },
  {
    id: 'training', owner: 'Training', what: 'Associates who didn’t seem to know how to do the work',
    re: /\b(not|wasn'?t|weren'?t|didn'?t seem( to be)?) (very )?knowledgeable|\bdidn'?t know how|\bdid not know how|\bunsure (of )?how|\bnot sure how to|\blearning curve|\binexperienc|\b(needs?|could use) (more |additional |better |some )?training|\bnot (properly |well )?trained|\black(ed|ing)? (of )?(knowledge|confidence|experience)|\bhad to (tell|show|explain to) (him|her|them)|\b(youtube|a video) to/,
    action: 'Task-level coaching: which tasks members saw associates struggle with (water heater flush, filters, detectors).',
    wbr: 'Training',
  },
  {
    id: 'resources', owner: 'Resources (tools, ladders, supplies on the truck)', what: 'Work not done because the associate lacked the right tool, ladder or part',
    re: /\b(didn'?t|did not|doesn'?t) have (the |a |an |any )?(right |proper |correct |tall |long |big |enough )?(tools?|ladder|equipment|supplies|parts?|brush|vacuum|cord)\b|\b(ladder|tools?|equipment) (was|were|is) (not|too)\b|\b(not|wasn'?t) tall enough|\b(didn'?t|did not) have (a|an|the) \w+ enough (ladder|tool|cord)|\bproper (tools|equipment)|\bstock (their|the) trucks|\bwrong (filter|size|part|batter)|\bhad to (lend|give|loan) (him|her|them)|\bborrow(ed)? (my|our)|\b(medium|bigger|taller|longer) ladder/,
    action: 'Equip the trucks: which tools and ladder sizes keep jobs from being finished.',
    wbr: 'Fleet & Assets (tools, ladders)',
  },
  {
    id: 'field', owner: 'Field Support (problems after the visit)', what: 'Something broken, disconnected or left wrong after the visit',
    re: /\b(after|since) (the|he|she|they|your|this) (visit|service|cleaning|flush|left|came)\b.{0,60}(not working|stopped|won'?t|doesn'?t work|leak|beep|broke|fall|tripped)|\b(not|wasn'?t|weren'?t) (re)?(installed|connected|reconnected|put back|turned back on)\b|\bleft .{0,25}(unplugged|disconnected|on the floor)|\bbreaker\b|\b(started|keeps?) (beeping|leaking|falling)|\b(broke|damaged|scratched|dented) (my|the|our)\b/,
    action: 'Callbacks and possible claims: a member may still have something not working at home.',
    wbr: 'Field Support',
  },
  {
    id: 'booking', owner: 'Contact Center & Technology (booking, confirmations)', what: 'Trouble booking online, confirming, or reaching someone by phone',
    re: /\b(schedul|book)\w* (it )?(online|on line|through the app|on the app|on the website)\b.{0,40}(difficult|hard|confus|error|couldn'?t|could not|unable)|\b(online|website|the app)\b.{0,40}(difficult|hard to|confus|error|wouldn'?t|couldn'?t|didn'?t work|not work)|\b(difficult|hard|confusing|unable|couldn'?t|could not) (to )?(get .{0,15})?(schedul|book|confirm|order|reach)|\bnever (got|received) (a|an|the|any) (email|text|call|confirmation)|\bauto(matically)?.?cancel|\bwould be cancel|\bon hold\b|\bhold (time|for)|\b(called|calling|call) (customer service|the store|the 800|several|multiple)|\btransferred|\bphone (assistant|rep|agent|support)/,
    action: 'Fix the booking path: online scheduling errors, missing confirmations, auto-cancel messages, phone transfers.',
    wbr: 'Technology & Contact Center',
  },
  {
    id: 'arrival', owner: 'Scheduling & routing (arrival, no-shows)', what: 'No-shows, late arrivals and arrivals outside the window',
    re: /\bno.?show|\bnever (showed|came|arrived)|\bdidn'?t show|\bdid not show|\b(nobody|no one) (came|showed)|\b(hours?|\d+ minutes) late\b|\bshowed up late|\barrived late|\boutside (the|my) (window|time)|\bwaited (all day|for hours|\d+ hours)|\bdidn'?t call (to|ahead|before)|\bno (call|heads.?up)\b/,
    action: 'Route and capacity: which stores miss arrival windows or appointments.',
    wbr: 'Capacity & scheduling',
  },
];

export const ownerMatches = (text: string): string[] => {
  const t = text.toLowerCase().replace(/[’‘]/g, "'");
  return OWNERS.filter((o) => o.re.test(t)).map((o) => o.id);
};

export interface OwnerInsight {
  def: OwnerDef;
  mentions: number;
  /** among 0–8 */
  detractors: number;
  /** 9–10 that still describe the problem: friction the associate absorbed (an early warning) */
  promoters: number;
  /** LTR of surveys that mention it */
  ltr: number;
  /** share of all 0–8 in the window that mention it */
  shareOfDetractors: number;
  /** LTR points this issue cost: its 0–8 surveys as a share of all surveys (what LTR would gain if they had been 9–10) */
  points: number;
  /** mentions per 100 commented surveys: last 4 weeks vs the 8 before */
  recent: number; before: number; rising: boolean;
  examples: SurveyRecord[];
  /** mentions per 100 commented surveys, the last 12 weeks up to the report week */
  trend: { fw: number; rate: number }[];
  /** division with the most mentions per survey, when it's at least 1.5× the others */
  hotspot: { division: string; rate: number; others: number } | null;
  evidence: string[];
}

export interface Insights {
  window: { fromFw: number; toFw: number };
  base: { n: number; ltr: number; detractors: number; commented: number };
  owners: OwnerInsight[];
  /** 9–10 that describe a problem, by owner */
  absorbed: { total: number; promoters: number };
  /** every 0–8 that any team card covers (each survey once): the points all team-owned causes cost together */
  teamPoints: { detractors: number; points: number };
  lukewarm: Lukewarm | null;
  /** what members said the plan didn't cover, by reason (0–8 vs 9–10) */
  scopeReasons: Reason[];
  /** what went wrong after the visit, by service */
  fieldReasons: Reason[];
  weekday: WeekdayEffect | null;
  concentration: Concentration | null;
}

/** The 7–8s: detractors by the LTR rule, but often happy members who stopped short of a 9. */
export interface Lukewarm {
  n: number;
  shareOfDetractors: number;
  points: number;
  noComment: number;
  /** comments the tagger read as positive */
  praise: number;
  /** recent weeks (up to 5 ending at the report week) */
  perWeek: number;
  weeklyN: number;
  /** LTR points from turning two 7–8s a week into 9s */
  twoAWeek: number;
  /** most common themes in their comments (theme id, count), praise excluded */
  reasons: { theme: string; count: number }[];
}

export interface Reason { id: string; label: string; detractors: number; promoters: number; total: number }

/** Why the plan didn't cover it, in the Contact Center's exclusion categories. First match wins. */
export const SCOPE_REASONS: { id: string; label: string; re: RegExp }[] = [
  { id: 'roof', label: 'Roof-routed dryer vent', re: /\broof|attic/ },
  { id: 'tankless', label: 'Tankless water heater', re: /tankless/ },
  { id: 'gas', label: 'Gas or propane appliance', re: /\bgas\b|propane/ },
  { id: 'height', label: 'Height, ladder or 2nd floor', re: /(second|2nd|upper) (floor|story|level)|too high|ceiling|height|ladder|reach/ },
  { id: 'supplies', label: 'Member had to supply parts', re: /supplies|(buy|provide|purchase|own) .{0,20}(filter|batter)|(filter|batter)\w* .{0,20}(buy|provide|purchase)/ },
  { id: 'few', label: 'Few of the services apply', re: /only .{0,15}\b(\d|one|two|three|half)\b.{0,5} of|\b(\d|two|three|four) of (the )?(7|seven)\b|could only (use|do|schedule)|limited in what/ },
];

/** What went wrong after the visit, by service (Field Support's damage categories). First match wins. */
export const FIELD_REASONS: { id: string; label: string; re: RegExp }[] = [
  { id: 'water-heater', label: 'Water heater (no hot water, pilot, leak)', re: /water heater|hot water|pilot|flush/ },
  { id: 'dryer', label: 'Dryer vent / dryer', re: /dryer|\bvent/ },
  { id: 'detectors', label: 'Smoke detectors & batteries', re: /smoke|detector|alarm|beep|batter/ },
  { id: 'garage', label: 'Garage door', re: /garage/ },
  { id: 'electrical', label: 'Breaker, outlets & lighting', re: /breaker|outlet|light|bulb|fixture|power/ },
];

function breakdown(items: SurveyRecord[], defs: { id: string; label: string; re: RegExp }[]): Reason[] {
  const out = new Map<string, Reason>();
  for (const s of items) {
    const t = s.comment.toLowerCase().replace(/[’‘]/g, "'");
    const d = defs.find((x) => x.re.test(t)) ?? { id: 'other', label: 'Other' };
    const r = out.get(d.id) ?? { id: d.id, label: d.label, detractors: 0, promoters: 0, total: 0 };
    r.total++; if (s.ltr! <= 8) r.detractors++; else r.promoters++;
    out.set(d.id, r);
  }
  return [...out.values()].sort((a, b) => (a.id === 'other' ? 1 : b.id === 'other' ? -1 : b.total - a.total));
}

export interface WeekdayEffect { days: { day: number; n: number; ltr: number }[]; low: { label: string; n: number; ltr: number; rest: number; z: number } }
export interface Concentration { flaggedRate: number; otherRate: number; lift: number; systemic: boolean }

const pct = (a: number, b: number) => (b ? (100 * a) / b : 0);
const zDiff = (p1: number, n1: number, p2: number, n2: number) => {
  const se = Math.sqrt((p1 * (1 - p1)) / n1 + (p2 * (1 - p2)) / n2);
  return se ? (p2 - p1) / se : 0;
};

/**
 * `surveys` = LTR surveys (geo-filtered). `toFw` = the week being reported; the window is FW1..toFw, trends use the last
 * 4 weeks vs the 8 before. `divisionOf` gives a survey's division.
 */
export function buildInsights(surveys: SurveyRecord[], toFw: number, divisionOf: (s: SurveyRecord) => string | null, tags: Map<string, ThemeTag> = new Map()): Insights {
  const scored = surveys.filter((s) => s.ltr !== null && s.fw <= toFw);
  const n = scored.length;
  const dets = scored.filter((s) => s.ltr! <= 8);
  const commented = scored.filter((s) => s.comment.trim());
  const base = { n, ltr: pct(n - dets.length, n), detractors: dets.length, commented: commented.length };
  const matches = new Map(commented.map((s) => [s.id, ownerMatches(s.comment)]));
  const inRange = (s: SurveyRecord, a: number, b: number) => s.fw >= a && s.fw <= b;
  const owners: OwnerInsight[] = OWNERS.map((def) => {
    const hit = commented.filter((s) => matches.get(s.id)!.includes(def.id));
    const det = hit.filter((s) => s.ltr! <= 8).length;
    const prom = hit.filter((s) => s.ltr! >= 9).length;
    const rate = (a: number, b: number) => { const c = commented.filter((s) => inRange(s, a, b)); return c.length ? pct(c.filter((s) => matches.get(s.id)!.includes(def.id)).length, c.length) : 0; };
    const recent = rate(toFw - 3, toFw), before = rate(toFw - 11, toFw - 4);
    const recentN = hit.filter((s) => inRange(s, toFw - 3, toFw)).length;
    const ltr = pct(prom, hit.length);
    // division hotspot
    const divs = [...new Set(commented.map(divisionOf).filter((d): d is string => !!d))];
    const dr = divs.map((d) => { const c = commented.filter((s) => divisionOf(s) === d); return { d, n: c.filter((s) => matches.get(s.id)!.includes(def.id)).length, rate: pct(c.filter((s) => matches.get(s.id)!.includes(def.id)).length, c.length) }; });
    const top = dr.sort((a, b) => b.rate - a.rate)[0];
    const othersRate = top ? pct(dr.filter((x) => x.d !== top.d).reduce((a, x) => a + x.n, 0), commented.filter((s) => divisionOf(s) && divisionOf(s) !== top.d).length) : 0;
    const hotspot = top && top.n >= 5 && othersRate > 0 && top.rate >= 1.5 * othersRate ? { division: top.d, rate: top.rate, others: othersRate } : null;
    // rising: 4+ mentions in the last 4 weeks and 1.5× the rate of the 8 before (or new: none before)
    const rising = recentN >= 4 && (before === 0 || recent >= 1.5 * before);
    const evidence: string[] = [];
    if (hit.length >= 5 && ltr <= base.ltr - 10) evidence.push('ltr-gap');
    if (prom >= 5) evidence.push('absorbed');
    if (rising) evidence.push('rising');
    if (hotspot) evidence.push('hotspot');
    return {
      def, mentions: hit.length, detractors: det, promoters: prom, ltr, shareOfDetractors: pct(det, dets.length), points: pct(det, n),
      recent, before, rising, trend: Array.from({ length: 12 }, (_, i) => toFw - 11 + i).filter((w) => w >= 1).map((w) => ({ fw: w, rate: rate(w, w) })), examples: [...hit].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 3), hotspot, evidence,
    };
  }).filter((o) => o.evidence.some((e) => e !== 'hotspot')) // a hotspot alone isn't evidence of a problem
    .sort((a, b) => b.detractors - a.detractors || b.mentions - a.mentions);
  const absorbedIds = new Set(commented.filter((s) => s.ltr! >= 9 && matches.get(s.id)!.length).map((s) => s.id));

  const shown = new Set(owners.map((o) => o.def.id));
  const teamDets = dets.filter((s) => (matches.get(s.id) ?? []).some((m) => shown.has(m))).length;
  return {
    window: { fromFw: 1, toFw }, base, owners, absorbed: { total: absorbedIds.size, promoters: scored.filter((s) => s.ltr! >= 9).length },
    teamPoints: { detractors: teamDets, points: pct(teamDets, n) }, lukewarm: lukewarm(scored, dets.length, toFw, tags),
    // reasons come from the matching comments plus anything the tagger filed under exclusions / damage
    scopeReasons: breakdown(commented.filter((s) => matches.get(s.id)!.includes('scope') || ['exclusions'].includes(tags.get(s.id)?.primary ?? '') || !!tags.get(s.id)?.secondary.includes('exclusions')), SCOPE_REASONS),
    fieldReasons: breakdown(commented.filter((s) => matches.get(s.id)!.includes('field') || tags.get(s.id)?.primary === 'damage'), FIELD_REASONS),
    weekday: weekdayEffect(scored), concentration: concentration(scored, toFw),
  };
}

export function lukewarm(scored: SurveyRecord[], allDets: number, toFw: number, tags: Map<string, ThemeTag>): Lukewarm | null {
  const n = scored.length;
  const mid = scored.filter((s) => s.ltr === 7 || s.ltr === 8);
  if (mid.length < 10 || !n) return null;
  const recent = [0, 1, 2, 3, 4].map((k) => scored.filter((s) => s.fw === toFw - k)).filter((w) => w.length > 0);
  const weeklyN = recent.length ? recent.reduce((a, w) => a + w.length, 0) / recent.length : 0;
  const perWeek = recent.length ? recent.reduce((a, w) => a + w.filter((s) => s.ltr === 7 || s.ltr === 8).length, 0) / recent.length : 0;
  const counts = new Map<string, number>();
  let praise = 0;
  for (const s of mid) {
    const t = tags.get(s.id);
    if (!t) continue;
    if (t.sentiment === 'Positive') { praise++; continue; }
    if (t.primary !== 'other') counts.set(t.primary, (counts.get(t.primary) ?? 0) + 1);
  }
  return {
    n: mid.length, shareOfDetractors: pct(mid.length, allDets), points: pct(mid.length, n), noComment: mid.filter((s) => !s.comment.trim()).length, praise,
    perWeek, weeklyN, twoAWeek: weeklyN ? (100 * 2) / weeklyN : 0,
    reasons: [...counts].map(([theme, count]) => ({ theme, count })).sort((a, b) => b.count - a.count).slice(0, 3),
  };
}


const DAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** Surveys answered on some days of the week score lower; shown only when the gap is 2+ standard errors with 100+ surveys. */
export function weekdayEffect(scored: SurveyRecord[]): WeekdayEffect | null {
  const days = [0, 1, 2, 3, 4, 5, 6].map((d) => { const x = scored.filter((s) => weekday(s.date) === d); return { day: d, n: x.length, ltr: pct(x.filter((s) => s.ltr! >= 9).length, x.length) }; });
  // test Sunday+Monday together, then each single day, against the rest
  const groups: { label: string; ds: number[] }[] = [{ label: 'Sunday and Monday', ds: [0, 1] }, ...days.map((d) => ({ label: DAY[d.day], ds: [d.day] }))];
  let best: WeekdayEffect['low'] | null = null;
  for (const g of groups) {
    const inG = scored.filter((s) => g.ds.includes(weekday(s.date))), rest = scored.filter((s) => !g.ds.includes(weekday(s.date)));
    if (inG.length < 100 || rest.length < 100) continue;
    const p1 = inG.filter((s) => s.ltr! >= 9).length / inG.length, p2 = rest.filter((s) => s.ltr! >= 9).length / rest.length;
    const z = zDiff(p1, inG.length, p2, rest.length);
    if (z >= 2 && (!best || z > best.z)) best = { label: g.label, n: inG.length, ltr: 100 * p1, rest: 100 * p2, z };
  }
  return best ? { days, low: best } : null;
}

/**
 * Are detractors concentrated in the same stores week after week? Compares the next-4-week detractor rate at stores
 * that had a detractor in the prior 4 weeks with all other stores, over every week of the window.
 */
export function concentration(scored: SurveyRecord[], toFw: number): Concentration | null {
  let fn = 0, fd = 0, on = 0, od = 0;
  for (let t = 5; t <= toFw - 3; t++) {
    const flagged = new Set(scored.filter((s) => s.fw >= t - 4 && s.fw < t && s.ltr! <= 8).map((s) => s.storeNo));
    for (const s of scored) {
      if (s.fw < t || s.fw > t + 3) continue;
      if (flagged.has(s.storeNo)) { fn++; if (s.ltr! <= 8) fd++; } else { on++; if (s.ltr! <= 8) od++; }
    }
  }
  if (fn < 200 || on < 200) return null;
  const flaggedRate = pct(fd, fn), otherRate = pct(od, on);
  return { flaggedRate, otherRate, lift: otherRate ? flaggedRate / otherRate : Infinity, systemic: flaggedRate < 1.5 * otherRate };
}

/** log Γ(x) (Lanczos), for the beta-binomial below */
function lgamma(x: number): number {
  const g = 7, c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lgamma(1 - x);
  x -= 1;
  let a = c[0];
  const t = x + g + 0.5;
  for (let i = 1; i < g + 2; i++) a += c[i] / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}

/**
 * Week-to-week spread of LTR beyond pure chance, from recent weeks: returns the beta “strength” m (higher = steadier).
 * Weekly LTR moves more than a coin-flip model expects (busy weeks, regional mix), so the forecast uses a beta-binomial.
 */
export function weeklySteadiness(weeks: { n: number; promoters: number }[]): { rate: number; m: number } | null {
  const w = weeks.filter((x) => x.n > 0);
  if (w.length < 4) return null;
  const N = w.reduce((a, x) => a + x.n, 0), rate = w.reduce((a, x) => a + x.promoters, 0) / N;
  const obs = w.reduce((a, x) => a + (x.promoters / x.n - rate) ** 2, 0) / (w.length - 1);
  const chance = w.reduce((a, x) => a + (rate * (1 - rate)) / x.n, 0) / w.length;
  const between = Math.max(obs - chance, 1e-6);
  return { rate, m: Math.min(2000, Math.max(30, (rate * (1 - rate)) / between - 1)) };
}

/**
 * Chance the week finishes at or above the benchmark: the remaining surveys (a typical week's count minus those in)
 * score 9–10 at the recent rate, allowing for weeks that run hotter or colder than average (beta-binomial with
 * strength m from weeklySteadiness). Also the central 80% range of the final LTR.
 */
export function finishOdds(soFar: { n: number; promoters: number }, typicalN: number | null, recentRate: number, benchmark: number, m = 400): { remaining: number; needed: number; chance: number; likely: [number, number] } | null {
  if (typicalN === null || soFar.n === 0) return null;
  const remaining = Math.max(0, typicalN - soFar.n);
  const total = soFar.n + remaining;
  const needed = Math.max(0, Math.ceil((benchmark / 100) * total - 1e-9) - soFar.promoters);
  const p = Math.min(0.9999, Math.max(0.0001, recentRate));
  const a = p * m, b = (1 - p) * m;
  const lbeta = (x: number, y: number) => lgamma(x) + lgamma(y) - lgamma(x + y);
  const lchoose = (n: number, k: number) => lgamma(n + 1) - lgamma(k + 1) - lgamma(n - k + 1);
  const pmf: number[] = [];
  for (let k = 0; k <= remaining; k++) pmf.push(Math.exp(lchoose(remaining, k) + lbeta(k + a, remaining - k + b) - lbeta(a, b)));
  const sum = pmf.reduce((x, y) => x + y, 0) || 1;
  const prob = pmf.reduce((acc, v, k) => acc + (k >= needed ? v : 0), 0) / sum;
  let acc = 0, lo = 0, hi = remaining;
  for (let k = 0; k <= remaining; k++) { acc += pmf[k] / sum; if (acc >= 0.1) { lo = k; break; } }
  acc = 0; for (let k = 0; k <= remaining; k++) { acc += pmf[k] / sum; if (acc >= 0.9) { hi = k; break; } }
  const fin = (k: number) => (100 * (soFar.promoters + k)) / total;
  return { remaining, needed, chance: remaining === 0 ? (needed === 0 ? 1 : 0) : Math.min(1, prob), likely: [fin(lo), fin(hi)] };
}

export interface WeekOutlook {
  fw: number;
  through: ISODate;
  days: number;
  soFar: { n: number; promoters: number; pct: number };
  /** projected surveys for the full week, from how much of a week has usually arrived by this day */
  projectedN: number;
  chance: number;
  likely: [number, number];
  needed: number;
  remaining: number;
  /** recent 9–10 rate */
  rate: number;
  /** detractor budget: 0–8 the whole projected week can hold at the benchmark, how many are left, and how many a normal finish brings */
  budget: { allowed: number; left: number; expected: number };
}

/**
 * Will the week in progress finish at or above the benchmark? Survey count is projected from the arrival pace of the
 * 8 weeks before; the 9–10 rate and its week-to-week swing come from the same weeks (beta-binomial). Backtested on
 * past weeks before use. Null when the week is complete or there isn't enough history.
 */
export function weekOutlook(ltr: SurveyRecord[], fw: number, through: ISODate, benchmark: number, fyStart?: ISODate): WeekOutlook | null {
  const scored = ltr.filter((s) => s.ltr !== null);
  const days = Math.round((Date.parse(through) - Date.parse(weekStart(fw, fyStart))) / 86400000) + 1;
  if (days >= 7) return null;
  const so = scored.filter((s) => s.fw === fw && s.date <= through);
  const prev = [1, 2, 3, 4, 5, 6, 7, 8].map((k) => scored.filter((s) => s.fw === fw - k)).filter((w) => w.length > 0);
  if (prev.length < 4 || !so.length) return null;
  const fr = prev.map((w) => { const k = fw - w[0].fw; return w.filter((s) => s.date <= addDays(weekStart(fw - k, fyStart), days - 1)).length / w.length; });
  const frac = fr.reduce((a, b) => a + b, 0) / fr.length;
  const avg4 = prev.slice(0, 4).reduce((a, w) => a + w.length, 0) / Math.min(4, prev.length);
  const projectedN = Math.round(Math.max(so.length, frac > 0.05 ? so.length / frac : avg4));
  const st = weeklySteadiness(prev.map((w) => ({ n: w.length, promoters: w.filter((s) => s.ltr! >= 9).length })));
  if (!st) return null;
  const promoters = so.filter((s) => s.ltr! >= 9).length;
  const o = finishOdds({ n: so.length, promoters }, projectedN, st.rate, benchmark, st.m);
  if (!o) return null;
  const allowed = Math.floor((projectedN * (100 - benchmark)) / 100 + 1e-9);
  const budget = { allowed, left: allowed - (so.length - promoters), expected: Math.round(o.remaining * (1 - st.rate)) };
  return { fw, through, days, soFar: { n: so.length, promoters, pct: (100 * promoters) / so.length }, projectedN, chance: o.chance, likely: o.likely, needed: o.needed, remaining: o.remaining, rate: st.rate, budget };
}

/** A short brief for the team that owns an insight (redacted quotes, store numbers only). */
export function ownerBrief(o: OwnerInsight, base: Insights['base'], window: Insights['window'], storeName: (no: string) => string): string {
  const lines = [
    `HomeCare+ LTR: what members are telling ${o.def.owner} (FW${window.fromFw}–FW${window.toFw})`,
    '',
    `• ${o.mentions} member${o.mentions === 1 ? '' : 's'} described: ${o.def.what.toLowerCase()}. LTR among them: ${o.ltr.toFixed(0)}% (all members: ${base.ltr.toFixed(1)}%).`,
  ];
  if (o.detractors) lines.push(`• ${o.detractors} of them scored 0–8: ${o.shareOfDetractors.toFixed(0)}% of all ${base.detractors} detractors, worth about ${o.points.toFixed(1)} LTR points.`);
  if (o.promoters) lines.push(`• ${o.promoters} still scored 9–10 but described the problem; the associate absorbed it.`);
  if (o.rising) lines.push(o.before === 0 ? `• New: ${o.recent.toFixed(1)} mentions per 100 comments in the last 4 weeks, none in the 8 before.` : `• Rising: ${o.recent.toFixed(1)} mentions per 100 comments in the last 4 weeks vs ${o.before.toFixed(1)} in the 8 before.`);
  if (o.hotspot) lines.push(`• Most often in ${o.hotspot.division.charAt(0) + o.hotspot.division.slice(1).toLowerCase()}: ${o.hotspot.rate.toFixed(1)} per 100 comments vs ${o.hotspot.others.toFixed(1)} elsewhere.`);
  lines.push(`• Suggested: ${o.def.action}`, '', 'Examples (redacted):');
  for (const s of o.examples) lines.push(`  “${s.comment.replace(/\s+/g, ' ').slice(0, 220)}${s.comment.length > 220 ? '…' : ''}” (score ${s.ltr}, ${storeName(s.storeNo)}, FW${s.fw})`);
  return lines.join('\n');
}

/**
 * One line of LTR evidence per WBR section, for pasting into the deck. Only sections with evidence get a line.
 * Plain text, no customer names; numbers are the same ones the Insights screen shows.
 */
export function wbrLines(ins: Insights, outlook: WeekOutlook | null, benchmark: number): { section: string; line: string }[] {
  const out: { section: string; line: string }[] = [];
  const div = (d: string) => d.charAt(0) + d.slice(1).toLowerCase();
  const b = ins.base;
  out.push({ section: 'LTR', line: `FYTD LTR ${b.ltr.toFixed(1)}% on ${b.n.toLocaleString('en-US')} surveys. ${ins.lukewarm ? `7–8s are ${ins.lukewarm.shareOfDetractors.toFixed(0)}% of detractors (+${ins.lukewarm.points.toFixed(1)} pts at stake); converting two a week ≈ +${ins.lukewarm.twoAWeek.toFixed(1)} pts.` : ''}${outlook ? ` FW${outlook.fw} outlook: ${Math.round(outlook.chance * 100)}% chance of finishing at ${benchmark} (likely ${outlook.likely[0].toFixed(1)}–${outlook.likely[1].toFixed(1)}%).` : ''}`.trim() });
  for (const o of ins.owners) {
    const bits = [`${o.def.what} (${o.mentions} members): their LTR ${o.ltr.toFixed(0)}% (+${o.points.toFixed(1)} pts at stake).`];
    if (o.promoters >= 5) bits.push(`${o.promoters} of them still scored 9–10.`);
    if (o.rising) bits.push(o.before === 0 ? `New: ${o.recent.toFixed(1)} per 100 comments in the last 4 weeks, none in the 8 before.` : `Rising: ${o.recent.toFixed(1)} per 100 comments in the last 4 weeks vs ${o.before.toFixed(1)}.`);
    if (o.hotspot) bits.push(`Most in ${div(o.hotspot.division)}.`);
    if (o.def.id === 'scope' && ins.scopeReasons.length) bits.push(`Top reasons: ${ins.scopeReasons.filter((r) => r.id !== 'other').slice(0, 3).map((r) => `${r.label.toLowerCase()} (${r.total}, ${r.detractors} scored 0–8)`).join(', ')}.`);
    if (o.def.id === 'field' && ins.fieldReasons.length) bits.push(`By service: ${ins.fieldReasons.filter((r) => r.id !== 'other').slice(0, 3).map((r) => `${r.label.split(' (')[0].toLowerCase()} (${r.total})`).join(', ')}.`);
    out.push({ section: o.def.wbr, line: bits.join(' ') });
  }
  if (ins.weekday) out.push({ section: 'Capacity & scheduling', line: `Surveys answered ${ins.weekday.low.label} score ${ins.weekday.low.ltr.toFixed(1)}% vs ${ins.weekday.low.rest.toFixed(1)}% on other days (${ins.weekday.low.n} surveys, ${ins.weekday.low.z.toFixed(1)} SE).${/sunday|monday/i.test(ins.weekday.low.label) ? ' Relevant before adding Sunday/Monday availability.' : ''}` });
  if (ins.concentration?.systemic) out.push({ section: 'Regional performance', line: `Detractors are program-wide, not repeat stores: ${ins.concentration.flaggedRate.toFixed(1)}% vs ${ins.concentration.otherRate.toFixed(1)}% at stores with and without a recent detractor.` });
  return out;
}

export function wbrText(lines: { section: string; line: string }[], window: Insights['window']): string {
  const by = new Map<string, string[]>();
  for (const l of lines) by.set(l.section, [...(by.get(l.section) ?? []), l.line]);
  return [`HomeCare+ LTR evidence for the WBR (FW${window.fromFw}–FW${window.toFw})`, '', ...[...by].flatMap(([sec, ls]) => [sec, ...ls.map((x) => `• ${x}`), ''])].join('\n').trim();
}

// ───────────────────────────── appointment signals ─────────────────────────────
export interface Split { label: string; n: number; ltr: number }
export interface SplitSignal { a: Split; b: Split; z: number; strength: 'strong' | 'early' }
export interface ApptSignals {
  /** surveys linked to an appointment in the file */
  linked: number;
  /** visits closed as “completed with follow-up needed” vs closed normally */
  followUp: SplitSignal | null;
  /** visits with 1–2 services vs 4 or more */
  services: SplitSignal | null;
  /** LTR by the day of the visit */
  byDay: { day: number; n: number; ltr: number }[];
  autoCancel: { cancelled: number; auto: number; autoUnconfirmed: number } | null;
  /** completed-with-follow-up-needed visits in the last 7 days of the file with no survey yet: call them first */
  callFirst: AppointmentRecord[];
}

const split = (label: string, xs: SurveyRecord[]): Split => ({ label, n: xs.length, ltr: pct(xs.filter((s) => s.ltr! >= 9).length, xs.length) });
/** a = the group expected to score lower. Shown when both groups have 20+ surveys and the gap is 1.5+ standard errors. */
function splitSignal(a: Split, b: Split): SplitSignal | null {
  if (a.n < 20 || b.n < 20) return null;
  const z = zDiff(a.ltr / 100, a.n, b.ltr / 100, b.n);
  return z >= 1.5 ? { a, b, z, strength: z >= 2 ? 'strong' : 'early' } : null;
}
const followUpNeeded = (a: AppointmentRecord) => /follow.?up.?needed/i.test(a.fieldStatus ?? '');

/** `surveys` = LTR surveys (geo-filtered); `appts` = the appointment file, restricted to the same stores when filtered. */
/** `everySurvey` (any source, including Medallia-only responses) decides whether a visit already has a survey. */
export function appointmentSignals(surveys: SurveyRecord[], appts: AppointmentRecord[], everySurvey: SurveyRecord[] = surveys): ApptSignals | null {
  if (!appts.length) return null;
  const byId = new Map(appts.map((a) => [a.id, a]));
  const linked = surveys.filter((s) => s.ltr !== null && s.appointmentId && byId.has(normalizeApptId(s.appointmentId)))
    .map((s) => ({ s, a: byId.get(normalizeApptId(s.appointmentId))! }));
  const withField = linked.filter((x) => x.a.fieldStatus);
  const followUp = withField.length ? splitSignal(split('Follow-up needed', withField.filter((x) => followUpNeeded(x.a)).map((x) => x.s)), split('Closed normally', withField.filter((x) => !followUpNeeded(x.a)).map((x) => x.s))) : null;
  const withSvc = linked.filter((x) => x.a.services);
  const services = withSvc.length ? splitSignal(split('1–2 services', withSvc.filter((x) => x.a.services!.length > 0 && x.a.services!.length <= 2).map((x) => x.s)), split('4+ services', withSvc.filter((x) => x.a.services!.length >= 4).map((x) => x.s))) : null;
  const byDay = [0, 1, 2, 3, 4, 5, 6].map((d) => { const xs = linked.filter((x) => x.a.date && weekday(x.a.date) === d).map((x) => x.s); return { day: d, n: xs.length, ltr: pct(xs.filter((s) => s.ltr! >= 9).length, xs.length) }; });
  const cancelled = appts.filter((a) => /cancel/i.test(a.status ?? ''));
  const auto = cancelled.filter((a) => /auto.?cancel/i.test(a.reason ?? ''));
  const latest = appts.filter((a) => a.date && /complete/i.test(a.status ?? '')).reduce((m, a) => (a.date! > m ? a.date! : m), '');
  const surveyed = new Set(everySurvey.map((s) => (s.appointmentId ? normalizeApptId(s.appointmentId) : '')).filter(Boolean));
  const callFirst = latest ? appts.filter((a) => followUpNeeded(a) && a.date && a.date >= addDays(latest, -6) && a.date <= latest && !surveyed.has(a.id))
    .sort((x, y) => (y.date ?? '').localeCompare(x.date ?? '')) : [];
  return {
    linked: linked.length, followUp, services, byDay,
    autoCancel: auto.length >= 10 ? { cancelled: cancelled.length, auto: auto.length, autoUnconfirmed: auto.filter((a) => a.confirmed === false).length } : null,
    callFirst,
  };
}

export function apptWbrLines(sig: ApptSignals | null): { section: string; line: string }[] {
  if (!sig) return [];
  const out: { section: string; line: string }[] = [];
  const f = sig.followUp;
  if (f) out.push({ section: 'Field Support', line: `Visits closed as “completed with follow-up needed” score ${f.a.ltr.toFixed(1)}% vs ${f.b.ltr.toFixed(1)}% (${f.a.n} vs ${f.b.n} surveys, ${f.z.toFixed(1)} SE)${f.strength === 'early' ? ', early signal' : ''}. ${sig.callFirst.length} such visits in the last 7 days have no survey yet: call them first.` });
  const v = sig.services;
  if (v) out.push({ section: 'Pilots & Contact Center (exclusions)', line: `Visits with 1–2 services score ${v.a.ltr.toFixed(1)}% vs ${v.b.ltr.toFixed(1)}% with 4+ (${v.a.n} vs ${v.b.n} surveys)${v.strength === 'early' ? ', early signal' : ''}: members who can use few services are the lukewarm ones.` });
  const c = sig.autoCancel;
  if (c) out.push({ section: 'Technology & Contact Center', line: `${c.auto} of ${c.cancelled} cancelled appointments were auto-cancelled by the system; ${c.autoUnconfirmed} of those were never confirmed. A confirmation the member can answer (2-way text) targets this directly.` });
  return out;
}
