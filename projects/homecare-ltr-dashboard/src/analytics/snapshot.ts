/**
 * Director Snapshot: the whole program on one page for one fiscal week. Always company-wide (geography filters are
 * ignored). LTR uses Medallia's number when the Analytics export covers the week (that's the number directors know),
 * else the Tracker, and says which. No customer names; quotes are redacted comments with no redaction tokens left.
 * Pure function; tested in snapshot.test.ts.
 */
import type { AttributeKey, AttributeWeekly, FollowUpRecord, SubscriptionWeek, SurveyRecord, ThemeTag } from '@/domain/types';
import type { MedalliaRange } from '@/ingest/types';
import { countsForLtr } from '@/domain/survey';
import { ATTRIBUTE_BY_KEY } from '@/domain/attributes';
import { closeTheLoop, regions as regionRows } from './hub';
import { pointsLost, NO_COMMENT, UNTAGGED } from './pointsLost';
import { weeklySubs } from './subscriptions';
import { memberRequests } from './memberRequests';
import { emergingTopics } from './emerging';
import { pickRecognitions } from './recognition';
import { ytdRangeFor } from '@/slide/model';

export type LtrSource = 'Medallia' | 'Tracker';
export interface LtrPoint { fw: number; pct: number | null; n: number; source: LtrSource }
export interface SnapshotInput {
  surveys: SurveyRecord[];
  tags: Map<string, ThemeTag>;
  analytics: AttributeWeekly[];
  ranges: MedalliaRange[];
  followups: FollowUpRecord[];
  subscriptionWeeks: SubscriptionWeek[];
  fw: number;
  goal: number;
  themeName: (id: string) => string;
  storeLabel: (no: string) => string;
  now?: Date;
}
export interface Snapshot {
  fw: number;
  goal: number;
  ltr: LtrPoint;
  prior: LtrPoint | null;
  ytd: { pct: number | null; n: number; source: LtrSource; from: number } | null;
  trend: LtrPoint[];
  /** Tracker vs Medallia for the week, when both exist (so the gap can be explained) */
  trackerWeek: { pct: number | null; n: number };
  /** Regions over the last 4 weeks (weekly counts per region are too small), vs the 4 weeks before; ranked only with 20+ surveys. */
  regions: { region: string; pct: number | null; n: number; delta: number | null; below: boolean; small: boolean }[];
  regionWeeks: { from: number; to: number };
  causes: { theme: string; label: string; count: number; pts: number; priorPts: number | null; quote: string | null }[];
  lostTotal: number;
  drivers: { key: AttributeKey; label: string; pct: number; prior: number | null }[] | null;
  followUp: { total: number; documented: number; open: number; overdue: number } | null;
  subs: { net: number; prior: number | null; fytd: number; instore: number } | null;
  asks: { label: string; surveys: number }[];
  emerging: string[];
  recognition: { associate: string; store: string; score: number; points: string[]; quote: string | null }[];
}

export const REGION_MIN_N = 20;
const pctOf = (xs: SurveyRecord[]) => { const n = xs.length; return { pct: n ? (100 * xs.filter((s) => s.ltr! >= 9).length) / n : null, n }; };
/** A short, clean quote: no redaction token, at most `max` characters (cut at a sentence end when possible). */
export function cleanQuote(text: string, max = 160): string | null {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length < 20 || /\[[a-z#]+\]/i.test(t)) return null;
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  return end > 40 ? cut.slice(0, end + 1) : `${cut.slice(0, cut.lastIndexOf(' '))}…`;
}

export function buildSnapshot(inp: SnapshotInput): Snapshot {
  const { fw, goal, tags } = inp;
  const all = inp.surveys.filter((s) => countsForLtr(s) && s.ltr !== null && s.ltr >= 0 && s.ltr <= 10);
  const wk = (f: number) => all.filter((s) => s.fw === f);
  const med = new Map(inp.analytics.filter((a) => a.attr === 'ltr').map((a) => [a.fw, a]));
  const point = (f: number): LtrPoint => {
    const m = med.get(f);
    if (m && m.n > 0) return { fw: f, pct: m.pct, n: m.n, source: 'Medallia' };
    const t = pctOf(wk(f));
    return { fw: f, ...t, source: 'Tracker' };
  };
  const ltr = point(fw);
  const priorPt = fw > 1 ? point(fw - 1) : null;
  const trend = Array.from({ length: 8 }, (_, i) => fw - 7 + i).filter((f) => f >= 1).map(point).filter((p) => p.n > 0);

  const range = ytdRangeFor(inp.ranges, fw);
  const fy = all.filter((s) => s.fw >= 1 && s.fw <= fw);
  const ytd = range?.ltr != null ? { pct: range.ltr, n: range.n ?? 0, source: 'Medallia' as const, from: range.fwFrom }
    : fy.length ? { ...pctOf(fy), source: 'Tracker' as const, from: 1 } : null;

  const cur = wk(fw), prev = wk(fw - 1);
  const rFrom = Math.max(1, fw - 3);
  const in4 = (a: number, b: number) => all.filter((s) => s.fw >= a && s.fw <= b);
  const regions = regionRows(in4(rFrom, fw), in4(Math.max(1, rFrom - 4), rFrom - 1), 1).map((r) => ({ region: r.region, pct: r.pct, n: r.n, delta: r.delta, small: r.n < REGION_MIN_N, below: r.pct !== null && r.pct < goal && r.n >= REGION_MIN_N }))
    .sort((a, b) => Number(a.small) - Number(b.small) || (a.pct ?? 101) - (b.pct ?? 101));

  const pl = pointsLost(cur, tags, goal, prev);
  const causes = pl.rows.filter((r) => r.theme !== NO_COMMENT && r.theme !== UNTAGGED).slice(0, 3).map((r) => {
    const q = cur.filter((s) => s.ltr! <= 8 && tags.get(s.id)?.primary === r.theme).sort((a, b) => b.date.localeCompare(a.date))
      .map((s) => cleanQuote(s.comment)).find(Boolean) ?? null;
    return { theme: r.theme, label: inp.themeName(r.theme), count: r.count, pts: r.pts, priorPts: r.priorPts, quote: q };
  });

  const aw = inp.analytics.filter((a) => a.attr !== 'ltr');
  const at = (f: number) => new Map(aw.filter((a) => a.fw === f).map((a) => [a.attr as AttributeKey, a.pct]));
  const nowA = at(fw), prevA = at(fw - 1);
  const drivers = nowA.size ? [...nowA].sort((a, b) => a[1] - b[1]).slice(0, 2)
    .map(([key, pct]) => ({ key, label: ATTRIBUTE_BY_KEY[key]?.label ?? key, pct, prior: prevA.get(key) ?? null })) : null;

  const loop = closeTheLoop(cur, inp.followups, tags, inp.now ?? new Date());
  const followUp = inp.followups.length && loop.total ? { total: loop.total, documented: loop.total - loop.open, open: loop.open, overdue: loop.overdue } : null;

  const subYears = [...new Set(inp.subscriptionWeeks.filter((w) => w.fw === fw).map((w) => w.fy))].sort();
  const subFy = subYears[subYears.length - 1];
  const rows = subFy !== undefined ? weeklySubs(inp.subscriptionWeeks, [], subFy) : [];
  const r = rows.find((x) => x.fw === fw);
  const subs = r ? { net: r.subs, prior: rows.find((x) => x.fw === fw - 1)?.subs ?? null, fytd: rows.filter((x) => x.fw <= fw).reduce((a, x) => a + x.subs, 0), instore: r.instore } : null;

  const asks = memberRequests(fy, fw, tags, 5).map((x) => ({ label: x.label, surveys: x.surveys }));
  const emerging = emergingTopics(all.filter((s) => s.fw <= fw), tags, fw, 4, 5).map((t) => t.label);
  const usedQuotes = new Set<string>();
  const recognition = pickRecognitions(cur.filter((s) => !!s.associate), tags, 3).map((c) => {
    const q = cleanQuote(c.s.comment, 140);
    const quote = q && !usedQuotes.has(q) ? q : null;
    if (quote) usedQuotes.add(quote);
    return { associate: c.associate!, store: inp.storeLabel(c.s.storeNo), score: c.s.ltr!, points: c.points.slice(0, 3).map((p) => p.chip), quote };
  });

  return { fw, goal, ltr, prior: priorPt && priorPt.n ? priorPt : null, ytd, trend, trackerWeek: pctOf(cur), regions, regionWeeks: { from: rFrom, to: fw }, causes, lostTotal: pl.lost, drivers, followUp, subs, asks, emerging, recognition };
}
