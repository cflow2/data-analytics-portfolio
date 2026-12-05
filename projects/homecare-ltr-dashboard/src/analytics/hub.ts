/**
 * Voice of Customer Hub: the executive read of the last few fiscal weeks against the few before them.
 * Everything here is LTR (9–10 ÷ valid 0–10), Medallia's driver questions (top-2 box) and the follow-up file;
 * the Hub never invents NPS, CSAT or effort numbers the data doesn't have.
 */
import { ATTRIBUTES } from '@/domain/attributes';
import { DEFAULT_FOLLOWUP_DAYS, followUpDue } from '@/domain/tracker';
import type { AttributeKey, AttributeWeekly, FollowUpRecord, SurveyRecord, ThemeTag } from '@/domain/types';
import { ltrSummary, top2Box } from '@/lib/ltr';
import { NO_COMMENT, UNTAGGED } from './pointsLost';

export type HubRole = 'exec' | 'region' | 'market';

/** A slice picked by clicking a chart: a comment theme or a region. */
export type Slice = { kind: 'theme'; id: string; label: string } | null;

export interface Period { from: number; to: number; priorFrom: number; priorTo: number; weeks: number }
export function period(toFw: number, weeks = 4): Period {
  const from = Math.max(1, toFw - weeks + 1);
  return { from, to: toFw, priorFrom: Math.max(1, from - weeks), priorTo: from - 1, weeks };
}
export const inWeeks = (xs: SurveyRecord[], from: number, to: number) => xs.filter((s) => s.fw >= from && s.fw <= to);
const scored = (xs: SurveyRecord[]) => xs.filter((s) => s.ltr !== null && s.ltr >= 0 && s.ltr <= 10);
export const ltrOf = (xs: SurveyRecord[]) => ltrSummary(xs.map((s) => s.ltr));

/** The theme a survey's comment is about: its primary tag, "no comment", or "not tagged yet". */
export function themeOf(s: SurveyRecord, tags: Map<string, ThemeTag>): string {
  if (!s.comment.trim()) return NO_COMMENT;
  return tags.get(s.id)?.primary ?? UNTAGGED;
}
/** Surveys whose comment touches a theme (primary or secondary tag). */
export function withTheme(xs: SurveyRecord[], tags: Map<string, ThemeTag>, theme: string): SurveyRecord[] {
  if (theme === NO_COMMENT || theme === UNTAGGED) return xs.filter((s) => themeOf(s, tags) === theme);
  return xs.filter((s) => { const t = tags.get(s.id); return !!t && (t.primary === theme || t.secondary.includes(theme)); });
}

// ── What moved LTR ────────────────────────────────────────────────────────────────────────────────
export interface MoveStep { theme: string; delta: number; cur: number; prior: number; curCount: number; priorCount: number }
export interface Moved { start: number | null; end: number | null; priorN: number; n: number; steps: MoveStep[] }

/**
 * LTR = 100 − Σ (points lost to each theme), where a theme's points lost = 100 × its 0–8 surveys ÷ all surveys.
 * So the change in LTR splits exactly into each theme's change in points lost (sign flipped: fewer lost = a gain).
 * The steps sum to end − start.
 */
export function whatMoved(cur: SurveyRecord[], prior: SurveyRecord[], tags: Map<string, ThemeTag>, keep = 6): Moved {
  const c = scored(cur), p = scored(prior);
  const lost = (xs: SurveyRecord[]) => {
    const m = new Map<string, number>();
    for (const s of xs) if (s.ltr! <= 8) m.set(themeOf(s, tags), (m.get(themeOf(s, tags)) ?? 0) + 1);
    return m;
  };
  const lc = lost(c), lp = lost(p);
  const start = p.length ? ltrOf(p).pct : null, end = c.length ? ltrOf(c).pct : null;
  if (start === null || end === null) return { start, end, priorN: p.length, n: c.length, steps: [] };
  const all = [...new Set([...lc.keys(), ...lp.keys()])].map((theme) => {
    const cur = (100 * (lc.get(theme) ?? 0)) / c.length, prior = (100 * (lp.get(theme) ?? 0)) / p.length;
    return { theme, delta: prior - cur, cur, prior, curCount: lc.get(theme) ?? 0, priorCount: lp.get(theme) ?? 0 };
  }).sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta) || a.theme.localeCompare(b.theme));
  const steps = all.slice(0, keep);
  const rest = all.slice(keep);
  if (rest.length) {
    const sum = (k: 'delta' | 'cur' | 'prior' | 'curCount' | 'priorCount') => rest.reduce((a, r) => a + r[k], 0);
    steps.push({ theme: 'rest', delta: sum('delta'), cur: sum('cur'), prior: sum('prior'), curCount: sum('curCount'), priorCount: sum('priorCount') });
  }
  return { start, end, priorN: p.length, n: c.length, steps };
}

// ── Where to act (driver quadrant) ────────────────────────────────────────────────────────────────
export type Quadrant = 'fix' | 'protect' | 'maintain' | 'monitor';
export interface DriverPoint {
  key: AttributeKey; label: string; theme: string;
  /** % top-2 box */
  perf: number; n: number;
  /** LTR among members who rated this top-2 minus LTR among those who didn't (pts) */
  impact: number; ltrTop: number; ltrRest: number; nRest: number;
  quadrant: Quadrant; urgent: boolean;
}
export interface Drivers { points: DriverPoint[]; impactMid: number; perfMid: number }

/** Needs per-survey driver answers (Medallia Responses). Drivers with fewer than 5 non-top-2 answers are left out. */
export function drivers(cur: SurveyRecord[], minN = 20): Drivers {
  const c = scored(cur);
  const pts = ATTRIBUTES.flatMap((a) => {
    const rated = c.filter((s) => s.attrs?.[a.key] !== undefined && s.attrs[a.key] !== null);
    const t = top2Box(rated.map((s) => s.attrs![a.key]));
    if (t.pct === null || t.n < minN) return [];
    const top = rated.filter((s) => s.attrs![a.key]! >= 9), rest = rated.filter((s) => s.attrs![a.key]! < 9);
    if (rest.length < 5 || top.length < 5) return [];
    const ltrTop = ltrOf(top).pct!, ltrRest = ltrOf(rest).pct!;
    return [{ key: a.key, label: a.label, theme: a.relatedTheme, perf: t.pct, n: t.n, impact: ltrTop - ltrRest, ltrTop, ltrRest, nRest: rest.length, quadrant: 'monitor' as Quadrant, urgent: false }];
  });
  if (!pts.length) return { points: [], impactMid: 0, perfMid: 0 };
  const sorted = pts.map((p) => p.impact).sort((a, b) => a - b);
  const impactMid = sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
  const perfMid = pts.reduce((a, p) => a + p.perf, 0) / pts.length;
  for (const p of pts) {
    const hi = p.impact >= impactMid, good = p.perf >= perfMid;
    p.quadrant = hi ? (good ? 'protect' : 'fix') : good ? 'maintain' : 'monitor';
  }
  const fix = pts.filter((p) => p.quadrant === 'fix');
  if (fix.length) fix.reduce((a, b) => (b.impact * (100 - b.perf) > a.impact * (100 - a.perf) ? b : a)).urgent = true;
  return { points: pts, impactMid, perfMid };
}

// ── Customer journey ──────────────────────────────────────────────────────────────────────────────
export interface JourneyStep { id: string; label: string; pct: number | null; n: number; source: string; theme: string; weakest: boolean }

/**
 * Weekly driver scores from the Medallia Analytics export, pooled over a period (weighted by sample size).
 * Used when the Responses export has no per-member driver answers; company-wide only.
 */
export function weeklyTop2(rows: AttributeWeekly[], keys: AttributeKey[], from: number, to: number): { pct: number | null; n: number } {
  const r = rows.filter((x) => x.fw >= from && x.fw <= to && (keys as string[]).includes(x.attr) && x.n > 0);
  const n = r.reduce((a, x) => a + x.n, 0);
  return n ? { pct: r.reduce((a, x) => a + x.pct * x.n, 0) / n, n: Math.round(n / keys.length) } : { pct: null, n: 0 };
}

const avgTop2 = (xs: SurveyRecord[], keys: AttributeKey[], weekly?: { rows: AttributeWeekly[]; from: number; to: number }) => {
  const parts = keys.map((k) => top2Box(xs.map((s) => s.attrs?.[k]))).filter((t) => t.pct !== null && t.n > 0);
  if (!parts.length) return weekly ? weeklyTop2(weekly.rows, keys, weekly.from, weekly.to) : { pct: null, n: 0 };
  const n = parts.reduce((a, t) => a + t.n, 0);
  return { pct: parts.reduce((a, t) => a + t.top2, 0) / n * 100, n: Math.max(...parts.map((t) => t.n)) };
};

/**
 * Five steps a member goes through, each scored from the closest Medallia question; follow-up is the share of
 * detractors whose store follow-up is documented (the closed loop), since there's no survey question for it.
 */
export function journey(cur: SurveyRecord[], followups: FollowUpRecord[], weekly?: { rows: AttributeWeekly[]; from: number; to: number }): JourneyStep[] {
  const c = scored(cur);
  const dets = c.filter((s) => s.ltr! <= 8);
  const fu = new Map(followups.filter((f) => f.surveyId).map((f) => [f.surveyId!, f]));
  const documented = dets.filter((d) => fu.get(d.id)?.status === 'Documented').length;
  const steps: Omit<JourneyStep, 'weakest'>[] = [
    { id: 'enroll', label: 'Enroll', ...avgTop2(c, ['processPrior'], weekly), source: 'Ease of process before the visit, % 9–10', theme: 'appointment' },
    { id: 'schedule', label: 'Schedule', ...avgTop2(c, ['scheduling'], weekly), source: 'Ease of scheduling, % 9–10', theme: 'appointment' },
    { id: 'visit', label: 'Service visit', ...avgTop2(c, ['quality', 'craftsmanship', 'professionalism', 'knowledge'], weekly), source: 'Quality, craftsmanship, professionalism and knowledge, % 9–10', theme: 'associate' },
    { id: 'followup', label: 'Follow-up', pct: dets.length ? (100 * documented) / dets.length : null, n: dets.length, source: 'Detractors with a documented store follow-up', theme: 'completion' },
    { id: 'renewal', label: 'Renewal', ...avgTop2(c, ['overall', 'value'], weekly), source: 'Overall subscription and value for money, % 9–10', theme: 'value' },
  ];
  const valid = steps.filter((s) => s.pct !== null && s.n > 0);
  const low = valid.length > 1 ? valid.reduce((a, b) => (b.pct! < a.pct! ? b : a)) : null;
  return steps.map((s) => ({ ...s, weakest: s === low }));
}

// ── Regions ───────────────────────────────────────────────────────────────────────────────────────
export interface RegionRow { region: string; pct: number | null; n: number; prior: number | null; priorN: number; delta: number | null; z: number | null; alert: boolean }

/** Two-proportion z for LTR now vs before; |z| ≥ 2 is more than chance. */
export function zDiff(a: { pct: number | null; n: number }, b: { pct: number | null; n: number }): number | null {
  if (a.pct === null || b.pct === null || !a.n || !b.n) return null;
  const p1 = a.pct / 100, p2 = b.pct / 100, p = (p1 * a.n + p2 * b.n) / (a.n + b.n);
  const se = Math.sqrt(p * (1 - p) * (1 / a.n + 1 / b.n));
  return se ? (p1 - p2) / se : null;
}

export function regions(cur: SurveyRecord[], prior: SurveyRecord[], minN = 10): RegionRow[] {
  const by = (xs: SurveyRecord[]) => {
    const m = new Map<string, SurveyRecord[]>();
    for (const s of scored(xs)) if (s.region) m.set(s.region, [...(m.get(s.region) ?? []), s]);
    return m;
  };
  const c = by(cur), p = by(prior);
  return [...new Set([...c.keys(), ...p.keys()])].map((region) => {
    const a = ltrOf(c.get(region) ?? []), b = ltrOf(p.get(region) ?? []);
    const delta = a.pct !== null && b.pct !== null ? a.pct - b.pct : null;
    const z = zDiff(a, b);
    return { region, pct: a.pct, n: a.n, prior: b.pct, priorN: b.n, delta, z, alert: a.n >= minN && b.n >= minN && z !== null && z <= -2 };
  }).sort((x, y) => (x.pct ?? 999) - (y.pct ?? 999) || x.region.localeCompare(y.region, undefined, { numeric: true }));
}

export interface Alert { kind: 'region' | 'theme'; id: string; text: string; direction: 'up' | 'down' }

/** Week-over-week changes that are more than chance: a region's LTR, or a theme's share of 0–8 surveys. */
export function weekAlerts(week: SurveyRecord[], prevWeek: SurveyRecord[], tags: Map<string, ThemeTag>, themeLabel: (id: string) => string, minN = 10): Alert[] {
  const out: Alert[] = [];
  for (const r of regions(week, prevWeek, minN)) {
    if (r.n < minN || r.priorN < minN || r.z === null || Math.abs(r.z) < 2) continue;
    const dir = r.z > 0 ? 'up' : 'down';
    out.push({ kind: 'region', id: r.region, direction: dir, text: `${r.region} ${dir === 'up' ? 'rose' : 'fell'} ${Math.abs(r.delta!).toFixed(1)} pts week over week (${r.prior!.toFixed(1)}% → ${r.pct!.toFixed(1)}%, ${r.priorN} → ${r.n} surveys).` });
  }
  const w = scored(week), pw = scored(prevWeek);
  if (w.length >= minN && pw.length >= minN) {
    const themes = new Set([...w, ...pw].filter((s) => s.ltr! <= 8).map((s) => themeOf(s, tags)));
    for (const t of themes) {
      if (t === NO_COMMENT || t === UNTAGGED) continue;
      const a = w.filter((s) => s.ltr! <= 8 && themeOf(s, tags) === t).length, b = pw.filter((s) => s.ltr! <= 8 && themeOf(s, tags) === t).length;
      // share of surveys that were a 0–8 about this theme; "up" here means more complaints
      const z = zDiff({ pct: (100 * a) / w.length, n: w.length }, { pct: (100 * b) / pw.length, n: pw.length });
      if (z !== null && z >= 2 && a >= 3) out.push({ kind: 'theme', id: t, direction: 'down', text: `${themeLabel(t)}: ${a} detractors this week vs ${b} the week before.` });
    }
  }
  return out;
}

// ── Close the loop ────────────────────────────────────────────────────────────────────────────────
export interface LoopCase { surveyId: string; score: number; theme: string; region: string; storeNo: string; date: string; hoursOpen: number; status: 'Documented' | 'Email only' | 'Missing'; overdue: boolean; open: boolean }
export interface Loop { total: number; open: number; overdue: number; recoveredPct: number | null; cases: LoopCase[] }

/** Every 0–8 survey in the period is a case; it's closed once the store's follow-up is documented. Open past its Follow-up Due date (survey date + 2 business days unless the tracker says otherwise) = overdue. */
export function closeTheLoop(cur: SurveyRecord[], followups: FollowUpRecord[], tags: Map<string, ThemeTag>, now: Date, dueDays = DEFAULT_FOLLOWUP_DAYS): Loop {
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const fu = new Map(followups.filter((f) => f.surveyId).map((f) => [f.surveyId!, f]));
  const cases = scored(cur).filter((s) => s.ltr! <= 8).map((s) => {
    const status = fu.get(s.id)?.status ?? 'Missing';
    const hoursOpen = Math.max(0, Math.round((now.getTime() - new Date(`${s.date}T12:00:00`).getTime()) / 3_600_000));
    const open = status !== 'Documented';
    return { surveyId: s.id, score: s.ltr!, theme: themeOf(s, tags), region: s.region, storeNo: s.storeNo, date: s.date, hoursOpen, status, open, overdue: open && today > (fu.get(s.id)?.dueDate ?? followUpDue(s.date, dueDays)) };
  }).sort((a, b) => Number(b.open) - Number(a.open) || b.hoursOpen - a.hoursOpen || a.score - b.score);
  const open = cases.filter((c) => c.open).length;
  return { total: cases.length, open, overdue: cases.filter((c) => c.overdue).length, recoveredPct: cases.length ? (100 * (cases.length - open)) / cases.length : null, cases };
}

// ── In their words ────────────────────────────────────────────────────────────────────────────────
export type Voice = 'Promoter' | 'Passive' | 'Detractor';
export const voiceOf = (ltr: number): Voice => (ltr >= 9 ? 'Promoter' : ltr >= 7 ? 'Passive' : 'Detractor');
export interface Quote { id: string; text: string; voice: Voice; theme: string; region: string; storeNo: string; date: string; score: number }

/** One quote per voice (more with `perVoice`), newest first, tagged comments of a readable length preferred. */
export function quotes(cur: SurveyRecord[], tags: Map<string, ThemeTag>, perVoice = 1): Quote[] {
  const c = scored(cur).filter((s) => s.comment.trim().length >= 20);
  const rank = (s: SurveyRecord) => (tags.has(s.id) ? 0 : 1) * 1e6 + Math.abs(s.comment.length - 140);
  const out: Quote[] = [];
  for (const v of ['Promoter', 'Passive', 'Detractor'] as Voice[]) {
    const pick = c.filter((s) => voiceOf(s.ltr!) === v).sort((a, b) => b.date.localeCompare(a.date) || rank(a) - rank(b)).slice(0, perVoice * 4)
      .sort((a, b) => rank(a) - rank(b)).slice(0, perVoice);
    for (const s of pick) out.push({ id: s.id, text: s.comment.trim(), voice: v, theme: themeOf(s, tags), region: s.region, storeNo: s.storeNo, date: s.date, score: s.ltr! });
  }
  return out;
}

// ── Headline ──────────────────────────────────────────────────────────────────────────────────────
/** One sentence: where LTR went, and the one thing to do about it. */
export function headline(m: Moved, d: Drivers, label: (theme: string) => string): string {
  if (m.end === null) return 'No surveys in this period yet.';
  const delta = m.start === null ? null : m.end - m.start;
  const urgent = d.points.find((p) => p.urgent);
  const worst = [...m.steps].filter((s) => s.theme !== 'rest' && s.theme !== NO_COMMENT && s.theme !== UNTAGGED).sort((a, b) => a.delta - b.delta)[0];
  const first = delta === null || Math.abs(delta) < 0.05 ? `LTR is ${m.end.toFixed(1)}%.`
    : `LTR is ${delta > 0 ? 'up' : 'down'} ${Math.abs(delta).toFixed(1)} pts to ${m.end.toFixed(1)}%.`;
  const what = urgent ? urgent.label.toLowerCase() : worst && worst.delta < 0 ? label(worst.theme).toLowerCase() : null;
  if (!what) return `${first} No single issue stands out.`;
  return `${first} ${delta !== null && delta > 0 ? `Fix ${what} to protect the gain.` : `Fix ${what} first.`}`;
}
