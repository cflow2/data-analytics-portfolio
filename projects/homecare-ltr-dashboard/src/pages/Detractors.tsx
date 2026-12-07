import { useMemo, useState } from 'react';
import type { EChartsOption } from 'echarts';
import { db } from '@/db/db';
import { useWeekData } from '@/data/useWeekData';
import { SCREENS } from '@/screens';
import { closedLoopText, detractorRows, firstLoggedDate, notLogged, rootCauseMix, trackerPasteRows, type DetractorRow } from '@/analytics/detractors';
import { DEFAULT_TAXONOMY, themeName } from '@/domain/taxonomy';
import { storeLabel } from '@/domain/geo';
import { countsForLtr } from '@/domain/survey';
import { addDays, monthDay, todayISO } from '@/lib/dates';
import { copyText } from '@/data/export';
import { useUi } from '@/state/ui';
import type { FollowUpStatus, ThemeTag } from '@/domain/types';
import { Chart, useBaseOption } from '@/components/charts/Chart';
import { useChartTokens } from '@/components/charts/tokens';
import { DataTable, type Col } from '@/components/ui/DataTable';
import { KpiCard } from '@/components/ui/KpiCard';
import { PageGate } from '@/components/ui/PageGate';
import { Button, Card, PageHeader, Select, cx } from '@/components/ui/primitives';
import { RedactedText } from '@/components/data/RedactedText';
import { followUpReason } from '@/ingest/followup';
import { assertUnlocked } from '@/tagging/manual';
import { SmEmailDrawer } from '@/components/detractors/SmEmailDrawer';
import { useEmailEdits, useEmailTemplate } from '@/state/emailTemplate';
import { Icon } from '@/components/ui/Icon';

const UNTAGGED = 'untagged';
const label = (theme: string) => (theme === UNTAGGED ? 'Untagged' : themeName(theme));

async function setRootCause(r: DetractorRow, theme: string, existing?: ThemeTag) {
  await assertUnlocked(r.fw);
  await db.tags.put({
    recordId: r.id, channel: 'survey', fw: r.fw, primary: theme,
    secondary: (existing?.secondary ?? []).filter((x) => x !== theme), subTag: existing?.primary === theme ? existing.subTag : undefined,
    sentiment: existing?.sentiment ?? 'Negative', confidence: 1, source: 'Manual', reviewed: true,
    rationale: existing ? `Changed from ${existing.primary} (${existing.source})` : 'Set on the Detractors screen',
  });
}

const STATUS_CLS: Record<FollowUpStatus, string> = {
  Documented: 'bg-grow-soft text-grow', 'Email only': 'bg-watch text-watch-ink', Missing: 'bg-surveys-soft text-surveys',
};

export function Detractors() {
  const s = SCREENS.find((x) => x.path === '/detractors')!;
  const { data, loading, error } = useWeekData();
  const t = useChartTokens();
  const base = useBaseOption();
  const presentation = useUi((x) => x.presentation);
  const [band, setBand] = useState<'all' | '0-6' | '7-8'>('all');
  const [fu, setFu] = useState<'all' | FollowUpStatus>('all');
  const [theme, setTheme] = useState<string>('all');
  const [copied, setCopied] = useState(false);
  const [logRange, setLogRange] = useState<'week' | '4w' | 'since'>('4w');
  const [pasteCopied, setPasteCopied] = useState<number | null>(null);
  const [emailFor, setEmailFor] = useState<string | null>(null);
  const emailEdits = useEmailEdits();
  const template = useEmailTemplate();

  const v = useMemo(() => {
    if (!data) return null;
    const today = todayISO();
    const rows = detractorRows(data.weekSurveys, data.ds.followups, data.ds.tags, data.ds.stores, today);
    // Early next-week signal: dated after this week's Friday. Never counted in this week.
    const next = data.ltr.filter((x) => x.fw === data.week.fw + 1 && x.date > data.week.end && countsForLtr(x));
    const nextRows = detractorRows(next, data.ds.followups, data.ds.tags, data.ds.stores, today);
    // Detractors with no row on the Tracker's Detractors tab yet.
    const first = firstLoggedDate(data.ds.followups);
    const range = logRange === 'week' ? [data.week.start, data.week.end] : logRange === '4w' ? [addDays(data.week.start, -21), data.week.end] : [first, null];
    const unlogged = data.ds.followups.length ? notLogged(data.ltr, data.ds.followups, range[0], range[1]) : [];
    return { rows, mix: rootCauseMix(rows), nextRows, nextN: next.length, unlogged, first };
  }, [data, logRange]);

  const filtered = useMemo(() => (v?.rows ?? []).filter((r) =>
    (band === 'all' || r.band === band) && (fu === 'all' || r.followUp === fu) && (theme === 'all' || (r.rootCause ?? UNTAGGED) === theme)), [v, band, fu, theme]);

  if (!data || !v) return <><PageHeader title={s.title} subtitle={s.subtitle} /><PageGate screen={s} loading={loading} error={error} empty={false}>{null}</PageGate></>;

  const lbl = (no: string) => storeLabel(no, data.ds.stores);
  const cur = data.cur;
  const documented = v.rows.filter((r) => r.followUp === 'Documented').length;
  const top = v.mix[0];
  const mixText = top ? `${top.count} of ${v.rows.length} ${label(top.theme).toLowerCase()}` : '—';

  /** “Email SM” opens the store manager email for this survey; shows when it was last copied. */
  const emailButton = (id: string) => {
    const at = emailEdits.get(id)?.copiedAt;
    return (
      <span className="inline-flex flex-col items-start">
        <button type="button" onClick={(e) => { e.stopPropagation(); setEmailFor(id); }} aria-label={`Email SM about survey ${id}`}
          className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-lg border border-calls bg-calls px-2 text-xs font-medium text-white hover:opacity-90 dark:text-[#0d1524]">
          <Icon name="mail" size={14} />Email SM
        </button>
        {at && <span className="mt-0.5 text-[10px] text-grow">Copied {monthDay(at.slice(0, 10))}</span>}
      </span>
    );
  };

  const cols: Col<DetractorRow>[] = [
    { id: 'date', header: 'Date', value: (r) => r.date, cell: (r) => <span className="whitespace-nowrap">{monthDay(r.date)}</span>, width: 72 },
    { id: 'fw', header: 'FW', value: (r) => r.fw, width: 50 },
    { id: 'store', header: 'Store', value: (r) => lbl(r.storeNo), width: 170 },
    { id: 'region', header: 'Region', value: (r) => r.region, width: 64 },
    { id: 'district', header: 'District', value: (r) => r.district, width: 84 },
    ...(v.rows.some((r) => r.associate) ? [{ id: 'associate', header: 'Associate', value: (r: DetractorRow) => r.associate ?? '—', width: 140 } as Col<DetractorRow>] : []),
    { id: 'score', header: 'Score', value: (r) => r.score, align: 'right', width: 62,
      cell: (r) => <span className={cx('font-semibold', r.band === '0-6' && 'text-surveys')}>{r.score}<span className="sr-only"> ({r.band})</span></span> },
    { id: 'comment', header: 'Comment (redacted)', value: (r) => r.comment, sortable: false, width: '24%', cell: (r) => <RedactedText recordId={r.id} field="comment" text={r.comment} /> },
    { id: 'root', header: 'Root cause', value: (r) => label(r.rootCause ?? UNTAGGED), width: 170,
      exportExtra: [{ header: 'Root cause source', value: (r) => r.rootCauseSource ?? '' }],
      cell: (r) => presentation || data.ds.weeks.get(r.fw)?.locked ? label(r.rootCause ?? UNTAGGED) : (
        <div>
          <select value={r.rootCause ?? ''} aria-label={`Root cause for survey ${r.id}`} onClick={(e) => e.stopPropagation()}
            onChange={(e) => e.target.value && void setRootCause(r, e.target.value, data.ds.tags.get(r.id))}
            className="h-7 w-full min-w-[150px] rounded border border-border bg-surface px-1 text-xs">
            <option value="">Untagged</option>
            {DEFAULT_TAXONOMY.map((th) => <option key={th.id} value={th.id}>{th.name}</option>)}
          </select>
          {r.rootCauseSource && <div className="mt-0.5 text-[10px] text-muted">{r.rootCauseSource === 'Demo' ? 'Demo tag' : r.rootCauseSource}</div>}
        </div>
      ) },
    { id: 'fu', header: 'SM follow-up', value: (r) => r.followUp, width: 120,
      exportExtra: [{ header: 'Tracker status', value: (r) => r.trackerStatus ?? '' }],
      cell: (r) => (
        <div>
          <span title={r.followUp === 'Missing' && !r.followUpId ? 'Survey not in the follow-up file' : followUpReason({ trackerStatus: r.trackerStatus, insights: r.smInsight, status: r.followUp })}
            className={cx('rounded-full px-2 py-0.5 text-[11px] font-medium', STATUS_CLS[r.followUp])}>{r.followUp}</span>
          {r.trackerStatus && <div className="mt-0.5 text-[10px] text-muted">{r.trackerStatus}</div>}
        </div>
      ) },
    ...(v.rows.some((r) => r.smRootCause) ? [{ id: 'smRoot', header: 'Store-confirmed cause', value: (r: DetractorRow) => r.smRootCause ?? '', width: 150,
      cell: (r: DetractorRow) => (r.smRootCause ? <span className="text-xs">{r.smRootCause}</span> : <span className="text-xs text-muted">—</span>) } as Col<DetractorRow>] : []),
    { id: 'insight', header: 'SM insight (redacted)', value: (r) => r.smInsight, sortable: false, width: '18%',
      cell: (r) => (r.followUpId && r.smInsight ? <RedactedText recordId={r.followUpId} field="insights" text={r.smInsight} className="text-xs" /> : <span className="text-xs text-muted">—</span>) },
    ...(v.rows.some((r) => r.dueDate) ? [{ id: 'due', header: 'Due', value: (r: DetractorRow) => r.dueDate ?? '', width: 64,
      cell: (r: DetractorRow) => (r.dueDate ? <span className={cx('whitespace-nowrap', r.overdue && 'font-medium text-surveys')}>{monthDay(r.dueDate)}</span> : <span className="text-muted">—</span>) } as Col<DetractorRow>] : []),
    { id: 'days', header: 'Days', value: (r) => r.daysSince, align: 'right', width: 56,
      cell: (r) => <span className={cx(r.overdue && 'font-medium text-surveys')}>{r.daysSince}{r.overdue && <span className="sr-only"> overdue</span>}</span> },
  ];
  // The SM email action comes first so it is always on screen without scrolling the table sideways.
  if (!presentation) cols.unshift({
    id: 'email', header: 'SM email', width: 116, sortable: false,
    value: (r: DetractorRow) => (emailEdits.get(r.id)?.copiedAt ? `Copied ${emailEdits.get(r.id)!.copiedAt!.slice(0, 10)}` : ''),
    cell: (r: DetractorRow) => emailButton(r.id),
  });
  const emailSurvey = emailFor ? data.ds.surveys.find((x) => x.id === emailFor) : undefined;
  const emailRow = emailFor ? v.rows.find((x) => x.id === emailFor) ?? v.nextRows.find((x) => x.id === emailFor) : undefined;

  const mixOption: EChartsOption = base({
    grid: { left: 190, right: 60, top: 8, bottom: 8 },
    tooltip: { trigger: 'item', formatter: (p) => { const m = v.mix[v.mix.length - 1 - (p as { dataIndex: number }).dataIndex]; return `${label(m.theme)}: ${m.count} of ${v.rows.length} detractors`; } },
    xAxis: { type: 'value', show: false, max: Math.max(1, ...v.mix.map((m) => m.count)) * 1.15 },
    yAxis: { type: 'category', data: v.mix.map((m) => label(m.theme)).reverse(), axisTick: { show: false }, axisLine: { lineStyle: { color: t.border } }, axisLabel: { color: t.ink } },
    series: [{ type: 'bar', barWidth: '55%', data: v.mix.map((m) => m.count).reverse(), itemStyle: { color: t.surveys, borderRadius: [0, 4, 4, 0] },
      label: { show: true, position: 'right', color: t.ink, formatter: (p) => `${p.value} of ${v.rows.length}` } }],
  });

  return (
    <>
      <PageHeader title={s.title} subtitle={s.subtitle} />
      <PageGate screen={s} loading={loading} error={error} empty={cur.n === 0} emptyTitle={`No Tracker surveys for FW${data.week.fw}`}>
        <div className="space-y-3">
          <div className="grid grid-cols-4 gap-3">
            <KpiCard label={`Detractors (0–8) · ${data.week.tag}`} value={String(cur.detractors)} sub={`of which ${cur.detractors0to6} scored 0–6 · ${cur.detractors7to8} scored 7–8`} />
            <KpiCard label="% of surveys" value={cur.n ? `${((100 * cur.detractors) / cur.n).toFixed(1)}%` : '—'} n={cur.n} />
            <KpiCard label="SM follow-up documented" value={<>{documented}<span className="font-sans text-sm font-normal text-muted"> of {v.rows.length}</span></>}
              sub={`${v.rows.filter((r) => r.followUp === 'Email only').length} email only · ${v.rows.filter((r) => r.followUp === 'Missing').length} missing from the follow-up file`} />
            <KpiCard label="Root-cause mix" value={<span className="text-xl">{mixText}</span>} sub={v.mix.slice(1, 4).map((m) => `${label(m.theme)} ${m.count}`).join(' · ')} />
          </div>

          <div className="grid grid-cols-3 gap-3">
            <Chart className="col-span-2" title={`Root cause · ${v.rows.length} detractors`} height={Math.max(120, v.mix.length * 34 + 20)} option={mixOption}
              ariaLabel={`Detractor root causes: ${v.mix.map((m) => `${label(m.theme)} ${m.count}`).join(', ')}`}
              table={{ columns: ['Root cause', 'Detractors', 'Of'], rows: v.mix.map((m) => [label(m.theme), m.count, v.rows.length]) }} />
            <Card title={`Next week preview · FW${data.week.fw + 1}`} className="border-dashed">
              <p className="text-xs text-muted">Surveys dated after Fri {monthDay(data.week.end)}. Not counted in FW{data.week.fw}.</p>
              {v.nextN === 0 ? <p className="mt-2 text-sm text-muted">No FW{data.week.fw + 1} surveys loaded yet.</p> : (
                <>
                  <p className="mt-2 text-sm"><strong>{v.nextRows.length}</strong> detractor{v.nextRows.length === 1 ? '' : 's'} so far of n={v.nextN}</p>
                  <ul className="mt-1 space-y-1 text-sm">
                    {v.nextRows.map((r) => (
                      <li key={r.id} className="flex flex-wrap items-center gap-x-2 tnum">
                        <span>{monthDay(r.date)} · {lbl(r.storeNo)} · score <strong>{r.score}</strong>{r.rootCause && <span className="text-muted"> · {label(r.rootCause)}</span>}</span>
                        {!presentation && emailButton(r.id)}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </Card>
          </div>

          <Card title={`Detractors · ${data.week.tag}`}>
            {!presentation && v.rows.length > 0 && <p className="mb-2 text-xs text-muted"><strong className="text-ink">Email SM</strong> on any row drafts the store manager email (customer, phone, associate, Job ID, exact comment, score) to copy into Outlook.</p>}
            <DataTable
              rows={filtered} columns={cols} getRowId={(r) => r.id} initialSort={[{ id: 'score', desc: false }]}
              exportName={`Detractors_${data.week.wholeYear ? `FY_FW1-${data.week.fw}` : `FW${data.week.fw}`}`} maxHeight={680} empty="No detractors match these filters."
              rowClassName={(r) => (r.overdue ? 'bg-surveys-soft/40' : undefined)}
              toolbar={
                <>
                  <Select label="Score band" value={band} onChange={setBand} options={[{ value: 'all', label: 'All 0–8' }, { value: '0-6', label: '0–6' }, { value: '7-8', label: '7–8' }]} />
                  <Select label="Follow-up" value={fu} onChange={setFu} options={[{ value: 'all', label: 'All' }, { value: 'Documented', label: 'Documented' }, { value: 'Email only', label: 'Email only' }, { value: 'Missing', label: 'Missing' }]} />
                  <Select label="Root cause" value={theme} onChange={setTheme} options={[{ value: 'all', label: 'All themes' }, ...v.mix.map((m) => ({ value: m.theme, label: `${label(m.theme)} (${m.count})` }))]} />
                </>
              }
            />
          </Card>

          {data.ds.followups.length > 0 && (
            <Card title="Not on the Tracker's Detractors tab yet" actions={
              <div className="flex items-end gap-2">
                <Select label="Surveys from" value={logRange} onChange={setLogRange} options={[
                  { value: 'week', label: `FW${data.week.fw}` },
                  { value: '4w', label: `FW${Math.max(1, data.week.fw - 3)}–FW${data.week.fw}` },
                  { value: 'since', label: v.first ? `Since ${monthDay(v.first)} (first logged)` : 'All loaded' },
                ]} />
                {!presentation && v.unlogged.length > 0 && (
                  <Button variant="secondary" onClick={async () => {
                    const originals = await db.originals.bulkGet(v.unlogged.map((x) => [x.id, 'comment'] as [string, string]));
                    const byId = new Map(originals.filter((o): o is NonNullable<typeof o> => !!o).map((o) => [o.recordId, o.text]));
                    await copyText(trackerPasteRows(v.unlogged, (x) => byId.get(x.id) ?? x.comment));
                    setPasteCopied(v.unlogged.length); setTimeout(() => setPasteCopied(null), 2500);
                  }}>{pasteCopied !== null ? `Copied ${pasteCopied} row${pasteCopied === 1 ? '' : 's'}` : 'Copy rows for the Tracker'}</Button>
                )}
              </div>
            }>
              {v.unlogged.length === 0 ? <p className="text-sm text-muted">Every 0–8 survey in this range has a row on the Tracker's Detractors tab.</p> : (
                <>
                  <p className="mb-2 text-sm"><strong className="text-surveys">{v.unlogged.length}</strong> detractor{v.unlogged.length === 1 ? '' : 's'} (0–8) in the loaded surveys have no row on the Detractors tab.</p>
                  <ul className="max-h-60 space-y-1 overflow-auto text-sm tnum">
                    {v.unlogged.map((x) => (
                      <li key={x.id} className="flex flex-wrap items-center gap-x-3">
                        <span className="whitespace-nowrap">{monthDay(x.date)}</span><span className="font-medium">{lbl(x.storeNo)}</span>
                        <span>score <strong className={cx(x.ltr !== null && x.ltr <= 6 && 'text-surveys')}>{x.ltr}</strong></span>
                        <span className="text-muted">Survey {x.id}</span>
                      </li>
                    ))}
                  </ul>
                  {!presentation && <p className="mt-2 text-xs text-muted">The copied rows follow the Detractors tab's first five columns (LL, Store, Score, Comment, Survey ID), with the customer's exact comment. Click column A of the first empty row on the Detractors tab and paste; the other columns fill in from formulas.</p>}
                </>
              )}
            </Card>
          )}

          <Card title="Closed-loop tracker" actions={!presentation && (
            <Button variant="secondary" onClick={async () => { await copyText(closedLoopText(v.rows, lbl)); setCopied(true); setTimeout(() => setCopied(false), 1800); }}>{copied ? 'Copied' : 'Copy list for stores'}</Button>
          )}>
            {v.rows.filter((r) => r.overdue).length === 0 ? <p className="text-sm text-muted">Every FW{data.week.fw} detractor has documented SM contact.</p> : (
              <>
                <p className="mb-2 text-sm"><strong className="text-surveys">{v.rows.filter((r) => r.overdue).length}</strong> detractor(s) have no documented SM contact and are past their Follow-up Due date (survey date + 2 business days unless the tracker sets another).</p>
                <ul className="space-y-1 text-sm tnum">
                  {v.rows.filter((r) => r.overdue).map((r) => (
                    <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      {!presentation && emailButton(r.id)}
                      <span className="font-medium">{lbl(r.storeNo)}</span><span className="text-muted">{r.region} › {r.district}</span>
                      <span>Survey {r.id} · {monthDay(r.date)} · score {r.score}</span>
                      <span className={cx('rounded-full px-2 text-[11px] font-medium', STATUS_CLS[r.followUp])}>{r.followUp}</span>
                      <span className="text-muted">{r.daysSince} days</span>
                    </li>
                  ))}
                </ul>
                <p className="mt-2 text-xs text-muted">The copied list includes store, survey ID, date, score and status only, with no comments or names.</p>
              </>
            )}
          </Card>
        </div>
      </PageGate>
      {emailSurvey && !presentation && (
        <SmEmailDrawer survey={emailSurvey} ds={data.ds} rootCause={emailRow?.rootCause ?? null} edits={emailEdits.get(emailSurvey.id) ?? {}} template={template} onClose={() => setEmailFor(null)} />
      )}
    </>
  );
}
