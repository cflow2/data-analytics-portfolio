/**
 * What members ask for: services HomeCare+ doesn't do today, and program changes (the same associate every visit,
 * narrower arrival windows, reminders…). Found in survey comments by keyword rules; nothing is sent anywhere.
 * A service counts only when the comment asks for it or says it wasn't covered; a program item is a request by
 * its wording. Pure functions; tested in memberRequests.test.ts.
 */
import type { SurveyRecord, ThemeTag } from '@/domain/types';
import { ASK, NOT_COVERED, SERVICES } from './serviceRequests';

export type RequestKind = 'Service' | 'Program';
export interface RequestDef { id: string; label: string; kind: RequestKind; re: RegExp; needsAsk: boolean }

/** Services beyond the ones on the VOC Themes list. Edit here to add more. */
const MORE_SERVICES: RequestDef[] = [
  { id: 'handyman', label: 'Handyman / small home repairs', re: /\b(handy ?man|small (home )?repairs?|minor repairs?|odd jobs|random repairs|wall holes?|drywall)\b/i },
  { id: 'hvac-maint', label: 'HVAC maintenance / tune-up', re: /\b(hvac (maintenance|service|tune[- ]?up|check)|furnace|tune[- ]?ups?|a\/?c (service|maintenance))\b/i },
  { id: 'appliance-repair', label: 'Appliance repair', re: /\bappliance (repair|service|program)s?\b/i },
  { id: 'gas-appliances', label: 'Gas appliances (any)', re: /\bgas (appliances?|boilers?|heaters?|hooked|powered|lines?)\b/i },
  { id: 'exhaust-fans', label: 'Bathroom exhaust fans', re: /\bexhaust fans?\b/i },
  { id: 'keypad-batteries', label: 'Batteries in keypads, locks and cameras', re: /\b(key ?pads?|door locks?|smart locks?|security cameras?|camera batter\w*|doorbells?)\b/i },
  { id: 'vent-covers', label: 'Switch plates / floor vent covers', re: /\b(switch plates?|vent covers?|floor vents?|vents on the floor)\b/i },
  { id: 'drains', label: 'Drain cleaning', re: /\b(clean(ing)? (the )?drains|drain cleaning|clogged drains?)\b/i },
  { id: 'roof', label: 'Roof cleaning / flat roof', re: /\b(flat roof|roof clean\w*|clean\w* (the )?roof)\b/i },
  { id: 'tap-washers', label: 'Faucet washers / leaks', re: /\b(tap washers?|leaky faucets?|dripping)\b/i },
].map((d) => ({ ...d, kind: 'Service' as const, needsAsk: true }));

/** Changes to the program members ask for. */
const PROGRAM: RequestDef[] = [
  { id: 'more-options', label: 'More services to choose from', re: /\b(more|additional|other|extra|broader|varied|different)\s+(services?|options?|tasks?|items?|choices|things)\b|\b(add|expand)\w*\b[^.!?]{0,30}\b(services|options|tasks|items|list)\b/i, needsAsk: true },
  { id: 'same-associate', label: 'The same associate every visit', re: /\b(same (person|tech\w*|associate|guy|gentleman)|assigned (tech\w*|associate)|request(ing)? (him|her|them)\b|(have|want|get) (him|her) (back|again|every|for)|(him|her|them) (to )?(come|return)\b[^.!?]{0,25}\b(next|again|every)|(him|her) (back )?every time|(him|her) back for)/i, needsAsk: false },
  { id: 'choose-services', label: 'Pick the services I need', re: /\b(choose|select|pick)\b[^.!?]{0,30}\b(services?|tasks?|which)\b|\btiers?\b/i, needsAsk: true },
  { id: 'bring-supplies', label: 'Bring filters, bulbs and parts to the visit', re: /\b(bring|brought|provide|purchase\w*|pick (anything|up))\b[^.!?]{0,40}\b(filters?|batteries|bulbs|parts|supplies|items)\b/i, needsAsk: true },
  { id: 'arrival-window', label: 'Narrower arrival window / morning call', re: /\b(narrow\w*|smaller|shorter|tighter)\s+(time\s+)?(windows?|increments?)\b|\b(am|morning) call\b/i, needsAsk: false },
  { id: 'reminders', label: 'Reminders to book the next visit', re: /\breminders?\b/i, needsAsk: false },
  { id: 'frequency', label: 'More frequent visits', re: /\bevery (2|3|4|two|three|four) months\b|\bmore (frequent|often)\b|\bquarterly\b/i, needsAsk: false },
  { id: 'notes', label: 'Leave notes for the associate when booking', re: /\b(write|leave|add)\b[^.!?]{0,15}\bnotes?\b/i, needsAsk: false },
  { id: 'reschedule-choice', label: 'Choose the rescheduled date and time', re: /\bchoose\b[^.!?]{0,30}\b(resched\w*|date and time)\b/i, needsAsk: false },
  { id: 'list-upfront', label: 'A list of what’s covered before booking', re: /\blist of (the )?(items|services|things)\b/i, needsAsk: true },
  { id: 'haul-away', label: 'Take old parts away', re: /\b(take|taken|haul\w*|dispose\w*)\b[^.!?]{0,30}\b(old|away)\b/i, needsAsk: true },
  { id: 'tipping', label: 'Tip the associate in the app', re: /\b(tip|tipping)\b/i, needsAsk: false },
  { id: 'referral', label: 'Referral incentive', re: /\b(incentive|credit|discount|reward)\b[^.!?]{0,30}\brefer\w*|\brefer\w*\b[^.!?]{0,30}\b(incentive|credit|discount|reward)\b/i, needsAsk: false },
  { id: 'phone-booking', label: 'Easier booking by phone / app', re: /\b(phone trees?|couldn'?t (get it )?schedul\w*|schedule from my phone)\b/i, needsAsk: false },
].map((d) => ({ ...d, kind: 'Program' as const }));

export const REQUESTS: RequestDef[] = [
  ...SERVICES.map((s) => ({ id: s.id, label: s.label, kind: 'Service' as const, re: s.re, needsAsk: true })),
  ...MORE_SERVICES,
  ...PROGRAM,
];

/** Wording that asks for something, or says something wasn't covered. */
export const ASKS = /\b(wish|would (love|like)|would be (nice|great|helpful)|it would be (nice|great|helpful)|hope (you|they|it|lowe)|please (add|include|consider)|should (include|cover|add|offer|have)|consider (adding|including|offering)|maybe add|could add|suggest\w*|need(ed)? (more|someone|help)|(could|can) you (add|include|offer)|offer (more|other)|add(ing)? (more|some|a|the|on)|expand|not covered|isn'?t covered|wasn'?t covered|not included|isn'?t included|excluded|couldn'?t (do|service|clean)|can'?t (do|service|clean)|won'?t (do|service|clean)|wouldn'?t (do|service|clean)|not (able|allowed) to)\b/i;

export interface RequestRow {
  id: string;
  label: string;
  kind: RequestKind;
  surveys: number;
  /** surveys in the latest week of the range */
  thisWeek: number;
  /** surveys in the last 4 weeks of the range */
  last4: number;
  /** share of these surveys that scored 9–10 (asks come from happy members too) */
  promoterPct: number | null;
  /** newest first */
  examples: SurveyRecord[];
}

/** Every request item a comment asks for (each counts once per survey). A comment tagged Service-add or Exclusions counts as asking. */
export function requestsIn(comment: string, tag?: ThemeTag): RequestDef[] {
  const t = comment.trim();
  if (!t) return [];
  const themes = tag ? [tag.primary, ...tag.secondary] : [];
  const asks = ASKS.test(t) || ASK.test(t) || NOT_COVERED.test(t) || themes.includes('service-add') || themes.includes('exclusions');
  return REQUESTS.filter((d) => (!d.needsAsk || asks) && d.re.test(t));
}

/** Items members ask for in `surveys`, most asked first; `toFw` is the latest week (for "this week" and "last 4 weeks"). */
export function memberRequests(surveys: SurveyRecord[], toFw: number, tags: Map<string, ThemeTag> = new Map(), k = 20): RequestRow[] {
  const rows = new Map<string, RequestRow & { scored: number; prom: number }>();
  for (const s of surveys) {
    for (const d of requestsIn(s.comment, tags.get(s.id))) {
      const r = rows.get(d.id) ?? { id: d.id, label: d.label, kind: d.kind, surveys: 0, thisWeek: 0, last4: 0, promoterPct: null, examples: [], scored: 0, prom: 0 };
      r.surveys++;
      if (s.fw === toFw) r.thisWeek++;
      if (s.fw > toFw - 4 && s.fw <= toFw) r.last4++;
      if (s.ltr !== null) { r.scored++; if (s.ltr >= 9) r.prom++; }
      r.examples.push(s);
      rows.set(d.id, r);
    }
  }
  return [...rows.values()]
    .map(({ scored, prom, ...r }) => ({ ...r, promoterPct: scored ? (100 * prom) / scored : null, examples: r.examples.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5) }))
    .sort((a, b) => b.surveys - a.surveys || b.last4 - a.last4 || a.label.localeCompare(b.label))
    .slice(0, k);
}
