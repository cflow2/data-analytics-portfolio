/**
 * HomeCare+ leads: product leads (HVAC, water heaters, …) that RedVest Associates create on visits.
 * Counted by Lead Create Date, so they break down by day like subscriptions. Pure functions; tested in leads.test.ts.
 */
import type { AppointmentRecord, LeadRecord } from '@/domain/types';
import { addDays, diffDays, type ISODate } from '@/lib/dates';
import { DEFAULT_FY_START, fiscalWeekInYear, weekStart } from '@/lib/fiscal';
import { normalizeApptId } from '@/ingest/normalize';

export interface LeadTotals { leads: number; converted: number; sales: number }
export interface CategoryCount { category: string; leads: number; converted: number; sales: number }

export function leadTotals(xs: LeadRecord[]): LeadTotals {
  let converted = 0, sales = 0;
  for (const l of xs) if (l.converted) { converted++; sales += l.sales; }
  return { leads: xs.length, converted, sales };
}

/** Leads by category, most first (ties by name). */
export function leadCategories(xs: LeadRecord[]): CategoryCount[] {
  const m = new Map<string, CategoryCount>();
  for (const l of xs) {
    const k = l.category || 'Uncategorized';
    const c = m.get(k) ?? { category: k, leads: 0, converted: 0, sales: 0 };
    c.leads++; if (l.converted) { c.converted++; c.sales += l.sales; }
    m.set(k, c);
  }
  return [...m.values()].sort((a, b) => b.leads - a.leads || a.category.localeCompare(b.category));
}

export const inRange = (xs: LeadRecord[], from: ISODate, to: ISODate) => xs.filter((l) => l.date >= from && l.date <= to);

export interface LeadDay { date: ISODate; leads: number; converted: number }

/** One row per calendar day for the `n` days ending `through` (days with no leads are 0, not missing). */
export function dailyLeads(xs: LeadRecord[], through: ISODate, n = 35): LeadDay[] {
  const from = addDays(through, -(n - 1));
  const m = new Map<ISODate, LeadDay>();
  for (let d = from; d <= through; d = addDays(d, 1)) m.set(d, { date: d, leads: 0, converted: 0 });
  for (const l of xs) { const r = m.get(l.date); if (r) { r.leads++; if (l.converted) r.converted++; } }
  return [...m.values()];
}

/** Associate name for a lead: the appointment file's RedVest Associate on the same Appointment ID. */
export function associateOf(l: LeadRecord, appts: Map<string, AppointmentRecord> | undefined): string | undefined {
  return (l.appointmentId && appts?.get(normalizeApptId(l.appointmentId))?.associate) || undefined;
}

export interface AssociateLeads { name: string; storeNo: string; leads: number; converted: number }

/** Associates with the most leads (named ones only; the name comes from the appointment file). */
export function topLeadAssociates(xs: LeadRecord[], appts: Map<string, AppointmentRecord> | undefined, k = 10): AssociateLeads[] {
  const m = new Map<string, AssociateLeads>();
  for (const l of xs) {
    const name = associateOf(l, appts);
    if (!name) continue;
    const a = m.get(name) ?? { name, storeNo: l.storeNo, leads: 0, converted: 0 };
    a.leads++; if (l.converted) a.converted++;
    m.set(name, a);
  }
  return [...m.values()].sort((a, b) => b.leads - a.leads || b.converted - a.converted || a.name.localeCompare(b.name)).slice(0, k);
}

export interface LeadsPulse {
  fw: number;
  /** day of the fiscal week the period ends on (1 = Saturday) */
  days: number;
  /** the leads export's data-through date; null when unknown */
  through: ISODate | null;
  /** the export doesn't reach the end of the period */
  stale: boolean;
  /** leads created in the pulse period; null when the export doesn't cover it */
  period: (LeadTotals & { from: ISODate; to: ISODate; byCategory: CategoryCount[] }) | null;
  wtd: LeadTotals & { byCategory: CategoryCount[] };
  samePointLastWeek: LeadTotals | null;
  priorWeekFull: LeadTotals | null;
  fytd: LeadTotals;
}

/** Leads for the Daily Pulse: the period (yesterday or the weekend), the fiscal week to date, and last week at the same point. */
export function leadsPulse(all: LeadRecord[], from: ISODate, to: ISODate, through: ISODate | null, fyStart: ISODate = DEFAULT_FY_START): LeadsPulse | null {
  if (!all.length) return null;
  const fw = fiscalWeekInYear(to, fyStart);
  if (fw === null) return null;
  const ws = weekStart(fw, fyStart);
  const days = diffDays(to, ws) + 1;
  const stale = !!through && through < to;
  const covered = !through || through >= to;
  const per = inRange(all, from, to);
  const wtd = inRange(all, ws, to);
  const prevStart = fw > 1 ? weekStart(fw - 1, fyStart) : null;
  return {
    fw, days, through, stale,
    period: covered ? { ...leadTotals(per), from, to, byCategory: leadCategories(per) } : null,
    wtd: { ...leadTotals(wtd), byCategory: leadCategories(wtd) },
    samePointLastWeek: prevStart ? leadTotals(inRange(all, prevStart, addDays(prevStart, days - 1))) : null,
    priorWeekFull: prevStart ? leadTotals(inRange(all, prevStart, addDays(prevStart, 6))) : null,
    fytd: leadTotals(all.filter((l) => l.date >= fyStart && l.date <= to)),
  };
}

/** "HVAC 2, Water Heaters 1" (top `k`). */
export const categoryText = (cs: CategoryCount[], k = 3) => cs.slice(0, k).map((c) => `${c.category} ${c.leads}`).join(', ');
