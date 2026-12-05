import { useMemo, useState } from 'react';
import type { EChartsOption } from 'echarts';
import { useWeekData } from '@/data/useWeekData';
import { SCREENS } from '@/screens';
import {
  OPEN_KINDS, agingBuckets, agingSummary, followupCases, openKind, responsiveness, type CaseRow, type GroupBy, type GroupRow, type OpenKind,
} from '@/analytics/followupAging';
import { storeLabel } from '@/domain/geo';
import { themeName } from '@/domain/taxonomy';
import { monthDay, todayISO } from '@/lib/dates';
import { useUi } from '@/state/ui';
import { useEmailEdits, useEmailTemplate } from '@/state/emailTemplate';
import { Chart, useBaseOption } from '@/components/charts/Chart';
import { useChartTokens } from '@/components/charts/tokens';
import { DataTable, type Col } from '@/components/ui/DataTable';
import { KpiCard } from '@/components/ui/KpiCard';
import { PageGate } from '@/components/ui/PageGate';
import { Card, PageHeader, Select, cx } from '@/components/ui/primitives';
import { SmEmailDrawer } from '@/components/detractors/SmEmailDrawer';
import { Icon } from '@/components/ui/Icon';

type Range = '4' | '13' | 'fytd';
const days = (n: number | null, exact = true) => (n === null ? '—' : `${exact ? '' : '≤ '}${Number.isInteger(n) ? n : n.toFixed(1)}`);
const KIND_CLS: Record<OpenKind, string> = {
  'Not logged': 'bg-surveys-soft text-surveys', 'No follow-up recorded': 'bg-surveys-soft text-surveys', 'Email only': 'bg-watch text-watch-ink',
};

export function FollowupAging() {
  const s = SCREENS.find((x) => x.path === '/followup')!;
  const { data, loading, error } = useWeekData();
  const t = useChartTokens();
  const base = useBaseOption();
  const presentation = useUi((x) => x.presentation);
  const [range, setRange] = useState<Range>('4');
  const [by, setBy] = useState<GroupBy>('store');
  const [emailFor, setEmailFor] = useState<string | null>(null);
  const emailEdits = useEmailEdits();
  const template = useEmailTemplate();

  const v = useMemo(() => {
    if (!data) return null;
    const fw = data.week.fw;
    const from = range === 'fytd' ? 1 : Math.max(1, fw - Number(range) + 1);
    const inRange = data.ltr.filter((x) => x.fw >= from && x.fw <= fw);
    const cases = followupCases(inRange, data.ds.followups, data.ds.tags, data.ds.stores, todayISO());
    return { from, fw, cases, summary: agingSummary(cases), buckets: agingBuckets(cases), groups: responsiveness(cases, by),
      open: cases.filter((c) => c.open).sort((a, b) => b.daysSince - a.daysSince || a.score - b.score) };
  }, [data, range, by]);

  if (!data || !v) return <><PageHeader title={s.title} subtitle={s.subtitle} /><PageGate screen={s} loading={loading} error={error} empty={false}>{null}</PageGate></>;

  const lbl = (no: string) => storeLabel(no, data.ds.stores);
  const sm = v.summary;
  const rangeLabel = v.from === v.fw ? `FW${v.fw}` : `FW${v.from}–FW${v.fw}`;
  const noFollowups = data.ds.followups.length === 0;

  const colors: Record<OpenKind, string> = { 'Not logged': t.alert, 'No follow-up recorded': t.surveys, 'Email only': t.surveysSoft };
  const agingOption: EChartsOption = base({
    grid: { left: 84, right: 40, top: 34, bottom: 8 },
    legend: { top: 0, left: 0, textStyle: { color: t.ink } },
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
    xAxis: { type: 'value', show: false },
    yAxis: { type: 'category', data: v.buckets.map((b) => b.label).reverse(), axisTick: { show: false }, axisLine: { lineStyle: { color: t.border } }, axisLabel: { color: t.ink } },
    series: OPEN_KINDS.map((k) => ({
      name: k, type: 'bar', stack: 'open', barWidth: '60%', itemStyle: { color: colors[k] },
      data: v.buckets.map((b) => b.counts[k]).reverse(),
      label: { show: true, color: k === 'Email only' ? t.ink : '#fff', formatter: (p: { value: unknown }) => (Number(p.value) ? String(p.value) : '') },
    })),
  });

  const groupName = by === 'store' ? 'Store' : by === 'district' ? 'District' : 'Region';
  const gcols: Col<GroupRow>[] = [
    { id: 'key', header: groupName, value: (r) => (by === 'store' ? lbl(r.key) : r.key), width: by === 'store' ? 190 : 110 },
    ...(by === 'store' && !presentation ? [{ id: 'sm', header: 'SM', value: (r: GroupRow) => r.sm, width: 150,
      cell: (r: GroupRow) => (r.sm ? r.sm : <span className="text-muted">—</span>) } as Col<GroupRow>] : []),
    ...(by !== 'region' ? [{ id: 'region', header: 'Region', value: (r: GroupRow) => r.region, width: 70 } as Col<GroupRow>] : []),
    ...(by === 'store' ? [{ id: 'district', header: 'District', value: (r: GroupRow) => r.district, width: 84 } as Col<GroupRow>] : []),
    { id: 'cases', header: 'Detractors', value: (r) => r.cases, align: 'right', width: 90 },
    { id: 'logged', header: 'Logged', value: (r) => r.logged, align: 'right', width: 70 },
    { id: 'doc', header: 'Contacted', value: (r) => r.documentedPct, align: 'right', width: 96,
      exportExtra: [{ header: 'Contacted (n)', value: (r) => r.documented }],
      cell: (r) => <span>{Math.round(r.documentedPct)}%<span className="text-muted"> · {r.documented}</span></span> },
    { id: 'open', header: 'Open', value: (r) => r.open, align: 'right', width: 60 },
    { id: 'overdue', header: 'Overdue', value: (r) => r.overdue, align: 'right', width: 74,
      cell: (r) => <span className={cx(r.overdue > 0 && 'font-semibold text-surveys')}>{r.overdue}</span> },
    { id: 'oldest', header: 'Oldest open (days)', value: (r) => r.oldestOpen ?? '', align: 'right', width: 130,
      cell: (r) => <span className={cx(r.oldestOpen !== null && r.oldestOpen > 7 && 'font-medium text-surveys')}>{r.oldestOpen ?? '—'}</span> },
    { id: 'median', header: 'Median days to contact', value: (r) => r.medianContact ?? '', align: 'right', width: 160,
      exportExtra: [{ header: 'Timed cases', value: (r) => r.timed }],
      cell: (r) => (r.medianContact === null ? <span className="text-muted">—</span> : <span>{days(r.medianContact, r.allExact)}<span className="text-muted"> · n={r.timed}</span></span>) },
  ];

  const emailButton = (id: string) => (
    <button type="button" onClick={(e) => { e.stopPropagation(); setEmailFor(id); }} aria-label={`Email SM about survey ${id}`}
      className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-lg border border-calls bg-calls px-2 text-xs font-medium text-white hover:opacity-90 dark:text-[#0d1524]">
      <Icon name="mail" size={14} />Email SM
    </button>
  );
  const ocols: Col<CaseRow>[] = [
    { id: 'days', header: 'Days open', value: (r) => r.daysSince, align: 'right', width: 84,
      cell: (r) => <span className={cx('font-semibold', r.overdue && 'text-surveys')}>{r.daysSince}{r.overdue && <span className="sr-only"> overdue</span>}</span> },
    { id: 'date', header: 'Survey', value: (r) => r.date, cell: (r) => <span className="whitespace-nowrap">{monthDay(r.date)}</span>, width: 70 },
    { id: 'store', header: 'Store', value: (r) => lbl(r.storeNo), width: 180 },
    ...(!presentation ? [{ id: 'sm', header: 'SM', value: (r: CaseRow) => r.sm, width: 140,
      cell: (r: CaseRow) => (r.sm ? r.sm : <span className="text-muted">—</span>) } as Col<CaseRow>] : []),
    { id: 'region', header: 'Region', value: (r) => r.region, width: 64 },
    { id: 'score', header: 'Score', value: (r) => r.score, align: 'right', width: 60,
      cell: (r) => <span className={cx('font-semibold', r.band === '0-6' && 'text-surveys')}>{r.score}</span> },
    { id: 'where', header: 'Where it stands', value: (r) => openKind(r), width: 150,
      exportExtra: [{ header: 'Tracker status', value: (r) => r.trackerStatus ?? '' }],
      cell: (r) => (
        <div>
          <span className={cx('rounded-full px-2 py-0.5 text-[11px] font-medium', KIND_CLS[openKind(r)])}>{openKind(r)}</span>
          {r.trackerStatus && <div className="mt-0.5 text-[10px] text-muted">{r.trackerStatus}</div>}
        </div>
      ) },
    { id: 'due', header: 'Due', value: (r) => r.dueDate ?? '', width: 64, cell: (r) => (r.dueDate ? <span className={cx(r.overdue && 'font-medium text-surveys')}>{monthDay(r.dueDate)}</span> : <span className="text-muted">—</span>) },
    { id: 'cause', header: 'Root cause', value: (r) => (r.smRootCause ?? (r.rootCause ? themeName(r.rootCause) : '')), width: 170,
      cell: (r) => <span className="text-xs">{r.smRootCause ?? (r.rootCause ? themeName(r.rootCause) : '—')}</span> },
  ];
  if (!presentation) ocols.unshift({ id: 'email', header: 'SM email', width: 104, sortable: false, value: () => '', cell: (r) => emailButton(r.id) });

  const emailSurvey = emailFor ? data.ds.surveys.find((x) => x.id === emailFor) : undefined;
  const emailRow = emailFor ? v.cases.find((x) => x.id === emailFor) : undefined;

  return (
    <>
      <PageHeader title={s.title} subtitle={s.subtitle} />
      <PageGate screen={s} loading={loading} error={error} empty={v.cases.length === 0} emptyTitle={`No 0–8 surveys in ${rangeLabel}`}>
        <div className="space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <Select label="Surveys from" value={range} onChange={setRange} options={[
              { value: '4', label: `Last 4 weeks (FW${Math.max(1, v.fw - 3)}–FW${v.fw})` },
              { value: '13', label: `Last 13 weeks (FW${Math.max(1, v.fw - 12)}–FW${v.fw})` },
              { value: 'fytd', label: `Fiscal year to date (FW1–FW${v.fw})` },
            ]} />
            {noFollowups && <p className="text-sm text-surveys">No follow-up rows are loaded: every detractor shows as not logged. Upload the LTR Tracker (its Detractors tab) or a follow-up file.</p>}
          </div>

          <div className="grid grid-cols-4 gap-3">
            <KpiCard label={`Open cases · ${rangeLabel}`} value={<>{sm.open}<span className="font-sans text-sm font-normal text-muted"> of {sm.cases}</span></>}
              sub="0–8 surveys with no documented contact with the member" />
            <KpiCard label="Overdue" value={<span className={cx(sm.overdue > 0 && 'text-surveys')}>{sm.overdue}</span>}
              sub="past Follow-up Due (the tracker's date, else survey date + 2 business days)" />
            <KpiCard label="Contacted" value={sm.documentedPct === null ? '—' : `${Math.round(sm.documentedPct)}%`} n={sm.cases}
              sub={`${sm.cases - sm.open} of ${sm.cases} with documented contact`} />
            <KpiCard label="Median days to contact" value={days(sm.medianContact, sm.allExact)}
              sub={sm.timed ? `${sm.timed} timed case${sm.timed === 1 ? '' : 's'}${sm.within2Pct !== null ? ` · ${Math.round(sm.within2Pct)}% within 2 days` : ''}` : 'Needs more upload history or a Contacted On column (see below)'} />
          </div>

          <div className="grid grid-cols-3 gap-3">
            <Chart className="col-span-2" title={`Open cases by age · ${sm.open} open`} height={250} option={agingOption}
              ariaLabel={`Open cases by age: ${v.buckets.map((b) => `${b.label} ${b.total}`).join(', ')}`}
              table={{ columns: ['Age', ...OPEN_KINDS, 'Total'], rows: v.buckets.map((b) => [b.label, ...OPEN_KINDS.map((k) => b.counts[k]), b.total]) }} />
            <Card title="How days to contact are counted">
              <ul className="list-disc space-y-1 pl-4 text-xs text-muted">
                <li><strong className="text-ink">Contacted On</strong> on the Tracker's Detractors tab gives the exact day.</li>
                <li>Otherwise the app times a case from its uploads: seen open on one upload, contacted on a later one, so contact happened <strong className="text-ink">by</strong> that upload (shown with ≤). Daily uploads make this close to exact.</li>
                <li>Cases already contacted the first time the app saw them aren't timed.</li>
                <li>SM names come from the Tracker's SM column: the survey's own row, else the store's most recent SM. They're hidden in Present mode.</li>
              </ul>
            </Card>
          </div>

          <Card title={`Responsiveness by ${groupName.toLowerCase()} · ${rangeLabel}`}>
            <DataTable rows={v.groups} columns={gcols} getRowId={(r) => r.key} exportName={`FollowUp_${groupName}_${rangeLabel}`} maxHeight={520}
              initialSort={[{ id: 'overdue', desc: true }]} empty="No detractors match these filters."
              toolbar={<Select label="Group by" value={by} onChange={setBy} options={[{ value: 'store', label: 'Store' }, { value: 'district', label: 'District' }, { value: 'region', label: 'Region' }]} />} />
          </Card>

          <Card title={`Open cases, oldest first · ${v.open.length}`}>
            <DataTable rows={v.open} columns={ocols} getRowId={(r) => r.id} exportName={`OpenCases_${rangeLabel}`} maxHeight={560}
              initialSort={[{ id: 'days', desc: true }]} empty="Every detractor in this range has documented contact."
              rowClassName={(r) => (r.overdue ? 'bg-surveys-soft/40' : undefined)} />
          </Card>
        </div>
      </PageGate>
      {emailSurvey && !presentation && (
        <SmEmailDrawer survey={emailSurvey} ds={data.ds} rootCause={emailRow?.rootCause ?? null} edits={emailEdits.get(emailSurvey.id) ?? {}} template={template} onClose={() => setEmailFor(null)} />
      )}
    </>
  );
}
