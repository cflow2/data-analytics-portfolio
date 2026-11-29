import { describe, expect, it } from 'vitest';
import type { SurveyRecord } from '@/domain/types';
import { buildInsights, concentration, finishOdds, ownerBrief, ownerMatches, weekdayEffect, weeklySteadiness, weekOutlook } from './insights';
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
});
