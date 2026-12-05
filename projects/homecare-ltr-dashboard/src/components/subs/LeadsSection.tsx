import { useMemo, useState } from 'react';
import type { EChartsOption } from 'echarts';
import type { AppointmentRecord, LeadRecord } from '@/domain/types';
import { dailyLeads, inRange, leadCategories, leadTotals, topLeadAssociates, type AssociateLeads, type CategoryCount } from '@/analytics/leads';
import { addDays, type ISODate } from '@/lib/dates';
import { DEFAULT_FY_START, fiscalWeekInYear, weekStart } from '@/lib/fiscal';
import { Chart, useBaseOption } from '@/components/charts/Chart';
import { useChartTokens } from '@/components/charts/tokens';
import { KpiCard } from '@/components/ui/KpiCard';
import { DataTable, type Col } from '@/components/ui/DataTable';
import { Card, Segmented } from '@/components/ui/primitives';

type Win = 'week' | '4' | 'fytd';
const money = (v: number) => `$${Math.round(v).toLocaleString('en-US')}`;
const rate = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : '—');

/** Leads on the Subscriptions screen: week to date vs last week, a daily chart, categories and associates. */
export function LeadsSection({ leads, appointments, through, fyStart = DEFAULT_FY_START }: {
  leads: LeadRecord[]; appointments: Map<string, AppointmentRecord>; through: ISODate | null; fyStart?: ISODate;
}) {
  const t = useChartTokens();
  const base = useBaseOption();
  const [win, setWin] = useState<Win>('4');
  const v = useMemo(() => {
    if (!leads.length) return null;
    const last = leads.reduce((m, l) => (l.date > m ? l.date : m), leads[0].date);
    const end = through && through > last ? through : last;
    const fw = fiscalWeekInYear(end, fyStart) ?? 1;
    const ws = weekStart(fw, fyStart);
    const days = Math.round((Date.parse(end) - Date.parse(ws)) / 864e5) + 1;
    const wtd = leadTotals(inRange(leads, ws, end));
    const prevStart = fw > 1 ? weekStart(fw - 1, fyStart) : null;
    const same = prevStart ? leadTotals(inRange(leads, prevStart, addDays(prevStart, days - 1))) : null;
    const fytd = leadTotals(inRange(leads, fyStart, end));
    return { end, fw, days, wtd, same, fytd, daily: dailyLeads(leads, end, 35) };
  }, [leads, through, fyStart]);
  const window = useMemo(() => {
    if (!v) return { from: fyStart, label: '' };
    const from = win === 'week' ? weekStart(v.fw, fyStart) : win === '4' ? weekStart(Math.max(1, v.fw - 3), fyStart) : fyStart;
    const label = win === 'week' ? `FW${v.fw} to date` : win === '4' ? `FW${Math.max(1, v.fw - 3)}–FW${v.fw}` : `FYTD (FW1–FW${v.fw})`;
    return { from, label };
  }, [v, win, fyStart]);
  const inWin = useMemo(() => (v ? inRange(leads, window.from, v.end) : []), [leads, window, v]);
  const cats = useMemo(() => leadCategories(inWin), [inWin]);
  const assoc = useMemo(() => topLeadAssociates(inWin, appointments, 15), [inWin, appointments]);
  if (!v) return null;

  const d = v.daily;
  const dayLabel = (s: string) => { const dt = new Date(`${s}T00:00:00`); return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][dt.getDay()]} ${dt.getMonth() + 1}/${dt.getDate()}`; };
  const option: EChartsOption = base({
    grid: { left: 40, right: 16, top: 24, bottom: 36 },
    tooltip: { trigger: 'axis', formatter: (ps) => { const i = (Array.isArray(ps) ? ps[0] : ps).dataIndex as number; const x = d[i]; return `<b>${dayLabel(x.date)}</b> (${x.date})<br/>${x.leads} lead${x.leads === 1 ? '' : 's'} created${x.converted ? `<br/>${x.converted} converted so far` : ''}`; } },
    legend: { bottom: 0, data: ['Not converted yet', 'Converted so far'], textStyle: { color: t.muted } },
    xAxis: { type: 'category', data: d.map((x) => dayLabel(x.date)), axisTick: { show: false }, axisLabel: { color: t.muted } },
    yAxis: { type: 'value', minInterval: 1, name: 'Leads', nameTextStyle: { color: t.muted }, axisLabel: { color: t.muted }, splitLine: { lineStyle: { color: t.grid } } },
    series: [
      { name: 'Not converted yet', type: 'bar', data: d.map((x) => x.leads - x.converted), stack: 'l', itemStyle: { color: t.calls } },
      { name: 'Converted so far', type: 'bar', data: d.map((x) => x.converted), stack: 'l', itemStyle: { color: t.surveys } },
    ],
  });
  const delta = v.same ? v.wtd.leads - v.same.leads : null;
  const catCols: Col<CategoryCount>[] = [
    { id: 'category', header: 'Category', value: (x) => x.category, width: 200 },
    { id: 'leads', header: 'Leads', value: (x) => x.leads, align: 'right', width: 80 },
    { id: 'converted', header: 'Converted', value: (x) => x.converted, align: 'right', width: 90 },
    { id: 'rate', header: 'Conversion', value: (x) => (x.leads ? x.converted / x.leads : null), align: 'right', width: 100, cell: (x) => <span className="tnum">{rate(x.converted, x.leads)}</span> },
    { id: 'sales', header: 'Converted sales', value: (x) => x.sales, align: 'right', width: 130, cell: (x) => <span className="tnum">{money(x.sales)}</span> },
  ];
  const assocCols: Col<AssociateLeads>[] = [
    { id: 'name', header: 'RedVest Associate', value: (x) => x.name, width: 200 },
    { id: 'store', header: 'Store', value: (x) => x.storeNo, width: 70 },
    { id: 'leads', header: 'Leads', value: (x) => x.leads, align: 'right', width: 70 },
    { id: 'converted', header: 'Converted', value: (x) => x.converted, align: 'right', width: 90 },
  ];
  return (
    <section aria-labelledby="leads-h" className="space-y-3">
      <h2 id="leads-h" className="font-display text-lg font-semibold">Leads</h2>
      <p className="text-xs text-muted">Product leads RedVest Associates created on visits (HVAC, water heaters, …), by Lead Create Date. Data through {v.end}. Conversions are recorded later, so recent days show fewer.</p>
      <div className="grid grid-cols-4 gap-3">
        <KpiCard label={`FW${v.fw} to date`} value={v.wtd.leads.toLocaleString('en-US')} sub={v.same ? `${delta === 0 ? 'Even with' : delta! > 0 ? `▲ ${delta} vs` : `▼ ${Math.abs(delta!)} vs`} the same point of FW${v.fw - 1} (${v.same.leads})` : undefined} />
        <KpiCard label="FYTD leads" value={v.fytd.leads.toLocaleString('en-US')} sub={`${v.fytd.converted.toLocaleString('en-US')} converted`} />
        <KpiCard label="Conversion FYTD" value={rate(v.fytd.converted, v.fytd.leads)} sub="leads with a sale (Sale Conversion = 1)" />
        <KpiCard label="Converted sales FYTD" value={money(v.fytd.sales)} sub={v.fytd.converted ? `${money(v.fytd.sales / v.fytd.converted)} per converted lead` : undefined} />
      </div>
      <Chart title="Leads by day" option={option} height={240}
        ariaLabel={`HomeCare+ leads created per day, ${d[0].date} to ${d[d.length - 1].date}; ${d.reduce((a, x) => a + x.leads, 0)} leads in total`}
        table={{ columns: ['Date', 'Leads', 'Converted so far'], rows: d.map((x) => [x.date, x.leads, x.converted]) }} />
      <Card title={`Leads by category and associate · ${window.label}`} actions={<Segmented label="Leads window" value={win} onChange={setWin} options={[{ value: 'week', label: `FW${v.fw}` }, { value: '4', label: '4 weeks' }, { value: 'fytd', label: 'FYTD' }]} />}>
        <div className="grid grid-cols-2 gap-4">
          <DataTable rows={cats} columns={catCols} getRowId={(x) => x.category} exportName={`Leads_by_category_${window.label.replace(/[^\w-]+/g, '_')}`} maxHeight={360} initialSort={[{ id: 'leads', desc: true }]} empty="No leads in this window." />
          <DataTable rows={assoc} columns={assocCols} getRowId={(x) => x.name} exportName={`Leads_by_associate_${window.label.replace(/[^\w-]+/g, '_')}`} maxHeight={360} initialSort={[{ id: 'leads', desc: true }]}
            empty={appointments.size ? 'No leads in this window.' : 'Associate names come from the appointment file, which isn’t loaded.'} />
        </div>
      </Card>
    </section>
  );
}
