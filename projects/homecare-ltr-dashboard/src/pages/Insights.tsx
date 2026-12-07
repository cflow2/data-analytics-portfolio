import { useMemo, useState } from 'react';
import type { EChartsOption } from 'echarts';
import { useWeekData } from '@/data/useWeekData';
import { SCREENS } from '@/screens';
import { surveyDivision } from '@/analytics/ltr';
import { weekToDate } from '@/analytics/weekToDate';
import {
  apptWbrLines, appointmentSignals, buildInsights, ownerBrief, ownerMatches, wbrLines, wbrText, weekOutlook,
  type ApptSignals, type Insights as InsightsData, type SplitSignal, type Lukewarm, type OwnerInsight, type Reason, type WeekOutlook,
} from '@/analytics/insights';
import { storeLabel } from '@/domain/geo';
import { themeName } from '@/domain/taxonomy';
import { addDays, monthDay } from '@/lib/dates';
import { copyText } from '@/data/export';
import { useSettings } from '@/state/settings';
import { useUi } from '@/state/ui';
import { Chart, useBaseOption } from '@/components/charts/Chart';
import { useChartTokens, type ChartTokens } from '@/components/charts/tokens';
import { PageGate } from '@/components/ui/PageGate';
import { Button, Card, PageHeader, cx } from '@/components/ui/primitives';
import { RedactedText } from '@/components/data/RedactedText';
import { memberRequests } from '@/analytics/memberRequests';
import { emergingTopics } from '@/analytics/emerging';
import { EmergingTopicsCard, MemberRequestsCard } from '@/components/insights/RequestsAndEmerging';

const DIV = (d: string) => d.charAt(0) + d.slice(1).toLowerCase();
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function Insights() {
  const sc = SCREENS.find((x) => x.path === '/insights')!;
  const { data, loading, error } = useWeekData();
  const fyStart = useSettings((s) => s.fyStart);
  const presentation = useUi((s) => s.presentation);
  const [copied, setCopied] = useState(false);

  const v = useMemo(() => {
    if (!data) return null;
    const ins = buildInsights(data.ltr, data.week.fw, (s) => surveyDivision(s), data.ds.tags);
    const wtd = weekToDate(data.ltr, data.benchmark, fyStart);
    const outlook = wtd && wtd.inProgress ? weekOutlook(data.ltr, wtd.fw, wtd.through, data.benchmark, fyStart) : null;
    // members who may still have something broken: Field Support mentions in the last 14 days, any score
    const latest = data.ltr.reduce((m, s) => (s.date > m ? s.date : m), '');
    const callbacks = data.ltr.filter((s) => s.date >= addDays(latest || '2000-01-01', -13) && s.comment.trim() && ownerMatches(s.comment).includes('field'))
      .sort((a, b) => b.date.localeCompare(a.date));
    // appointment file: same stores as the filtered surveys when a geography filter is on
    const stores = data.geoFiltered ? new Set(data.ltr.map((s) => s.storeNo)) : null;
    const appts = [...data.ds.appointments.values()].filter((a) => !stores || (a.storeNo && stores.has(a.storeNo)));
    const sig = appointmentSignals(data.ltr, appts, data.ds.surveys);
    const fy = data.ltr.filter((s) => s.fw >= 1 && s.fw <= data.week.fw);
    const requests = memberRequests(fy, data.week.fw, data.ds.tags);
    const emerging = emergingTopics(data.ltr.filter((s) => s.fw <= data.week.fw), data.ds.tags, data.week.fw);
    return { ins, outlook, callbacks, sig, requests, emerging, wbr: [...wbrLines(ins, outlook, data.benchmark), ...apptWbrLines(sig)] };
  }, [data, fyStart]);

  if (!data || !v) return <><PageHeader title={sc.title} subtitle={sc.subtitle} /><PageGate screen={sc} loading={loading} error={error} empty={false}>{null}</PageGate></>;
  const { ins, outlook, callbacks, wbr, sig, requests, emerging } = v;
  const lbl = (no: string) => storeLabel(no, data.ds.stores);

  return (
    <>
      <PageHeader title={sc.title} subtitle={sc.subtitle} actions={!presentation && ins.base.n > 0 && (
        <Button variant="primary" onClick={async () => { await copyText(wbrText(wbr, ins.window)); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>
          {copied ? 'Copied' : 'Copy for WBR'}
        </Button>
      )} />
      <PageGate screen={sc} loading={false} error={null} empty={ins.base.n === 0} emptyTitle="No Tracker surveys loaded">
        <div className="space-y-3">
          <p className="text-sm text-muted">
            FW{ins.window.fromFw}–FW{ins.window.toFw}: {ins.base.n.toLocaleString('en-US')} surveys, LTR {ins.base.ltr.toFixed(1)}%, {ins.base.commented.toLocaleString('en-US')} with a comment.
            Each insight appears only when the data supports it, and each is tagged with the WBR section it belongs in. <strong>Copy for WBR</strong> drafts one line of LTR evidence per section.
          </p>

          <div className="grid grid-cols-3 gap-3">
            {outlook ? <OutlookCard o={outlook} benchmark={data.benchmark} /> : (
              <Card title="This week’s outlook"><p className="text-sm text-muted">No week in progress (or not enough history) to forecast.</p></Card>
            )}
            <PointsChart ins={ins} className="col-span-2" />
          </div>

          {ins.lukewarm && <LukewarmCard l={ins.lukewarm} base={ins.base.ltr} benchmark={data.benchmark} />}

          <div className="grid grid-cols-2 gap-3">
            <FrictionCard ins={ins} />
            <ConcentrationCard ins={ins} />
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2"><MemberRequestsCard rows={requests} fromFw={1} toFw={data.week.fw} lbl={lbl} /></div>
            <EmergingTopicsCard topics={emerging} fw={data.week.fw} lbl={lbl} />
          </div>

          <h2 className="pt-1 font-display text-base font-semibold">For other teams, by WBR section</h2>
          {ins.owners.length === 0 ? <p className="text-sm text-muted">No team-level signal is strong enough yet.</p> : (
            <div className="grid grid-cols-2 gap-3">
              {ins.owners.map((o) => <OwnerCard key={o.def.id} o={o} base={ins.base.ltr} copyBrief={presentation ? null : () => copyText(ownerBrief(o, ins.base, ins.window, lbl))} lbl={lbl} />)}
            </div>
          )}

          {(ins.scopeReasons.length > 0 || ins.fieldReasons.length > 0) && (
            <div className="grid grid-cols-2 gap-3">
              {ins.scopeReasons.length > 0 && <ReasonChart title="What the plan didn’t cover" wbr="Pilots & Contact Center (exclusions)" reasons={ins.scopeReasons}
                note="Same categories as the Contact Center’s exclusion calls; roof-routed vents and gas/tankless are what the RotoVent and gas water heater pilots address." />}
              {ins.fieldReasons.length > 0 && <ReasonChart title="What went wrong after the visit" wbr="Field Support" reasons={ins.fieldReasons}
                note="By service, to set beside Field Support’s damage rates and callbacks." />}
            </div>
          )}

          {sig && sig.linked > 0 && <AppointmentSection sig={sig} benchmark={data.benchmark} lbl={lbl} />}

          <div className="grid grid-cols-2 gap-3">
            {ins.weekday ? <WeekdayChart w={ins.weekday} benchmark={data.benchmark} /> : <Card title="Survey day"><p className="text-sm text-muted">No day of the week scores clearly lower (needs 100+ surveys and a 2-standard-error gap).</p></Card>}
            <Card title={`Callbacks for Field Support · last 14 days · ${callbacks.length}`}>
              {callbacks.length === 0 ? <p className="text-sm text-muted">No member described something broken or left wrong after a visit in the last 14 days.</p> : (
                <ul className="max-h-64 space-y-2 overflow-y-auto text-sm" tabIndex={0}>
                  {callbacks.map((s) => (
                    <li key={s.id}>
                      <div className="text-xs text-muted tnum">{monthDay(s.date)} · {lbl(s.storeNo)} · score <span className={cx(s.ltr! <= 8 && 'font-semibold text-surveys')}>{s.ltr}</span></div>
                      <RedactedText recordId={s.id} field="comment" text={s.comment} className="text-xs" />
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-2 text-xs text-muted">Members who may still have something not working at home, whatever they scored.</p>
            </Card>
          </div>
        </div>
      </PageGate>
    </>
  );
}

const WbrChip = ({ section }: { section: string }) => <span className="rounded-full border border-border px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted">WBR · {section}</span>;

/** Probability is one number: a hero figure with the likely finish range drawn against the benchmark. */
function OutlookCard({ o, benchmark }: { o: WeekOutlook; benchmark: number }) {
  const word = o.chance >= 0.8 ? 'Likely' : o.chance >= 0.55 ? 'Leaning yes' : o.chance > 0.45 ? 'Toss-up' : o.chance > 0.2 ? 'Leaning no' : 'Unlikely';
  const lo = Math.min(o.likely[0], benchmark, o.soFar.pct) - 2, hi = Math.max(o.likely[1], benchmark, o.soFar.pct) + 2;
  const x = (v: number) => `${(100 * (v - lo)) / (hi - lo)}%`;
  return (
    <Card title={`Will FW${o.fw} finish at ${benchmark}?`}>
      <p className="flex items-baseline gap-2">
        <span className={cx('font-display text-4xl font-semibold tnum', o.chance < 0.45 && 'text-surveys')}>{Math.round(o.chance * 100)}%</span>
        <span className="text-sm font-medium">{word}</span>
      </p>
      <div className="relative mt-3 h-10" role="img" aria-label={`Likely finish ${o.likely[0].toFixed(1)} to ${o.likely[1].toFixed(1)} percent; benchmark ${benchmark}; so far ${o.soFar.pct.toFixed(1)} percent`}>
        <div className="absolute inset-x-0 top-4 h-2 rounded-full bg-surface-2" />
        <div className="absolute top-4 h-2 rounded-full bg-calls-soft" style={{ left: x(o.likely[0]), width: `calc(${x(o.likely[1])} - ${x(o.likely[0])})` }} />
        <div className="absolute top-2 h-6 w-0.5 bg-ink" style={{ left: x(benchmark) }} />
        <span className="absolute -top-1 -translate-x-1/2 text-[10px] text-muted" style={{ left: x(benchmark) }}>{benchmark}</span>
        <div className="absolute top-[13px] h-3.5 w-3.5 -translate-x-1/2 rounded-full border-2 border-surface bg-calls" style={{ left: x(o.soFar.pct) }} title={`So far ${o.soFar.pct.toFixed(1)}%`} />
        <span className="absolute top-7 -translate-x-1/2 whitespace-nowrap text-[10px] text-muted tnum" style={{ left: x(o.likely[0]) }}>{o.likely[0].toFixed(1)}</span>
        <span className="absolute top-7 -translate-x-1/2 whitespace-nowrap text-[10px] text-muted tnum" style={{ left: x(o.likely[1]) }}>{o.likely[1].toFixed(1)}</span>
      </div>
      <p className="mt-1 text-sm tnum">So far <strong>{o.soFar.pct.toFixed(1)}%</strong> on {o.soFar.n} surveys after {o.days} day{o.days === 1 ? '' : 's'}; ~{o.remaining} more expected. Shaded: likely finish (80%).</p>
      <p className="mt-1 text-xs text-muted">
        {o.budget.left >= 0 ? `Room for ~${o.budget.left} more detractors; a normal finish brings ~${o.budget.expected}.` : `Already ${-o.budget.left} detractors past what the week can hold.`} Backtested on past weeks.
      </p>
    </Card>
  );
}

/** Magnitude by cause: one hue, sorted, direct labels. The 7–8 lever and the combined total sit apart in neutral. */
function PointsChart({ ins, className }: { ins: InsightsData; className?: string }) {
  const t = useChartTokens();
  const base = useBaseOption();
  const rows = [
    ...ins.owners.map((o) => ({ label: o.def.wbr, value: o.points, kind: 'team' as const })),
    ...(ins.owners.length > 1 ? [{ label: 'All team causes (each survey once)', value: ins.teamPoints.points, kind: 'total' as const }] : []),
    ...(ins.lukewarm ? [{ label: 'Lukewarm 7–8s', value: ins.lukewarm.points, kind: 'lever' as const }] : []),
  ].sort((a, b) => (a.kind === b.kind ? a.value - b.value : a.kind === 'team' ? -1 : b.kind === 'team' ? 1 : a.kind === 'total' ? -1 : 1));
  const color = (k: string) => (k === 'team' ? t.calls : k === 'lever' ? t.surveys : t.neutral);
  const option: EChartsOption = base({
    grid: { left: 240, right: 56, top: 6, bottom: 6 },
    tooltip: { trigger: 'item', formatter: (p) => { const r = rows[(p as { dataIndex: number }).dataIndex]; return `${r.label}: +${r.value.toFixed(2)} LTR points if these members had scored 9–10`; } },
    xAxis: { type: 'value', show: false, max: Math.max(1, ...rows.map((r) => r.value)) * 1.15 },
    yAxis: { type: 'category', data: rows.map((r) => r.label), axisTick: { show: false }, axisLine: { lineStyle: { color: t.border } }, axisLabel: { color: t.ink, width: 230, overflow: 'truncate' } },
    series: [{
      type: 'bar', barWidth: '58%', barCategoryGap: '30%',
      data: rows.map((r) => ({ value: Math.round(r.value * 100) / 100, itemStyle: { color: color(r.kind), borderRadius: [0, 4, 4, 0] } })),
      label: { show: true, position: 'right', color: t.ink, formatter: (p) => `+${Number(p.value).toFixed(1)}` },
    }],
  });
  return (
    <Chart className={className} title={`LTR points at stake · FYTD ${ins.base.ltr.toFixed(1)}%`} height={Math.max(150, rows.length * 30 + 16)} option={option}
      ariaLabel={`LTR points at stake: ${rows.map((r) => `${r.label} ${r.value.toFixed(1)}`).join(', ')}`}
      table={{ columns: ['Cause', 'LTR points'], rows: [...rows].reverse().map((r) => [r.label, Math.round(r.value * 100) / 100]) }}
      actions={<span className="text-[11px] text-muted">blue: team causes · orange: 7–8s · grey: combined</span>} />
  );
}

/** 7–8s: hero numbers plus one composition bar (silent / praised / complained). */
function LukewarmCard({ l, base, benchmark }: { l: Lukewarm; base: number; benchmark: number }) {
  const complained = Math.max(0, l.n - l.noComment - l.praise);
  const seg = [
    { label: 'Said nothing', n: l.noComment, cls: 'bg-neutral' },
    { label: 'Praised the visit', n: l.praise, cls: 'bg-calls' },
    { label: 'Raised a problem', n: complained, cls: 'bg-surveys-bar' },
  ];
  return (
    <Card title="The biggest lever: lukewarm 7s and 8s" actions={<WbrChip section="LTR" />}>
      <div className="grid grid-cols-4 gap-3 text-sm tnum max-sm:grid-cols-2">
        <div><div className="text-xs text-muted">Scored 7–8</div><div className="font-display text-2xl font-semibold">{l.n}</div><div className="text-xs text-muted">{l.shareOfDetractors.toFixed(0)}% of all detractors</div></div>
        <div><div className="text-xs text-muted">LTR points at stake</div><div className="font-display text-2xl font-semibold">+{l.points.toFixed(1)}</div><div className="text-xs text-muted">{base.toFixed(1)}% → {(base + l.points).toFixed(1)}% if they were 9s</div></div>
        <div><div className="text-xs text-muted">Per week lately</div><div className="font-display text-2xl font-semibold">~{l.perWeek.toFixed(0)}</div><div className="text-xs text-muted">of ~{l.weeklyN.toFixed(0)} surveys</div></div>
        <div><div className="text-xs text-muted">Two a week</div><div className="font-display text-2xl font-semibold">+{l.twoAWeek.toFixed(1)}</div><div className="text-xs text-muted">points if 2 a week became 9s</div></div>
      </div>
      <div className="mt-3">
        <div className="flex h-3 gap-0.5 overflow-hidden rounded" role="img" aria-label={seg.map((s) => `${s.label} ${s.n}`).join(', ')}>
          {seg.filter((s) => s.n > 0).map((s) => <div key={s.label} className={s.cls} style={{ width: `${(100 * s.n) / l.n}%` }} title={`${s.label}: ${s.n}`} />)}
        </div>
        <ul className="mt-1 flex flex-wrap gap-x-4 text-xs text-muted tnum">
          {seg.map((s) => <li key={s.label} className="flex items-center gap-1"><span className={cx('inline-block h-2 w-2 rounded-sm', s.cls)} />{s.label} {s.n}</li>)}
        </ul>
      </div>
      <p className="mt-2 text-sm">
        {l.shareOfDetractors >= 50 ? <>The gap to {benchmark} is mostly lukewarm members, not angry ones.</> : <>Lukewarm members are {l.shareOfDetractors.toFixed(0)}% of the gap to {benchmark}.</>}
        {(l.noComment + l.praise) / l.n >= 0.3 && <> {Math.round((100 * (l.noComment + l.praise)) / l.n)}% of them said nothing or praised the visit, then stopped short of a 9.</>}
        {l.reasons.length > 0 && <> When they did complain, it was mostly {l.reasons.map((r) => `${themeName(r.theme).toLowerCase()} (${r.count})`).join(', ')}.</>}
        {' '}Close-of-visit habits move this group: a recap of what was done, what’s next and when, and how to reach the store.
      </p>
    </Card>
  );
}

function FrictionCard({ ins }: { ins: InsightsData }) {
  const rows = ins.owners.filter((o) => o.promoters > 0).sort((a, b) => b.promoters - a.promoters);
  const max = Math.max(1, ...rows.map((o) => o.promoters));
  return (
    <Card title="Friction hidden in 9s and 10s">
      <p className="text-sm"><strong className="font-display text-2xl tnum">{ins.absorbed.total}</strong> members scored 9–10 but still described a problem. The associate saved the score; the problem shows up here before it costs LTR.</p>
      {rows.length > 0 && (
        <ul className="mt-2 space-y-1 text-xs tnum" aria-label="Promoters describing a problem, by team">
          {rows.map((o) => (
            <li key={o.def.id} className="grid grid-cols-[minmax(0,12rem)_1fr_2rem] items-center gap-2">
              <span className="truncate" title={o.def.wbr}>{o.def.wbr}</span>
              <span className="h-2 rounded-r bg-calls" style={{ width: `${(100 * o.promoters) / max}%` }} />
              <span className="text-right">{o.promoters}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function ConcentrationCard({ ins }: { ins: InsightsData }) {
  const c = ins.concentration;
  if (!c) return <Card title="Where detractors come from"><p className="text-sm text-muted">Not enough weeks yet.</p></Card>;
  const max = Math.max(c.flaggedRate, c.otherRate) * 1.15;
  const bar = (label: string, v: number, cls: string) => (
    <li className="grid grid-cols-[minmax(0,13rem)_1fr_3rem] items-center gap-2">
      <span>{label}</span><span className={cx('h-3 rounded-r', cls)} style={{ width: `${(100 * v) / max}%` }} /><span className="text-right">{v.toFixed(1)}%</span>
    </li>
  );
  return (
    <Card title="Where detractors come from" actions={<WbrChip section="Regional performance" />}>
      <ul className="space-y-1.5 text-xs tnum" aria-label="Detractor rate over the next 4 weeks">
        {bar('Stores with a recent detractor', c.flaggedRate, 'bg-surveys-bar')}
        {bar('All other stores', c.otherRate, 'bg-neutral')}
      </ul>
      <p className="mt-2 text-sm">
        {c.systemic
          ? <>Nearly the same rate: detractors are <strong>program-wide, not a few problem stores</strong>. The fixes sit with the program owners below more than with store coaching.</>
          : <>Stores with a recent detractor run {c.lift.toFixed(1)}× the rate: <strong>repeat stores</strong>, so store-level follow-up pays off.</>}
      </p>
    </Card>
  );
}

/** Tiny trend line: mentions per 100 comments, last 12 weeks. No axes; the latest point is marked. */
function Sparkline({ points, t }: { points: { fw: number; rate: number }[]; t: ChartTokens }) {
  if (points.length < 2) return null;
  const w = 132, h = 30, max = Math.max(0.5, ...points.map((p) => p.rate));
  const xy = points.map((p, i) => [(i / (points.length - 1)) * (w - 6) + 3, h - 3 - (p.rate / max) * (h - 6)] as const);
  const last = xy[xy.length - 1];
  return (
    <svg width={w} height={h} role="img" aria-label={`Mentions per 100 comments, FW${points[0].fw}–FW${points[points.length - 1].fw}: ${points.map((p) => p.rate.toFixed(1)).join(', ')}`}>
      <polyline points={xy.map((p) => p.join(',')).join(' ')} fill="none" stroke={t.calls} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={last[0]} cy={last[1]} r={3.5} fill={t.calls} stroke={t.surface} strokeWidth={2} />
    </svg>
  );
}

function OwnerCard({ o, base, copyBrief, lbl }: { o: OwnerInsight; base: number; copyBrief: (() => Promise<boolean>) | null; lbl: (no: string) => string }) {
  const [copied, setCopied] = useState(false);
  const t = useChartTokens();
  return (
    <Card title={o.def.owner} actions={<>
      <WbrChip section={o.def.wbr} />
      {copyBrief && <Button className="h-7 px-2 text-xs" onClick={async () => { await copyBrief(); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>{copied ? 'Copied' : 'Copy brief'}</Button>}
    </>}>
      <p className="text-sm text-muted">{o.def.what}</p>
      <div className="mt-2 grid grid-cols-4 gap-2 text-sm tnum max-sm:grid-cols-2">
        <div><div className="text-xs text-muted">Members</div><div className="font-display text-xl font-semibold">{o.mentions}</div><div className="text-xs text-muted">{o.detractors} at 0–8 · {o.promoters} at 9–10</div></div>
        <div><div className="text-xs text-muted">Their LTR</div><div className={cx('font-display text-xl font-semibold', o.ltr < base && 'text-surveys')}>{o.ltr.toFixed(0)}%</div><div className="text-xs text-muted">all members {base.toFixed(1)}%</div></div>
        <div><div className="text-xs text-muted">LTR points at stake</div><div className="font-display text-xl font-semibold">+{o.points.toFixed(1)}</div><div className="text-xs text-muted">{o.shareOfDetractors.toFixed(0)}% of every 0–8</div></div>
        <div><div className="text-xs text-muted">Last 12 weeks</div><Sparkline points={o.trend} t={t} /><div className="text-xs text-muted">per 100 comments</div></div>
      </div>
      <ul className="mt-2 flex flex-wrap gap-1 text-[11px]">
        {o.evidence.includes('rising') && <li className="rounded-full bg-surveys-soft px-2 py-0.5 font-medium text-surveys">{o.before === 0 ? `New: ${o.recent.toFixed(1)} per 100 comments in the last 4 weeks` : `Rising: ${o.recent.toFixed(1)} per 100 comments, last 4 weeks vs ${o.before.toFixed(1)}`}</li>}
        {o.hotspot && <li className="rounded-full bg-watch px-2 py-0.5 font-medium text-watch-ink">Most in {DIV(o.hotspot.division)}: {o.hotspot.rate.toFixed(1)} vs {o.hotspot.others.toFixed(1)} per 100 comments</li>}
        {o.promoters >= 5 && <li className="rounded-full bg-calls-soft px-2 py-0.5 font-medium text-calls">{o.promoters} promoters flagged it: early warning</li>}
      </ul>
      <p className="mt-2 text-sm"><strong>For them:</strong> {o.def.action}</p>
      <ul className="mt-2 space-y-1.5">
        {o.examples.slice(0, 2).map((s) => (
          <li key={s.id} className="border-l-2 border-border pl-2">
            <div className="text-[11px] text-muted tnum">score {s.ltr} · {lbl(s.storeNo)} · FW{s.fw}</div>
            <RedactedText recordId={s.id} field="comment" text={s.comment} className="text-xs" />
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** Reasons as stacked horizontal bars: 0–8 (orange) and 9–10 (blue), legend + direct totals. */
function ReasonChart({ title, wbr, reasons, note }: { title: string; wbr: string; reasons: Reason[]; note: string }) {
  const t = useChartTokens();
  const base = useBaseOption();
  const rows = [...reasons].reverse();
  const option: EChartsOption = base({
    grid: { left: 200, right: 40, top: 30, bottom: 6 },
    legend: { top: 0, left: 200, itemWidth: 10, itemHeight: 10, textStyle: { color: t.ink }, data: ['Scored 0–8', 'Scored 9–10'] },
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
    xAxis: { type: 'value', show: false },
    yAxis: { type: 'category', data: rows.map((r) => r.label), axisTick: { show: false }, axisLine: { lineStyle: { color: t.border } }, axisLabel: { color: t.ink, width: 190, overflow: 'truncate' } },
    series: [
      { name: 'Scored 0–8', type: 'bar', stack: 'r', barWidth: '58%', data: rows.map((r) => r.detractors), itemStyle: { color: t.surveys, borderColor: t.surface, borderWidth: 1 } },
      { name: 'Scored 9–10', type: 'bar', stack: 'r', data: rows.map((r) => r.promoters), itemStyle: { color: t.calls, borderColor: t.surface, borderWidth: 1, borderRadius: [0, 4, 4, 0] },
        label: { show: true, position: 'right', color: t.ink, formatter: (p) => String(rows[(p as { dataIndex: number }).dataIndex].total) } },
    ],
  });
  return (
    <div className="flex flex-col gap-1">
      <Chart title={title} height={Math.max(150, rows.length * 30 + 40)} option={option} actions={<WbrChip section={wbr} />}
        ariaLabel={`${title}: ${reasons.map((r) => `${r.label} ${r.total} (${r.detractors} scored 0 to 8)`).join(', ')}`}
        table={{ columns: ['Reason', 'Scored 0–8', 'Scored 9–10', 'Total'], rows: reasons.map((r) => [r.label, r.detractors, r.promoters, r.total]) }} />
      <p className="px-1 text-xs text-muted">{note}</p>
    </div>
  );
}

/** LTR by the day the survey was answered; days under the benchmark in the alert color, with the benchmark line. */
function WeekdayChart({ w, benchmark }: { w: NonNullable<InsightsData['weekday']>; benchmark: number }) {
  const t = useChartTokens();
  const base = useBaseOption();
  const vals = w.days.map((d) => (d.n ? Math.round(d.ltr * 10) / 10 : null));
  const lo = Math.floor((Math.min(benchmark, ...vals.filter((x): x is number => x !== null)) - 3) / 5) * 5;
  const option: EChartsOption = base({
    grid: { left: 40, right: 30, top: 18, bottom: 24 },
    tooltip: { trigger: 'item', formatter: (p) => { const d = w.days[(p as { dataIndex: number }).dataIndex]; return `${DAYS[d.day]}: ${d.ltr.toFixed(1)}% on ${d.n} surveys`; } },
    xAxis: { type: 'category', data: DAYS, axisTick: { show: false }, axisLine: { lineStyle: { color: t.border } }, axisLabel: { color: t.ink } },
    yAxis: { type: 'value', min: lo, max: 100, interval: 5, splitLine: { lineStyle: { color: t.grid } }, axisLabel: { color: t.muted, formatter: '{value}%' } },
    series: [{
      type: 'bar', barWidth: '55%',
      data: w.days.map((d) => ({ value: d.n ? Math.round(d.ltr * 10) / 10 : null, itemStyle: { color: d.n && d.ltr < benchmark ? t.alert : t.calls, borderRadius: [4, 4, 0, 0] } })),
      label: { show: true, position: 'top', color: t.ink, fontSize: 11, formatter: (p) => (p.value === null ? '' : `${Math.round(Number(p.value))}`) },
      markLine: { symbol: 'none', silent: true, data: [{ yAxis: benchmark }], lineStyle: { color: t.ink, type: 'dashed', width: 1 }, label: { formatter: `${benchmark}`, color: t.muted } },
    }],
  });
  return (
    <div className="flex flex-col gap-1">
      <Chart title={`LTR by the day the survey was answered`} height={200} option={option} actions={<WbrChip section="Capacity & scheduling" />}
        ariaLabel={`LTR by survey day: ${w.days.map((d) => `${DAYS[d.day]} ${d.ltr.toFixed(0)} percent`).join(', ')}`}
        table={{ columns: ['Day', 'LTR %', 'Surveys'], rows: w.days.map((d) => [DAYS[d.day], Math.round(d.ltr * 10) / 10, d.n]) }} />
      <p className="px-1 text-xs text-muted">
        <strong className="text-ink">{w.low.label}: {w.low.ltr.toFixed(1)}%</strong> vs {w.low.rest.toFixed(1)}% on other days ({w.low.n} surveys, {w.low.z.toFixed(1)} standard errors).
        {/sunday|monday/i.test(w.low.label) ? ' Surveys follow the visit, so these are likely weekend visits: worth weighing before expanding Sunday/Monday availability.' : ' Worth checking what differs about visits behind that day’s surveys.'} Red: below {benchmark}.
      </p>
    </div>
  );
}

/** Two groups' LTR as bars against the benchmark, with the evidence strength. */
function SplitBars({ sig, benchmark }: { sig: SplitSignal; benchmark: number }) {
  const lo = Math.max(0, Math.min(sig.a.ltr, sig.b.ltr, benchmark) - 10);
  const w = (v: number) => `${(100 * (v - lo)) / (100 - lo)}%`;
  return (
    <div className="space-y-1.5 text-xs tnum" role="img" aria-label={`${sig.a.label} ${sig.a.ltr.toFixed(1)} percent on ${sig.a.n} surveys; ${sig.b.label} ${sig.b.ltr.toFixed(1)} percent on ${sig.b.n}`}>
      {[sig.a, sig.b].map((g, i) => (
        <div key={g.label} className="grid grid-cols-[minmax(0,8.5rem)_1fr_3.2rem] items-center gap-2">
          <span>{g.label} <span className="text-muted">n={g.n}</span></span>
          <span className="relative h-3"><span className={cx('absolute inset-y-0 left-0 rounded-r', i === 0 ? 'bg-surveys-bar' : 'bg-calls')} style={{ width: w(g.ltr) }} />
            <span className="absolute -top-0.5 h-4 w-px bg-ink" style={{ left: w(benchmark) }} title={`${benchmark}`} /></span>
          <span className="text-right font-semibold">{g.ltr.toFixed(1)}%</span>
        </div>
      ))}
      <p className="text-muted">Line: {benchmark}. {sig.strength === 'strong' ? `${sig.z.toFixed(1)} standard errors: not chance.` : `${sig.z.toFixed(1)} standard errors: an early signal; it firms up as more weeks load.`}</p>
    </div>
  );
}

const DAYS_FULL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** What the appointment-level export adds: signals known before the survey arrives. */
function AppointmentSection({ sig, benchmark, lbl }: { sig: ApptSignals; benchmark: number; lbl: (no: string) => string }) {
  const days = sig.byDay.filter((d) => d.n >= 20);
  return (
    <>
      <h2 className="pt-1 font-display text-base font-semibold">From the appointment file <span className="text-sm font-normal text-muted">· {sig.linked.toLocaleString('en-US')} surveys linked to their visit</span></h2>
      <div className="grid grid-cols-3 gap-3">
        <Card title="Follow-up-needed visits: the early warning" actions={<WbrChip section="Field Support" />}>
          {sig.followUp ? <SplitBars sig={sig.followUp} benchmark={benchmark} /> : <p className="text-sm text-muted">No clear gap yet between visits closed with follow-up needed and the rest.</p>}
          <p className="mt-2 text-sm"><strong className="tnum">{sig.callFirst.length}</strong> visit{sig.callFirst.length === 1 ? ' was' : 's were'} closed with follow-up needed in the last 7 days and {sig.callFirst.length === 1 ? 'has' : 'have'} no survey yet. Calling these first reaches members before they score.</p>
          {sig.callFirst.length > 0 && (
            <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto text-xs tnum" tabIndex={0} aria-label="Follow-up-needed visits without a survey">
              {sig.callFirst.slice(0, 40).map((a) => <li key={a.id}>{a.date ? monthDay(a.date) : '—'} · {a.storeNo ? lbl(a.storeNo) : '—'}{a.associate ? ` · ${a.associate}` : ''}{a.jobId ? ` · ${a.jobId}` : ''}</li>)}
            </ul>
          )}
        </Card>
        <Card title="Visits with few services score lower" actions={<WbrChip section="Pilots & Contact Center (exclusions)" />}>
          {sig.services ? <SplitBars sig={sig.services} benchmark={benchmark} /> : <p className="text-sm text-muted">No clear gap yet by number of services on the visit.</p>}
          <p className="mt-2 text-sm">Members whose home can use only one or two of the services are the lukewarm ones; the plan-scope comments say the same in their own words.</p>
        </Card>
        <Card title="Auto-cancelled appointments" actions={<WbrChip section="Technology & Contact Center" />}>
          {sig.autoCancel ? (
            <>
              <p className="font-display text-3xl font-semibold tnum">{sig.autoCancel.auto}<span className="text-base font-normal text-muted"> of {sig.autoCancel.cancelled} cancellations</span></p>
              <div className="mt-2 flex h-3 gap-0.5 overflow-hidden rounded" role="img" aria-label={`${sig.autoCancel.auto} auto-cancelled of ${sig.autoCancel.cancelled} cancellations`}>
                <div className="bg-surveys-bar" style={{ width: `${(100 * sig.autoCancel.auto) / sig.autoCancel.cancelled}%` }} />
                <div className="flex-1 bg-neutral" />
              </div>
              <p className="mt-2 text-sm">were cancelled by the system, and <strong>{sig.autoCancel.autoUnconfirmed}</strong> of those were never confirmed by the member. A confirmation the member can answer (2-way text) targets this directly.</p>
            </>
          ) : <p className="text-sm text-muted">Fewer than 10 system auto-cancellations in the file.</p>}
        </Card>
      </div>
      {days.length >= 3 && (
        <p className="text-sm">
          <strong>By the day of the visit:</strong>{' '}
          {days.map((d, i) => <span key={d.day} className={cx('tnum', d.ltr < benchmark && 'font-semibold text-surveys')}>{i ? ' · ' : ''}{DAYS_FULL[d.day]} {d.ltr.toFixed(1)}% (n={d.n})</span>)}.
          <span className="text-muted"> Visits run Tuesday–Saturday; surveys answered Sunday/Monday come from Friday and Saturday visits.</span>
        </p>
      )}
    </>
  );
}
