import { describe, expect, it } from 'vitest';
import type { SurveyRecord } from '@/domain/types';
import { SCOPE_REASONS, buildInsights, concentration, wbrLines, wbrText, finishOdds, ownerBrief, ownerMatches, weekdayEffect, weeklySteadiness, weekOutlook } from './insights';
import { addDays } from '@/lib/dates';
import { weekStart } from '@/lib/fiscal';

let id = 0;
const sv = (fw: number, ltr: number, comment = '', o: Partial<SurveyRecord> = {}): SurveyRecord =>
  ({ id: `s${id++}`, source: 'tracker', fw, date: addDays(weekStart(fw), 3), storeNo: '0101', region: 'R1', division: 'NORTH', ltr, comment, sourceFile: 'x', ...o });

describe('owner signals in comments', () => {
  it('match what members describe, not single words', () => {
    expect(ownerMatches('I will be cancelling my membership, not worth it')).toContain('churn');
    expect(ownerMatches('They don’t service tankless water heaters')).toContain('scope');
    expect(ownerMatches('Nobody told me — I was not informed I had to buy my own filters')).toEqual(expect.arrayContaining(['sales']));
    expect(ownerMatches('He didn’t know how to flush the water heater; needs more training')).toContain('training');
    expect(ownerMatches('The associate didn’t have a tall enough ladder, so he has to come back')).toContain('resources');
    expect(ownerMatches('After the visit the dryer stopped working and the breaker was not turned back on')).toContain('field');
    expect(ownerMatches('Never received a confirmation email and was on hold for 20 minutes')).toContain('booking');
    expect(ownerMatches('No one showed up and no one called')).toContain('arrival');
    // praise that uses the same words doesn't count
    expect(ownerMatches('Great representative, very knowledgeable, brought his own ladder')).toEqual([]);
    expect(ownerMatches('So glad I signed up, worth every penny')).toEqual([]);
  });

  it('shows a team only with evidence: enough mentions and an LTR gap, absorbed friction or a rising trend', () => {
    const s: SurveyRecord[] = [];
    for (let fw = 1; fw <= 12; fw++) for (let i = 0; i < 20; i++) s.push(sv(fw, 10, i === 0 ? 'Great visit' : ''));
    for (let i = 0; i < 6; i++) s.push(sv(10, 3, 'Thinking of cancelling my subscription, not worth it'));
    s.push(sv(11, 4, 'No one showed up')); // a single mention: no card
    const ins = buildInsights(s, 12, () => 'NORTH');
    expect(ins.owners.map((o) => o.def.id)).toEqual(['churn']);
    const churn = ins.owners[0];
    expect(churn).toMatchObject({ mentions: 6, detractors: 6, promoters: 0, ltr: 0 });
    expect(churn.evidence).toContain('ltr-gap');
    expect(churn.shareOfDetractors).toBeCloseTo((100 * 6) / 7);
    expect(churn.points).toBeCloseTo((100 * 6) / ins.base.n);
    expect(ins.teamPoints).toEqual({ detractors: 6, points: (100 * 6) / ins.base.n });
    const brief = ownerBrief(churn, ins.base, ins.window, (no) => `store ${no}`);
    expect(brief).toMatch(/^HomeCare\+ LTR: what members are telling P&L \/ Retention \(FW1–FW12\)/);
    expect(brief).toMatch(/6 members described/);
  });

  it('counts friction in 9–10s as an early warning', () => {
    const s: SurveyRecord[] = [];
    for (let fw = 1; fw <= 12; fw++) for (let i = 0; i < 20; i++) s.push(sv(fw, 10));
    for (let i = 0; i < 6; i++) s.push(sv(12, 10, 'Great tech, but I never received a confirmation email and the website wouldn’t let me book'));
    const ins = buildInsights(s, 12, () => 'NORTH');
    expect(ins.absorbed.total).toBe(6);
    expect(ins.owners[0].def.id).toBe('booking');
    expect(ins.owners[0].evidence).toEqual(expect.arrayContaining(['absorbed', 'rising']));
  });
});

describe('patterns', () => {
  it('survey-day effect needs 100+ surveys and 2+ standard errors', () => {
    const s: SurveyRecord[] = [];
    const sun = '2026-11-22', tue = '2026-11-24';
    for (let i = 0; i < 150; i++) s.push(sv(43, i % 5 === 0 ? 5 : 10, '', { date: sun })); // 80%
    for (let i = 0; i < 600; i++) s.push(sv(43, i % 20 === 0 ? 5 : 10, '', { date: tue })); // 95%
    const w = weekdayEffect(s)!;
    expect(w.low.label).toMatch(/Sunday/);
    expect(w.low.ltr).toBeCloseTo(80);
    expect(w.low.z).toBeGreaterThan(2);
    expect(weekdayEffect(s.slice(0, 50).concat(s.slice(150, 200)))).toBeNull();
  });

  it('tells program-wide detractors from repeat-store ones', () => {
    const spread: SurveyRecord[] = [];
    for (let fw = 1; fw <= 20; fw++) for (let st = 0; st < 30; st++) spread.push(sv(fw, (fw * 7 + st) % 13 === 0 ? 5 : 10, '', { storeNo: String(st).padStart(4, '0') }));
    expect(concentration(spread, 20)!.systemic).toBe(true);
    const repeat: SurveyRecord[] = [];
    for (let fw = 1; fw <= 20; fw++) for (let st = 0; st < 30; st++) repeat.push(sv(fw, st < 8 && fw % 2 === 0 ? 4 : 10, '', { storeNo: String(st).padStart(4, '0') }));
    const c = concentration(repeat, 20)!;
    expect(c.systemic).toBe(false);
    expect(c.lift).toBeGreaterThan(1.5);
  });

  it('forecasts the finish: sure things are sure, impossible is impossible, swing widens the range', () => {
    expect(finishOdds({ n: 100, promoters: 100 }, 110, 0.95, 93)!.chance).toBeGreaterThan(0.99);
    const no = finishOdds({ n: 100, promoters: 80 }, 110, 0.95, 93)!;
    expect(no.needed).toBeGreaterThan(no.remaining);
    expect(no.chance).toBe(0);
    const steady = finishOdds({ n: 40, promoters: 37 }, 180, 0.93, 93, 2000)!;
    const swingy = finishOdds({ n: 40, promoters: 37 }, 180, 0.93, 93, 40)!;
    expect(swingy.likely[1] - swingy.likely[0]).toBeGreaterThan(steady.likely[1] - steady.likely[0]);
    expect(weeklySteadiness([{ n: 100, promoters: 93 }, { n: 100, promoters: 93 }, { n: 100, promoters: 93 }, { n: 100, promoters: 93 }])!.m).toBe(2000);
  });

  it('week outlook projects the survey count from the arrival pace', () => {
    const s: SurveyRecord[] = [];
    for (let fw = 30; fw <= 38; fw++) for (let d = 0; d < 7; d++) for (let i = 0; i < 20; i++) s.push(sv(fw, i < 19 ? 10 : 6, '', { date: addDays(weekStart(fw), d) }));
    // FW39: 3 days in, same pace
    for (let d = 0; d < 3; d++) for (let i = 0; i < 20; i++) s.push(sv(39, 10, '', { date: addDays(weekStart(39), d) }));
    const o = weekOutlook(s, 39, addDays(weekStart(39), 2), 93)!;
    expect(o.soFar.n).toBe(60);
    expect(o.projectedN).toBe(140);
    expect(o.chance).toBeGreaterThan(0.9);
    expect(weekOutlook(s, 38, addDays(weekStart(38), 6), 93)).toBeNull(); // complete week
  });

  it('lukewarm 7–8s: count, points, silent or praising, and two-a-week', () => {
    const s: SurveyRecord[] = [];
    const tags = new Map();
    for (let fw = 1; fw <= 10; fw++) for (let i = 0; i < 50; i++) {
      const x = sv(fw, i < 2 ? 8 : i < 3 ? 7 : i < 4 ? 3 : 10, i === 0 ? 'Nice visit' : i === 1 ? 'Took two tries to book' : '');
      s.push(x);
      if (i === 0) tags.set(x.id, { recordId: x.id, primary: 'associate', secondary: [], sentiment: 'Positive' });
      if (i === 1) tags.set(x.id, { recordId: x.id, primary: 'appointment', secondary: [], sentiment: 'Negative' });
    }
    const l = buildInsights(s, 10, () => 'NORTH', tags).lukewarm!;
    expect(l).toMatchObject({ n: 30, noComment: 10, praise: 10, perWeek: 3, weeklyN: 50 });
    expect(l.shareOfDetractors).toBeCloseTo(75);
    expect(l.points).toBeCloseTo(6);
    expect(l.twoAWeek).toBeCloseTo(4);
    expect(l.reasons).toEqual([{ theme: 'appointment', count: 10 }]);
  });

  it('week outlook budget: what the projected week can hold at 93 vs a normal finish', () => {
    const s: SurveyRecord[] = [];
    for (let fw = 30; fw <= 38; fw++) for (let d = 0; d < 7; d++) for (let i = 0; i < 20; i++) s.push(sv(fw, i < 19 ? 10 : 6, '', { date: addDays(weekStart(fw), d) }));
    for (let d = 0; d < 3; d++) for (let i = 0; i < 20; i++) s.push(sv(39, i < 18 ? 10 : 6, '', { date: addDays(weekStart(39), d) }));
    const o = weekOutlook(s, 39, addDays(weekStart(39), 2), 93)!;
    expect(o.budget).toEqual({ allowed: 9, left: 3, expected: 4 }); // 140 × 7% = 9; 6 so far; 80 left × 5%
  });

  it('reason breakdowns, weekly trend and the WBR lines', () => {
    const s: SurveyRecord[] = [];
    for (let fw = 1; fw <= 12; fw++) for (let i = 0; i < 20; i++) s.push(sv(fw, 10));
    for (let i = 0; i < 4; i++) s.push(sv(11, 4, 'My dryer vent goes through the roof so it was not covered'));
    for (let i = 0; i < 3; i++) s.push(sv(12, 10, 'Great tech; the tankless water heater is not covered though'));
    for (let i = 0; i < 2; i++) s.push(sv(12, 6, 'Gas water heater is excluded, not worth it, cancelling my membership'));
    const ins = buildInsights(s, 12, () => 'WEST');
    expect(ins.scopeReasons.map((r) => [r.id, r.detractors, r.promoters])).toEqual([['roof', 4, 0], ['tankless', 0, 3], ['gas', 2, 0]]);
    expect(SCOPE_REASONS.map((r) => r.id)).toContain('few');
    const scope = ins.owners.find((o) => o.def.id === 'scope')!;
    expect(scope.def.wbr).toBe('Pilots & Contact Center (exclusions)');
    expect(scope.trend).toHaveLength(12);
    expect(scope.trend[10].rate).toBeGreaterThan(0);
    const lines = wbrLines(ins, null, 93);
    expect(lines[0].section).toBe('LTR');
    const sc = lines.find((l) => l.section === 'Pilots & Contact Center (exclusions)')!;
    expect(sc.line).toMatch(/^Services members expected but the plan doesn’t cover \(9 members\): their LTR 33% \(\+\d\.\d pts at stake\)\. New: .*none in the 8 before\. Top reasons: roof-routed dryer vent \(4, 4 scored 0–8\), tankless water heater \(3, 0 scored 0–8\), gas or propane appliance \(2, 2 scored 0–8\)\./);
    const text = wbrText(lines, ins.window);
    expect(text.startsWith('HomeCare+ LTR evidence for the WBR (FW1–FW12)')).toBe(true);
    expect(text).toMatch(/\nPilots & Contact Center \(exclusions\)\n• Services members expected/);
  });
});

describe('appointment signals', () => {
  it('follow-up-needed and few-services gaps, auto-cancels and the call-first list', async () => {
    const { appointmentSignals, apptWbrLines } = await import('./insights');
    const surveys: SurveyRecord[] = [];
    const appts: import('@/domain/types').AppointmentRecord[] = [];
    for (let i = 0; i < 200; i++) {
      const fu = i < 40, few = i % 4 === 0;
      const ltr = fu ? (i % 3 === 0 ? 5 : 10) : few ? (i % 5 === 0 ? 7 : 10) : (i % 25 === 0 ? 8 : 10);
      surveys.push(sv(42, ltr, '', { appointmentId: `A${i}` }));
      appts.push({ id: `A${i}`, associate: 'X', storeNo: '0101', date: '2026-11-20', status: 'COMPLETE', fieldStatus: fu ? 'COMPLETED_WITH_FOLLOW_UP_NEEDED' : 'CLOSED', services: few ? ['Air Filter'] : ['Air Filter', 'Dryer Vent', 'Light Bulb', 'Water Heater'], sourceFile: 'x' });
    }
    appts.push({ id: 'N1', associate: 'Y', storeNo: '0101', date: '2026-11-26', status: 'COMPLETE', fieldStatus: 'COMPLETED_WITH_FOLLOW_UP_NEEDED', sourceFile: 'x' });
    for (let i = 0; i < 12; i++) appts.push({ id: `C${i}`, associate: '', status: 'CANCELED', reason: 'AUTO_CANCELED_BY_SYSTEM', confirmed: false, sourceFile: 'x' });
    const sig = appointmentSignals(surveys, appts)!;
    expect(sig.linked).toBe(200);
    expect(sig.followUp!.a.label).toBe('Follow-up needed');
    expect(sig.followUp!.a.ltr).toBeLessThan(sig.followUp!.b.ltr);
    expect(sig.services!.a.ltr).toBeLessThan(sig.services!.b.ltr);
    expect(sig.autoCancel).toEqual({ cancelled: 12, auto: 12, autoUnconfirmed: 12 });
    expect(sig.callFirst.map((a) => a.id)).toEqual(['N1']); // the only follow-up-needed visit with no survey, in the last 7 days
    const lines = apptWbrLines(sig);
    expect(lines.map((l) => l.section)).toEqual(['Field Support', 'Pilots & Contact Center (exclusions)', 'Technology & Contact Center']);
    expect(lines[0].line).toMatch(/1 such visits in the last 7 days have no survey yet: call them first/);
  });
});
