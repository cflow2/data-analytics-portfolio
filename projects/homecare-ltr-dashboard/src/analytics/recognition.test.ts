import { describe, expect, it } from 'vitest';
import type { SurveyRecord } from '@/domain/types';
import { candidateOf, displayName, pickRecognitions, quoteFor, writeRecognition } from './recognition';

const sv = (id: string, ltr: number, comment: string, associate?: string): SurveyRecord => ({ id, fw: 41, date: '2026-11-03', storeNo: '1', region: 'R1', ltr, comment, sourceFile: 'f', associate });

describe('InVested recognition', () => {
  const rave = sv('a', 10, 'Jordan called ahead, arrived on time and explained everything. Very thorough and professional. I will recommend HomeCare+ to my neighbors.', 'Rivera, Jordan');
  it('formats associate names from the appointment file', () => {
    expect(displayName('Rivera, Jordan')).toBe('Jordan Rivera');
    expect(displayName('JORDAN RIVERA')).toBe('Jordan Rivera');
    expect(displayName('Sam Lee')).toBe('Sam Lee');
  });
  it('only specific 9-10 comments without a complaint are candidates', () => {
    expect(candidateOf(sv('b', 8, 'Great visit, very thorough and professional work today.'))).toBeNull();
    expect(candidateOf(sv('c', 10, 'Great job.'))).toBeNull();
    expect(candidateOf(sv('d', 10, 'He was thorough and kind, but he arrived two hours late.'))).toBeNull();
    const c = candidateOf(rave)!;
    expect(c.associate).toBe('Jordan Rivera');
    expect(c.namesAssociate).toBe(true);
    expect(c.points.map((p) => p.id)).toEqual(expect.arrayContaining(['called', 'ontime', 'explained', 'thorough', 'professional']));
    expect(c.impacts.map((i) => i.id)).toContain('recommend');
    expect(c.why).toContain('Scored 10');
  });
  it('picks the strongest survey per associate, named associates first', () => {
    const weaker = sv('e', 9, 'Jordan was friendly and did a nice job on the visit.', 'Rivera, Jordan');
    const other = sv('f', 10, 'Sam was knowledgeable and patient, explained the filter change, peace of mind.', 'Lee, Sam');
    const noName = sv('g', 10, 'Above and beyond, thorough, explained everything, will recommend to everyone I know.');
    const picks = pickRecognitions([weaker, noName, other, rave], new Map(), 5);
    expect(picks.map((p) => p.s.id)).toEqual(['a', 'f', 'g']);
    expect(pickRecognitions([rave, other], new Map(), 5, new Set(['a'])).map((p) => p.s.id)).toEqual(['f']);
  });
  it('writes a paste-ready recognition: key points, brand impact, no customer names, under 2,000 characters', () => {
    const text = writeRecognition(candidateOf(rave)!, { storeCity: 'Springfield' });
    expect(text).toMatch(/Jordan/);
    expect(text).toMatch(/called ahead/);
    expect(text).toMatch(/recommend HomeCare\+/);
    expect(text).toMatch(/Thank you, Jordan Rivera, for representing HomeCare\+/);
    expect(text).toMatch(/Springfield/);
    expect(text.length).toBeLessThanOrEqual(2000);
    expect(writeRecognition(candidateOf(rave)!, { includeQuote: false })).not.toMatch(/own words/);
  });
  it('every template variant opens on the visit and ends on the brand and a thank-you', () => {
    for (let i = 0; i < 30; i++) {
      const text = writeRecognition(candidateOf({ ...rave, id: `id-${i}` })!);
      expect(text).toMatch(/^(During|Jordan recently|On a recent)/);
      expect(text).toMatch(/(advocacy for HomeCare\+|strengthen the HomeCare\+ brand|sets HomeCare\+ apart)/);
      expect(text).not.toMatch(/undefined/);
    }
  });
  it('quotes only comments with no redaction tokens', () => {
    expect(quoteFor('[name] was great and very thorough.')).toBeNull();
    expect(quoteFor('Very thorough. Explained everything.')).toBe('Very thorough. Explained everything.');
  });
  it('uses a placeholder when the associate is unknown', () => {
    expect(writeRecognition(candidateOf(sv('h', 10, 'Thorough, professional and explained everything to us today.'))!)).toMatch(/\[Associate name\]/);
  });
});
