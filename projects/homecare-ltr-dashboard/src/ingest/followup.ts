import type { FollowUpStatus } from '@/domain/types';

/** Intentions and requests are not contact: "I will call…", "Store asked to contact…", "need to reach out". */
const INTENT = /\b(?:will|to|plan(?:s|ning)? to|going to|asked to|ask(?:ing)? (?:the )?(?:store|sm) to|need(?:s)? to|should|please)\s+(?:also\s+)?(?:call|contact|reach(?: out)?|speak|talk|follow up|follow-up|connect|visit)\b[^.;]*/gi;

/** Evidence that someone actually reached the member. */
const CONTACT = new RegExp([
  String.raw`\b(?:called|contacted|spoke|talked|reached|connected with|met with|visited)\b`,
  String.raw`\bleft (?:a |an )?(?:voice ?mail|vm|message)\b`,
  String.raw`\b(?:phone call|by phone|over the phone|in person)\b`,
  String.raw`\bapologi[sz]ed (?:to )?(?:the )?(?:customer|member|her|him|them)\b`,
  String.raw`\b(?:customer|member|cx|she|he|they)\s+(?:confirmed|stated|said|shared|explained|agreed|was satisfied|is satisfied|accepted|declined)\b`,
].join('|'), 'i');

const EMAIL_ONLY = /\b(?:e-?mail(?:ed)?|sent (?:an? )?(?:e-?mail|note|message)|forwarded)\b/i;

const BLANK = /^(?:n\/?a|none|tbd|-+|\.+|pending|no comment|no insights?)$/i;

/**
 * Classify an SM's Insights note.
 *  - Documented: a real contact with the member is described (past tense)
 *  - Email only: forwarded/emailed, an intention ("I will call"), or internal review/coaching with no member contact
 *  - Missing: blank (a survey absent from the file is also Missing — computed at validation)
 */
export function classifyInsight(text: string): FollowUpStatus {
  const t = (text ?? '').trim();
  if (!t || BLANK.test(t)) return 'Missing';
  const withoutIntent = t.replace(INTENT, ' ');
  if (CONTACT.test(withoutIntent)) return 'Documented';
  return 'Email only';
}

/** Why a note was classified the way it was (shown as a tooltip). */
export function insightReason(text: string): string {
  const s = classifyInsight(text);
  if (s === 'Missing') return 'No insight recorded';
  if (s === 'Documented') return 'Describes contact with the member';
  if (EMAIL_ONLY.test(text)) return 'Email/forward only — no member contact described';
  if (INTENT.test(text)) { INTENT.lastIndex = 0; return 'Plan or request to contact — no completed contact described'; }
  return 'Internal review or note — no member contact described';
}

/**
 * The Tracker's Status dropdown, read as a follow-up status.
 *  - "Resolved", "SM Contacted Customer", or any status that says the member was reached → Documented
 *  - "Emailed SM…", "Pending SM Response", "Follow-up Sent", "Unable to Reach…" → Email only (activity, but no completed contact)
 *  - blank or a status we don't recognise → null (the Insights note decides)
 */
export function statusFromTracker(status: string | undefined): FollowUpStatus | null {
  const t = (status ?? '').trim();
  if (!t) return null;
  if (/unable to reach|no answer|not reached|couldn'?t reach|could not reach/i.test(t)) return 'Email only';
  if (/resolved|contacted (?:the )?(?:customer|member)|spoke|reached/i.test(t)) return 'Documented';
  if (/e-?mail|pending|follow-?up sent|sent|waiting|awaiting|open/i.test(t)) return 'Email only';
  return null;
}

const RANK: Record<FollowUpStatus, number> = { Missing: 0, 'Email only': 1, Documented: 2 };

/**
 * Status for a follow-up row: the Tracker's Status dropdown and the Insights note, whichever shows more progress.
 * A Status of "Resolved" counts even when Insights is short; an Insights note that describes contact counts even when
 * the Status was not updated.
 */
export function followUpStatus(trackerStatus: string | undefined, insights: string): FollowUpStatus {
  const fromInsight = classifyInsight(insights);
  const fromStatus = statusFromTracker(trackerStatus);
  return fromStatus && RANK[fromStatus] > RANK[fromInsight] ? fromStatus : fromInsight;
}

/** Tooltip for a follow-up: why it has its status. */
export function followUpReason(fu: { trackerStatus?: string; insights: string; status: FollowUpStatus }): string {
  const fromStatus = statusFromTracker(fu.trackerStatus);
  if (fromStatus && fromStatus === fu.status && RANK[fromStatus] > RANK[classifyInsight(fu.insights)]) return `Tracker Status: ${fu.trackerStatus}`;
  const why = insightReason(fu.insights);
  return fu.trackerStatus ? `${why} · Tracker Status: ${fu.trackerStatus}` : why;
}
