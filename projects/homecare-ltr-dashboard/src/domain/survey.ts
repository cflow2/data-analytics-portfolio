import type { SurveyRecord } from './types';

/**
 * Medallia is the source of truth for LTR; the LTR Tracker is a copy of the same surveys. Both count, and the
 * importer folds the two copies of one survey into a single record (matched by survey ID, appointment, or
 * date + store + score), so nothing is counted twice. Commentary-export rows carry no survey ID, so they add
 * comments only.
 */
export function countsForLtr(s: Pick<SurveyRecord, 'source'>): boolean {
  return s.source === undefined || s.source === 'tracker' || s.source === 'demo' || s.source === 'medallia';
}

/** A record that came from the Tracker (or demo): the copy other sources merge into. Import logic only. */
export function isTrackerRecord(s: Pick<SurveyRecord, 'source'>): boolean {
  return s.source === undefined || s.source === 'tracker' || s.source === 'demo';
}
