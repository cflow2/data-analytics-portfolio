/**
 * InVested recognition: find the promoter surveys that most deserve a "Crushed It!" for the RedVest Associate, and
 * write the recognition so it can be pasted into InVested. Everything is keyword rules on the redacted comment and
 * templates; no AI, nothing leaves the device. Customer names never appear. Pure functions; tested in recognition.test.ts.
 */
import type { SurveyRecord, ThemeTag } from '@/domain/types';
import { hashString } from '@/ingest/normalize';

/** Specific things the associate did, as the recognition says them (third person, past tense). */
export const KEY_POINTS: { id: string; re: RegExp; text: string; chip: string }[] = [
  { id: 'called', re: /\bcall(ed)? (ahead|before|in advance|to let)|\b(text|call)(ed)? (me|us) (before|ahead|when)|\bheads[- ]up\b/i, text: 'called ahead', chip: 'Called ahead' },
  { id: 'ontime', re: /\b(on time|punctual|right on schedule|arrived early|showed up early|early arrival|prompt(ly)?)\b/i, text: 'arrived on time', chip: 'On time' },
  { id: 'explained', re: /\b(explain\w*|walked (me|us) through|showed (me|us)|went over|took the time to (show|explain))\b/i, text: 'explained each step of the visit', chip: 'Explained the work' },
  { id: 'questions', re: /\banswer\w* (all |every |any )?(of )?(my|our) questions\b|\bquestions\b[^.!?]{0,20}\banswer/i, text: 'took time to answer every question', chip: 'Answered questions' },
  { id: 'thorough', re: /\b(thorough(ly)?|meticulous|detail[- ]oriented|attention to detail|careful(ly)?|didn'?t (miss|rush)|did not rush)\b/i, text: 'completed the work thoroughly and carefully', chip: 'Thorough' },
  { id: 'efficient', re: /\b(efficient(ly)?|quick(ly)?|fast|in no time|timely)\b/i, text: 'worked efficiently', chip: 'Efficient' },
  { id: 'knowledge', re: /\b(knowledgeable|expert(ise)?|knew (what|exactly)|skilled|competent|very knowledgable)\b/i, text: 'brought real expertise to the visit', chip: 'Knowledgeable' },
  { id: 'professional', re: /\b(professional(ism|ly)?|courteous|polite|respectful|well[- ]mannered)\b/i, text: 'was professional and courteous', chip: 'Professional' },
  { id: 'friendly', re: /\b(friendly|personable|pleasant|kind|nice to talk|great attitude|positive attitude|smile)\b/i, text: 'made the customer feel at ease with a friendly, personable approach', chip: 'Friendly' },
  { id: 'clean', re: /\b(clean(ed)? up|left (everything|the (area|house|home|place)) (clean|spotless|neat)|shoe covers|booties|took (his|her) shoes off|respect(ed)? (our|my) home)\b/i, text: 'treated the home with care and left it clean', chip: 'Respected the home' },
  { id: 'tips', re: /\b(tips?|advice|recommendations? (on|for|about)|suggest(ed|ions?)|taught (me|us)|educat\w*)\b/i, text: 'shared practical tips for caring for the home', chip: 'Shared tips' },
  { id: 'found', re: /\b(found|noticed|spotted|caught|identified|discovered)\b[^.!?]{0,40}\b(leak|issue|problem|damage|clog|lint|hazard|wrong|broken|corrosion)\b/i, text: 'spotted an issue before it became a bigger problem', chip: 'Found an issue' },
  { id: 'beyond', re: /\b(above and beyond|extra mile|went beyond|more than (expected|required)|exceeded (my|our) expectations)\b/i, text: 'went above and beyond what was expected', chip: 'Above and beyond' },
  { id: 'patient', re: /\bpatien(t|ce)\b/i, text: 'was patient and never rushed the customer', chip: 'Patient' },
];

/** What the visit did for HomeCare+ and Lowe's, strongest first. */
export const IMPACTS: { id: string; re: RegExp; chip: string }[] = [
  { id: 'recommend', re: /\b(recommend\w*|tell(ing)? (my |our )?(friends|family|neighbors|everyone)|spread the word|share with)\b/i, chip: 'Will recommend' },
  { id: 'renew', re: /\b(renew\w*|keep (my|our|the) (subscription|membership|plan)|continue (the|my|our|with|using)|sign(ed)? up again|loyal|lifelong|customer for life|look(ing)? forward to (the )?next)\b/i, chip: 'Will stay / renew' },
  { id: 'value', re: /\b(worth (it|every)|great value|good value|money well spent|best (decision|investment|purchase)|glad (i|we) (signed|subscribed|bought|joined))\b/i, chip: 'Sees the value' },
  { id: 'peace', re: /\b(peace of mind|stress[- ]free|relief|relieved|worry[- ]free|safe(r|ty)?)\b/i, chip: 'Peace of mind' },
  { id: 'trust', re: /\b(trust\w*|confiden(t|ce)|reliable|depend(able|ed))\b/i, chip: 'Trusts Lowe’s' },
];

const STRONG = /\b(above and beyond|exceptional|outstanding|amazing|incredible|best|excellent|fantastic|phenomenal|superb|wonderful|awesome|exceeded)\b/gi;
/** A promoter comment that also carries a complaint is a friction signal, not a recognition. */
const BUT = /\b(but|however|although|only (complaint|issue|problem|downside)|disappoint\w*|wish (they|he|she|it|the)|unfortunately|except)\b/i;

export interface Candidate {
  s: SurveyRecord;
  /** "First Last" from the appointment file, else null */
  associate: string | null;
  points: typeof KEY_POINTS;
  impacts: typeof IMPACTS;
  /** comment names the associate (a redacted [name], or their first name) */
  namesAssociate: boolean;
  score: number;
  /** why it was picked, for the screen */
  why: string[];
}

/** "Barnes, Miracle" / "MIRACLE BARNES" / "Miracle Barnes" → "Miracle Barnes". */
export function displayName(raw: string): string {
  let n = raw.trim().replace(/\s+/g, ' ');
  const comma = /^([^,]+),\s*(.+)$/.exec(n);
  if (comma) n = `${comma[2]} ${comma[1]}`;
  if (n === n.toUpperCase() || n === n.toLowerCase()) n = n.toLowerCase().replace(/(^|[\s'-])([a-z])/g, (_, a, b) => a + b.toUpperCase());
  return n;
}
export const firstName = (full: string) => full.split(' ')[0];

/** How strongly a 9–10 survey deserves recognition. Null when it isn't a candidate (not 9–10, no comment, or a complaint). */
export function candidateOf(s: SurveyRecord, tag?: ThemeTag): Candidate | null {
  if (s.ltr === null || s.ltr < 9) return null;
  const text = s.comment.trim();
  const words = text ? text.split(/\s+/).length : 0;
  if (words < 6 || BUT.test(text) || (tag && tag.sentiment === 'Negative')) return null;
  const associate = s.associate ? displayName(s.associate) : null;
  const points = KEY_POINTS.filter((k) => k.re.test(text));
  const impacts = IMPACTS.filter((k) => k.re.test(text));
  const namesAssociate = /\[name\]/i.test(text) || (!!associate && new RegExp(`\\b${firstName(associate).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text));
  const strong = Math.min(2, (text.match(STRONG) ?? []).length);
  const why: string[] = [];
  let score = 0;
  if (s.ltr === 10) { score += 3; why.push('Scored 10'); } else { score += 1; why.push('Scored 9'); }
  score += Math.min(3, words / 15);
  if (namesAssociate) { score += 2; why.push('Names the associate'); }
  if (associate) score += 2; else why.push('Associate not in the appointment file');
  score += Math.min(4, points.length) * 1.5;
  score += Math.min(2, impacts.length) * 2;
  score += strong;
  if (tag?.primary === 'associate') score += 1;
  for (const p of points.slice(0, 4)) why.push(p.chip);
  for (const i of impacts.slice(0, 2)) why.push(i.chip);
  return { s, associate, points, impacts, namesAssociate, score: Math.round(score * 10) / 10, why };
}

/** The strongest candidates, best first: one per associate (their best survey), surveys without an associate after. */
export function pickRecognitions(surveys: SurveyRecord[], tags: Map<string, ThemeTag>, k = 5, exclude: Set<string> = new Set()): Candidate[] {
  const all = surveys.map((s) => candidateOf(s, tags.get(s.id))).filter((c): c is Candidate => !!c && !exclude.has(c.s.id));
  all.sort((a, b) => Number(!!b.associate) - Number(!!a.associate) || b.score - a.score || b.s.date.localeCompare(a.s.date) || a.s.id.localeCompare(b.s.id));
  const seen = new Set<string>();
  const out: Candidate[] = [];
  for (const c of all) {
    if (c.associate) { if (seen.has(c.associate)) continue; seen.add(c.associate); }
    out.push(c);
    if (out.length >= k) break;
  }
  return out;
}

const list = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')}, and ${xs[xs.length - 1]}`);

/** A short, clean quote from the redacted comment (no redaction tokens), or null. */
export function quoteFor(comment: string, maxWords = 30): string | null {
  const t = comment.replace(/\s+/g, ' ').trim();
  if (!t || /\[[a-z#]+\]/i.test(t)) return null;
  const sentences = t.match(/[^.!?]+[.!?]*/g) ?? [t];
  let out = '';
  for (const s of sentences) { const next = `${out} ${s.trim()}`.trim(); if (next.split(' ').length > maxWords) break; out = next; }
  return out || null;
}

export interface WriteOptions { includeQuote?: boolean; storeCity?: string }

/** The InVested comment (≤ 2,000 characters): what the associate did, what it meant to the member, and why it matters for HomeCare+. */
export function writeRecognition(c: Candidate, opts: WriteOptions = {}): string {
  const full = c.associate ?? '[Associate name]';
  const first = c.associate ? firstName(c.associate) : '[Associate]';
  const v = (parseInt(hashString(c.s.id).slice(-5), 36) || 0) % 3;
  const where = opts.storeCity ? ` for a member in ${opts.storeCity}` : '';
  const opener = [
    `During a recent HomeCare+ appointment${where}, ${first} delivered an exceptional customer experience${c.s.ltr === 10 ? ' and earned a perfect 10' : ''}.`,
    `${first} recently turned a routine HomeCare+ visit${where} into an outstanding customer experience${c.s.ltr === 10 ? ', earning a perfect 10 on the survey' : ''}.`,
    `On a recent HomeCare+ appointment${where}, ${first} showed exactly what great service looks like${c.s.ltr === 10 ? ', and the member rated the visit a perfect 10' : ''}.`,
  ][v];
  const pts = c.points.slice(0, 4).map((p) => p.text);
  const did = pts.length
    ? `${first} ${list(pts)}, giving the customer confidence in both the associate and the subscription.`
    : `${first} took care of every task with skill and care, giving the customer confidence in both the associate and the subscription.`;
  const ids = new Set(c.impacts.map((i) => i.id));
  const impact: string[] = [];
  if (ids.has('recommend')) impact.push(`The experience was strong enough that the customer plans to recommend HomeCare+${c.namesAssociate ? ` and ${first}` : ''} to friends, family, or neighbors.`);
  if (ids.has('renew')) impact.push('The customer is looking forward to staying with HomeCare+, the kind of loyalty that keeps members subscribed.');
  if (ids.has('value')) impact.push('The visit showed the customer the real value of the subscription.');
  if (ids.has('peace')) impact.push('Most of all, the visit gave the customer peace of mind about their home.');
  if (ids.has('trust') && !ids.has('recommend')) impact.push('Visits like this build the trust that brings members back to Lowe’s.');
  if (!impact.length) impact.push('Visits like this are what members remember, and they are how HomeCare+ earns its reputation one home at a time.');
  const q = opts.includeQuote === false ? null : quoteFor(c.s.comment);
  const quote = q ? `In the customer’s own words: “${q.replace(/[“”"]/g, '')}”` : '';
  const brand = [
    `Through this personalized care, ${first} turned a successful appointment into customer advocacy for HomeCare+.`,
    `Moments like this strengthen the HomeCare+ brand and show members why they can count on Lowe’s.`,
    `This is the standard that sets HomeCare+ apart and builds lasting relationships with our members.`,
  ][v];
  const close = `Thank you, ${full}, for representing HomeCare+ with excellence and for making a meaningful difference for our customers.`;
  let text = [opener, did, ...impact, quote, brand, close].filter(Boolean).join(' ');
  if (text.length > 2000) text = [opener, did, impact[0], brand, close].join(' ');
  return text.slice(0, 2000);
}
