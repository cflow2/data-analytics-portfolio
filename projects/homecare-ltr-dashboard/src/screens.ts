import type { IconName } from '@/components/ui/Icon';

export interface ScreenDef {
  path: string;
  title: string;
  /** The one question this screen answers (its page subtitle). */
  subtitle: string;
  icon: IconName;
  /** Files needed for this screen (named in the empty state). */
  needs: string[];
  phase: number;
  group: 'Report' | 'Listen' | 'Deliver' | 'Manage';
}

export const SCREENS: ScreenDef[] = [
  { path: '/', title: 'Voice of Customer Hub', subtitle: 'What are members telling us, and what should we do about it?', icon: 'quote', needs: ['Medallia Responses export or LTR_Tracker*.xlsx'], phase: 3, group: 'Report' },
  { path: '/command', title: 'Command Center', subtitle: 'How did HomeCare+ do this week, and what needs my attention?', icon: 'home', needs: ['Medallia Responses export or LTR_Tracker*.xlsx'], phase: 3, group: 'Report' },
  { path: '/trends', title: 'LTR Trends', subtitle: 'Is LTR moving, and is the movement real given n?', icon: 'trend', needs: ['Medallia Responses export or LTR_Tracker*.xlsx'], phase: 3, group: 'Report' },
  { path: '/regions', title: 'Regional Drilldown', subtitle: 'Which regions, districts and stores are pulling LTR down?', icon: 'map', needs: ['Medallia Responses export or LTR_Tracker*.xlsx', 'Store→District mapping CSV (optional)'], phase: 3, group: 'Report' },
  { path: '/detractors', title: 'Detractors (0–8)', subtitle: 'Who scored 0–8, why, and did the store follow up?', icon: 'alert', needs: ['Medallia Responses export or LTR_Tracker*.xlsx', 'Detractor follow-up file (e.g. FW40.xlsx)'], phase: 3, group: 'Report' },
  { path: '/tracker', title: 'Detractor Tracker', subtitle: 'Log every 0–8 survey, work it to contact, and keep the LTR Tracker in step.', icon: 'review', needs: ['Medallia Responses export or LTR_Tracker*.xlsx', 'LTR_Tracker*.xlsx (Detractors tab), optional: seeds and merges cases'], phase: 14, group: 'Report' },
  { path: '/followup', title: 'Follow-up Aging', subtitle: 'How long do detractors stay open, and which stores reach members fastest?', icon: 'clock', needs: ['Medallia Responses export or LTR_Tracker*.xlsx', 'LTR_Tracker*.xlsx (Detractors tab) or a follow-up file'], phase: 13, group: 'Report' },
  { path: '/insights', title: 'Insights', subtitle: 'What is LTR telling other teams, and what’s coming this week?', icon: 'sparkles', needs: ['Medallia Responses export or LTR_Tracker*.xlsx'], phase: 12, group: 'Report' },
  { path: '/attributes', title: 'Attributes (Drivers)', subtitle: 'Which part of the journey is weakest: pre-visit, in-home or program?', icon: 'bars', needs: ['*Responses_Export*.xlsx or Analytics*.xlsx'], phase: 3, group: 'Report' },
  { path: '/subscriptions', title: 'Subscriptions', subtitle: 'How many members did we add, where, and how does it relate to LTR?', icon: 'bars', needs: ['HomeCare+ raw transactions (raw_transactions.xlsx), daily', 'HomeCare+ subscription export (data - <timestamp>.xlsx) for completed appointments', 'HomeCare+ leads (leads.xlsx), daily', 'LTR_Tracker*.xlsx'], phase: 11, group: 'Report' },
  { path: '/voc', title: 'VOC Themes', subtitle: 'What are members saying in their survey comments?', icon: 'quote', needs: ['Medallia Responses export or LTR_Tracker*.xlsx'], phase: 4, group: 'Listen' },
  { path: '/slide', title: 'LTR Slide', subtitle: 'What does this week’s LTR slide say, region by region?', icon: 'map', needs: ['Medallia Responses export or LTR_Tracker*.xlsx', 'Analytics*.xlsx (Key Drivers, optional)'], phase: 8, group: 'Deliver' },
  { path: '/pulse', title: 'Daily Pulse', subtitle: 'What do I say in two minutes at this morning’s meeting? (Fridays add the week recap.)', icon: 'pulse', needs: ['Medallia Responses export or LTR_Tracker*.xlsx'], phase: 6, group: 'Deliver' },
  { path: '/invested', title: 'InVested Recognition', subtitle: 'Which members raved about a RedVest Associate this week, and what do I post in InVested?', icon: 'sparkles', needs: ['Medallia Responses export or LTR_Tracker*.xlsx', 'Appointment file (associate names)'], phase: 15, group: 'Deliver' },
  { path: '/snapshot', title: 'Director Snapshot', subtitle: 'The whole program on one page for directors: save it as a file to email or present.', icon: 'download', needs: ['Medallia Responses export or LTR_Tracker*.xlsx', 'Medallia Analytics (Medallia LTR, drivers)', 'Follow-up, subscription and appointment files (optional sections)'], phase: 15, group: 'Deliver' },
  { path: '/ask', title: 'Ask', subtitle: 'What does the loaded data say about…? (answered locally, never guessed)', icon: 'ask', needs: ['Any loaded week'], phase: 5, group: 'Deliver' },
  { path: '/review', title: 'Review Queue', subtitle: 'Which tags need a human decision?', icon: 'review', needs: ['Tagged survey or call records'], phase: 4, group: 'Manage' },
  { path: '/data', title: 'Data Manager', subtitle: 'What is loaded, is it clean, and which weeks does it cover?', icon: 'database', needs: [], phase: 2, group: 'Manage' },
  { path: '/settings', title: 'Settings', subtitle: 'Business rules, taxonomy, AI and appearance.', icon: 'settings', needs: [], phase: 1, group: 'Manage' },
];

export function screenFor(pathname: string): ScreenDef {
  return SCREENS.find((s) => s.path === pathname) ?? SCREENS[0];
}
