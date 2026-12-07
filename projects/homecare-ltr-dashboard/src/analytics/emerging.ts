/**
 * Emerging topics: things members talked about this week that nobody mentioned in the weeks before.
 * Topics come from four places: two-word phrases in the (redacted) comments, the member-request list, theme
 * sub-tags and Medallia's topic tags. A topic is new when no survey mentioned it in the previous `lookback` weeks
 * (which must hold some comments) and, this week, 1+ survey names it (a listed request, theme detail or Medallia topic)
 * or 2+ surveys use the same phrase (a phrase once is too noisy). Pure functions; tested in emerging.test.ts.
 */
import type { SurveyRecord, ThemeTag } from '@/domain/types';
import { requestsIn } from './memberRequests';

export type TopicSource = 'Comment phrase' | 'Member request' | 'Theme detail' | 'Medallia topic';
export interface EmergingTopic {
  key: string;
  label: string;
  source: TopicSource;
  /** surveys mentioning it this week */
  surveys: number;
  /** average LTR of those surveys */
  avgLtr: number | null;
  examples: SurveyRecord[];
}

const STOP = new Set((
  'a about above after again all also am an and any are as at be been before being below both but by can could did do does doing done down during each ' +
  'even ever every few for from further get got had has have having he her here hers him his how i if in into is it its itself just let like made make me ' +
  'more most much my no nor not now of off on once only or other our out over own really same she should so some such than that the their them then there ' +
  'these they this those through to too under until up us very was we were what when where which while who whom why will with would you your yours ' +
  'im ive dont didnt wasnt couldnt wouldnt isnt cant wont thats theyre youre hes shes well still back one two first next last time times day days ' +
  'great good very excellent amazing awesome nice best thank thanks happy pleased service services job work came come home house lowes lowe homecare ' +
  'tech technician associate guy gentleman man person team visit appointment program subscription customer everything thing things always will ' +
  // praise and filler that repeat every week in different pairs
  'outstanding extremely experience qualified professional professionally friendly knowledgeable helpful courteous polite wonderful fantastic super ' +
  'highly recommend recommended definitely quick quickly timely thorough efficient explained kind respectful pleasant fast prompt overall ' +
  'absolutely truly totally completely satisfied satisfaction impressed exceptional superb terrific fabulous incredible perfect quality'
).split(/\s+/));

/** Two-word phrases (both words meaningful) in a comment, deduplicated. */
export function phrases(comment: string): string[] {
  const words = comment.toLowerCase().replace(/\[[^\]]*\]/g, ' ').replace(/[’']/g, '').replace(/[^a-z\s-]/g, ' ').split(/\s+/).filter(Boolean);
  const out = new Set<string>();
  for (let i = 0; i + 1 < words.length; i++) {
    const a = words[i], b = words[i + 1];
    if (a.length < 3 || b.length < 3 || STOP.has(a) || STOP.has(b)) continue;
    out.add(`${a} ${b}`);
  }
  return [...out];
}

function topicsOf(s: SurveyRecord, tag: ThemeTag | undefined): { key: string; label: string; source: TopicSource }[] {
  const out: { key: string; label: string; source: TopicSource }[] = [];
  for (const p of phrases(s.comment)) out.push({ key: `p:${p}`, label: p, source: 'Comment phrase' });
  for (const r of requestsIn(s.comment, tag)) out.push({ key: `r:${r.id}`, label: r.label, source: 'Member request' });
  if (tag?.subTag) out.push({ key: `t:${tag.subTag}`, label: tag.subTag, source: 'Theme detail' });
  for (const t of s.topics ?? []) out.push({ key: `m:${t.toLowerCase()}`, label: t, source: 'Medallia topic' });
  return out;
}

/** Topics new in week `fw` (none in the `lookback` weeks before). Most-mentioned first. */
export function emergingTopics(surveys: SurveyRecord[], tags: Map<string, ThemeTag>, fw: number, lookback = 4, k = 12): EmergingTopic[] {
  const withText = surveys.filter((s) => s.comment.trim() || s.topics?.length);
  const prior = withText.filter((s) => s.fw >= fw - lookback && s.fw < fw);
  if (prior.length === 0) return [];
  const seen = new Set<string>();
  for (const s of prior) for (const t of topicsOf(s, tags.get(s.id))) seen.add(t.key);
  const cur = new Map<string, { label: string; source: TopicSource; xs: SurveyRecord[] }>();
  for (const s of withText.filter((x) => x.fw === fw)) {
    for (const t of topicsOf(s, tags.get(s.id))) {
      if (seen.has(t.key)) continue;
      const e = cur.get(t.key) ?? { label: t.label, source: t.source, xs: [] };
      if (!e.xs.includes(s)) e.xs.push(s);
      cur.set(t.key, e);
    }
  }
  const rank: Record<TopicSource, number> = { 'Member request': 0, 'Theme detail': 1, 'Medallia topic': 2, 'Comment phrase': 3 };
  const list = [...cur].filter(([, e]) => e.xs.length >= (e.source === 'Comment phrase' ? 2 : 1)).map(([key, e]) => {
    const scored = e.xs.filter((s) => s.ltr !== null);
    return { key, label: e.label, source: e.source, surveys: e.xs.length, avgLtr: scored.length ? scored.reduce((a, s) => a + s.ltr!, 0) / scored.length : null, examples: e.xs.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 3) };
  });
  // A phrase that only repeats a listed topic's surveys adds nothing: keep phrases with a survey set not already shown.
  list.sort((a, b) => b.surveys - a.surveys || rank[a.source] - rank[b.source] || a.label.localeCompare(b.label));
  const out: EmergingTopic[] = [];
  const shownSets: string[] = [];
  for (const t of list) {
    const set = t.examples.map((s) => s.id).sort().join('|') + `#${t.surveys}`;
    if (t.source === 'Comment phrase' && shownSets.includes(set)) continue;
    shownSets.push(set);
    out.push(t);
    if (out.length >= k) break;
  }
  return out;
}
