import { describe, expect, it } from 'vitest';
import { demoDataset } from '@/test/demoDataset';
import { countsForLtr } from '@/domain/survey';
import { themeName } from '@/domain/taxonomy';
import type { SurveyRecord } from '@/domain/types';
import { closeTheLoop, drivers, headline, inWeeks, journey, ltrOf, period, quotes, regions, weekAlerts, whatMoved, withTheme, zDiff } from './hub';

const ds = demoDataset();
const all = ds.surveys.filter(countsForLtr);
const p = period(40, 4);
const cur = inWeeks(all, p.from, p.to), prior = inWeeks(all, p.priorFrom, p.priorTo);

describe('Voice of Customer Hub (demo data)', () => {
  it('period: last 4 weeks vs the 4 before', () => {
    expect(p).toEqual({ from: 37, to: 40, priorFrom: 33, priorTo: 36, weeks: 4 });
  });

  it('what moved LTR: theme steps add up exactly to the change', () => {
    const m = whatMoved(cur, prior, ds.tags);
    expect(m.start).toBeCloseTo(ltrOf(prior).pct!, 9);
    expect(m.end).toBeCloseTo(ltrOf(cur).pct!, 9);
    expect(m.steps.length).toBeLessThanOrEqual(7);
    expect(m.start! + m.steps.reduce((a, s) => a + s.delta, 0)).toBeCloseTo(m.end!, 9);
  });

  it('driver quadrant: every driver placed; at most one urgent, and only in "fix first"', () => {
    const d = drivers(cur);
    expect(d.points.length).toBeGreaterThan(3);
    const urgent = d.points.filter((x) => x.urgent);
    expect(urgent.length).toBeLessThanOrEqual(1);
    for (const u of urgent) expect(u.quadrant).toBe('fix');
    for (const x of d.points) expect(x.ltrTop).toBeGreaterThanOrEqual(x.ltrRest - 20);
  });

  it('journey: five steps, exactly one weakest, follow-up uses the follow-up file', () => {
    const j = journey(cur, ds.followups);
    expect(j.map((s) => s.label)).toEqual(['Enroll', 'Schedule', 'Service visit', 'Follow-up', 'Renewal']);
    expect(j.filter((s) => s.weakest)).toHaveLength(1);
    const fu = j.find((s) => s.id === 'followup')!;
    expect(fu.n).toBe(ltrOf(cur).detractors);
  });

  it('regions: an alert needs a real drop (z ≤ −2) on 10+ surveys both periods', () => {
    for (const r of regions(cur, prior)) if (r.alert) { expect(r.z!).toBeLessThanOrEqual(-2); expect(r.n).toBeGreaterThanOrEqual(10); }
    expect(zDiff({ pct: 80, n: 100 }, { pct: 95, n: 100 })!).toBeLessThan(-2);
    expect(Math.abs(zDiff({ pct: 92, n: 20 }, { pct: 94, n: 20 })!)).toBeLessThan(2);
  });

  it('week alerts: a region that collapses week over week is flagged', () => {
    const mk = (region: string, fw: number, ltrs: number[]): SurveyRecord[] => ltrs.map((ltr, i) => ({ id: `${region}-${fw}-${i}`, fw, date: '2026-11-01', storeNo: '1', region, ltr, comment: '', sourceFile: 'test' }));
    const a = weekAlerts([...mk('R9', 41, Array(20).fill(10).map((v, i) => (i < 8 ? 3 : v)))], mk('R9', 40, Array(20).fill(10)), new Map(), themeName);
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ kind: 'region', id: 'R9', direction: 'down' });
  });

  it('close the loop: cases are the 0–8 surveys; over 48 hours open is overdue', () => {
    const l = closeTheLoop(cur, ds.followups, ds.tags, new Date('2026-12-01T12:00:00'));
    expect(l.total).toBe(ltrOf(cur).detractors);
    expect(l.open).toBe(l.cases.filter((c) => c.status !== 'Documented').length);
    expect(l.overdue).toBeLessThanOrEqual(l.open);
    expect(l.cases.every((c) => !c.overdue || c.hoursOpen > 48)).toBe(true);
  });

  it('quotes: one per voice, and a theme slice keeps only that theme', () => {
    const q = quotes(cur, ds.tags);
    expect(new Set(q.map((x) => x.voice)).size).toBe(q.length);
    const assoc = withTheme(cur, ds.tags, 'associate');
    for (const x of quotes(assoc, ds.tags, 2)) expect(assoc.some((s) => s.id === x.id)).toBe(true);
  });

  it('headline names the change and one action', () => {
    const h = headline(whatMoved(cur, prior, ds.tags), drivers(cur), themeName);
    expect(h).toMatch(/^LTR is (up|down) \d+\.\d pts to \d+\.\d%\.|^LTR is \d+\.\d%\./);
    expect(h.split('. ').length).toBe(2);
  });
});
