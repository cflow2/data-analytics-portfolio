import { useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import type { EChartsOption } from 'echarts';
import { SCREENS } from '@/screens';
import { useWeekData } from '@/data/useWeekData';
import { useSettings } from '@/state/settings';
import { useFilters } from '@/state/filters';
import { useAsk } from '@/state/ask';
import { answer, SUGGESTIONS, type Answer } from '@/ask/ask';
import { themeName } from '@/domain/taxonomy';
import { top2Box } from '@/lib/ltr';
import { geoParts } from '@/analytics/ltr';
import { pointsLabel } from '@/analytics/pointsLost';
import {
  closeTheLoop, drivers, headline, weeklyTop2, inWeeks, journey, ltrOf, period, quotes, regions, weekAlerts, whatMoved, withTheme,
  type DriverPoint, type HubRole, type JourneyStep, type Loop, type Moved, type Quote, type RegionRow, type Slice,
} from '@/analytics/hub';
import type { AttributeKey, SurveyRecord } from '@/domain/types';
import { PageGate } from '@/components/ui/PageGate';
import { Drawer } from '@/components/ui/Drawer';
import { FilterBar } from '@/components/layout/FilterBar';
import { Chart, useBaseOption } from '@/components/charts/Chart';
import { useChartTokens } from '@/components/charts/tokens';
import { Sparkline } from '@/components/charts/Sparkline';
import { Button, Segmented, cx } from '@/components/ui/primitives';
import { Icon } from '@/components/ui/Icon';

const WEEKS = 4;
const fmt = (v: number | null, d = 1) => (v === null ? '—' : v.toFixed(d));
const signed = (v: number, d = 1) => `${v > 0 ? '+' : v < 0 ? '−' : '±'}${Math.abs(v).toFixed(d)}`;
const hours = (h: number) => (h < 72 ? `${h}h` : `${Math.round(h / 24)}d`);
const ROLE_KEY = 'hub.role';
const readRole = (): HubRole => { try { const r = localStorage.getItem(ROLE_KEY); return r === 'region' || r === 'market' ? r : 'exec'; } catch { return 'exec'; } };

/** Small gray tag in a card's top-right corner. */
function Tag({ children }: { children: ReactNode }) {
  return <span className="shrink-0 rounded-full bg-surface-2 px-2 py-0.5 text-[11px] font-medium text-muted">{children}</span>;
}

/** A Hub card: the title states the takeaway, the tag says what kind of evidence it is. */
function HubCard({ title, tag, children, className, highlight }: { title: ReactNode; tag: string; children: ReactNode; className?: string; highlight?: boolean }) {
  return (
    <section className={cx('rounded-[14px] border bg-surface p-5', highlight ? 'border-neg' : 'border-border', className)}>
      <header className="mb-4 flex items-start justify-between gap-3">
        <h2 className="font-display text-base font-semibold leading-snug text-ink">{title}</h2>
        <Tag>{tag}</Tag>
      </header>
      {children}
    </section>
  );
}

/** ▲ blue when better, ▼ orange when worse, gray when flat. `invert` for measures where lower is better. */
function Change({ value, unit = 'pts', invert = false, flat = 0.5 }: { value: number | null; unit?: string; invert?: boolean; flat?: number }) {
  if (value === null) return <span className="text-xs text-muted">no prior period</span>;
  const good = invert ? value < 0 : value > 0;
  const isFlat = Math.abs(value) < flat;
  return (
    <span className={cx('text-sm font-medium tnum', isFlat ? 'text-muted' : good ? 'text-pos' : 'text-neg')}>
      {isFlat ? '◆' : value > 0 ? '▲' : '▼'} {signed(value)} {unit}
    </span>
  );
}

export function VocHub() {
  const sc = SCREENS.find((x) => x.path === '/')!;
  const { data, loading, error } = useWeekData();
  const thresholds = useSettings((s) => s.thresholds);
  const [, setFilters] = useFilters();
  const [role, setRoleState] = useState<HubRole>(readRole);
  const setRole = (r: HubRole) => { setRoleState(r); try { localStorage.setItem(ROLE_KEY, r); } catch { /* per-viewer convenience only */ } };
  const [slice, setSlice] = useState<Slice>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const label = (id: string) => (id === 'rest' ? 'Everything else' : pointsLabel(id, (t) => themeName(t, data?.ds.taxonomy)));

  const m = useMemo(() => {
    if (!data) return null;
    const { ds, week, ltr } = data;
    const p = period(week.fw, week.wholeYear ? week.fw : WEEKS);
    const cur = inWeeks(ltr, p.from, p.to), prior = inWeeks(ltr, p.priorFrom, p.priorTo);
    const sl = (xs: SurveyRecord[]) => (slice ? withTheme(xs, ds.tags, slice.id) : xs);
    const curS = sl(cur), priorS = sl(prior);
    // Completed appointments in the same weeks and geography, for a response rate.
    const g = data.geo;
    const appts = ds.subscriptionWeeks.filter((w) => w.fw >= p.from && w.fw <= p.to && (!g.division || w.division?.toUpperCase() === g.division) && (!g.region || w.region === g.region) && (!g.store || w.storeNo === g.store))
      .reduce((a, w) => a + (w.appts || 0), 0);
    const weeks = Array.from({ length: 8 }, (_, i) => week.fw - 7 + i).filter((w) => w >= 1);
    const weekly = (fn: (xs: SurveyRecord[]) => number | null) => weeks.map((w) => fn(sl(ltr.filter((s) => s.fw === w))));
    // Driver scores: per-member answers when loaded (they follow every filter); otherwise Medallia Analytics' weekly
    // scores, which are company-wide, so they're used only with no region/store/theme filter.
    const hasPerMember = cur.some((s) => s.attrs && Object.keys(s.attrs).length);
    const weeklyOk = !hasPerMember && !data.geoFiltered && !slice;
    const aw = weeklyOk ? ds.attributeWeekly : [];
    const t2 = (k: AttributeKey) => (xs: SurveyRecord[], fw?: number) => {
      const t = top2Box(xs.map((s) => s.attrs?.[k]));
      if (t.n >= 5) return t.pct;
      return fw !== undefined ? weeklyTop2(aw, [k], fw, fw).pct : null;
    };
    const weeklyAttr = (k: AttributeKey) => weeks.map((w) => t2(k)(sl(ltr.filter((s) => s.fw === w)), w));
    const moved = whatMoved(cur, prior, ds.tags);
    const drv = drivers(cur);
    return {
      p, cur, curS, priorS, moved, drv, appts, weeks,
      ltrNow: ltrOf(curS), ltrPrior: ltrOf(priorS),
      series: { ltr: weekly((xs) => ltrOf(xs).pct), overall: weeklyAttr('overall'), scheduling: weeklyAttr('scheduling'), n: weekly((xs) => ltrOf(xs).n) },
      attr: (k: AttributeKey) => {
        const now = top2Box(curS.map((s) => s.attrs?.[k])), prior = top2Box(priorS.map((s) => s.attrs?.[k]));
        return now.n ? { now, prior, weekly: false } : { now: weeklyTop2(aw, [k], p.from, p.to), prior: weeklyTop2(aw, [k], p.priorFrom, p.priorTo), weekly: true };
      },
      weeklyDrivers: weeklyOk && aw.length > 0,
      journey: journey(cur, ds.followups, weeklyOk ? { rows: aw, from: p.from, to: p.to } : undefined),
      regions: regions(curS, priorS),
      loop: closeTheLoop(curS, ds.followups, ds.tags, new Date()),
      quotes: quotes(curS, ds.tags, role === 'market' ? 2 : 1),
      alerts: weekAlerts(sl(ltr.filter((s) => s.fw === week.fw)), sl(ltr.filter((s) => s.fw === week.fw - 1)), ds.tags, (t) => themeName(t, ds.taxonomy)),
      headline: headline(moved, drv, (t) => themeName(t, ds.taxonomy)),
    };
  }, [data, slice, role]);

  const where = data?.geoFiltered ? geoParts(data.geo).join(' › ') : 'All regions';
  const pickTheme = (id: string | undefined, name?: string) => {
    if (!id || id === 'rest') return;
    setSlice((cur) => (cur?.id === id ? null : { kind: 'theme', id, label: name ?? label(id) }));
  };
  const pickRegion = (r: string) => setFilters({ region: r });

  return (
    <>
      <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-ink">HomeCare+ Voice of Customer Hub</h1>
          <p className="mt-0.5 text-sm text-muted">
            {m ? (data?.week.wholeYear ? `Fiscal year to date · FW${m.p.from}–FW${m.p.to}` : `Last ${WEEKS} weeks · FW${m.p.from}–FW${m.p.to}`) : `Last ${WEEKS} weeks`} · {where}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Segmented label="View" value={role} onChange={setRole} options={[{ value: 'exec', label: 'Executive' }, { value: 'region', label: 'Region' }, { value: 'market', label: 'Market' }]} />
          <Button icon="filter" onClick={() => setFiltersOpen(true)} aria-haspopup="dialog">Filters{data?.geoFiltered ? ' · on' : ''}</Button>
        </div>
      </header>
      {filtersOpen && (
        <Drawer title="Filters" subtitle="Week, division, region, district, store and associate apply to the whole Hub." onClose={() => setFiltersOpen(false)} width={480}>
          <div className="p-4"><FilterBar /></div>
        </Drawer>
      )}

      <PageGate screen={sc} loading={loading} error={error} empty={!!data && data.ltr.length === 0} emptyTitle="No survey responses loaded">
        {data && m && (
          <div className="space-y-5">
            <AskBar fw={data.week.fw} onAsk={(q) => answer(q, { ds: data.ds, fw: data.week.fw, benchmark: data.benchmark, thresholds, geo: data.geo })} />

            {(slice || data.geoFiltered) && (
              <div className="flex flex-wrap items-center gap-2 text-sm" role="status">
                <span className="text-muted">Showing:</span>
                {slice && <Chip onClear={() => setSlice(null)}>Comments about {slice.label}</Chip>}
                {data.geo.region && <Chip onClear={() => setFilters({ region: null })}>{data.geo.region}</Chip>}
                {data.geoFiltered && !data.geo.region && <Chip onClear={() => setFilters({ division: null, district: null, store: null, associate: null })}>{where}</Chip>}
              </div>
            )}

            <section aria-label="Headline">
              <p className="font-display text-[26px] font-semibold leading-tight tracking-tight text-ink sm:text-3xl">{slice ? `${m.ltrNow.pct === null ? 'No surveys' : `LTR is ${fmt(m.ltrNow.pct)}%`} among members commenting on ${slice.label.toLowerCase()}.` : m.headline}</p>
              {m.alerts.length > 0 && (
                <ul className="mt-3 space-y-1.5">
                  {m.alerts.map((a) => (
                    <li key={a.kind + a.id}>
                      <button type="button" onClick={() => (a.kind === 'region' ? pickRegion(a.id) : pickTheme(a.id))}
                        className={cx('motion w-full rounded-[10px] border px-3 py-2 text-left text-sm', a.direction === 'down' ? 'border-neg bg-neg-soft text-ink' : 'border-pos bg-pos-soft text-ink')}>
                        <strong className={a.direction === 'down' ? 'text-neg' : 'text-pos'}>{a.direction === 'down' ? 'Alert' : 'Lift'} · </strong>{a.text}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <Kpi title="LTR" sub="% of members scoring 9–10" value={m.ltrNow.pct} n={m.ltrNow.n} prior={m.ltrPrior.pct} priorN={m.ltrPrior.n} unit="%" series={m.series.ltr} weeks={m.weeks} />
                <KpiAttr title="Subscription satisfaction" sub="Overall subscription, % 9–10" a={m.attr('overall')} series={m.series.overall} weeks={m.weeks} />
                <KpiAttr title="Ease of scheduling" sub="Effort to book a visit, % 9–10 (higher is easier)" a={m.attr('scheduling')} series={m.series.scheduling} weeks={m.weeks} />
                <ResponsesKpi n={m.ltrNow.n} priorN={m.ltrPrior.n} appts={m.appts} series={m.series.n} weeks={m.weeks} />
              </div>
            </section>

            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              <Waterfall moved={m.moved} label={label} slice={slice} onPick={pickTheme} p={m.p} />
              <Quadrant d={m.drv} slice={slice} onPick={(x) => pickTheme(x.theme)} />
            </div>

            <Journey steps={m.journey} slice={slice} onPick={(s) => pickTheme(s.theme)} />

            <div className={cx('grid grid-cols-1 gap-5', role === 'market' ? 'lg:grid-cols-2 2xl:grid-cols-3' : 'lg:grid-cols-3')}>
              <Regions rows={m.regions} role={role} benchmark={data.benchmark} onPick={pickRegion} selected={data.geo.region} />
              <CloseLoop loop={m.loop} role={role} label={label} onPick={pickTheme} />
              <Quotes quotes={m.quotes} label={label} slice={slice} onPick={pickTheme} />
            </div>
            <p className="text-xs text-muted">
              LTR = members scoring 9–10 ÷ all valid 0–10 scores; 0–8 are detractors. Drivers and journey steps are Medallia questions (% 9–10). Changes compare FW{m.p.from}–FW{m.p.to} with FW{m.p.priorFrom}–FW{m.p.priorTo}. Comments are redacted on import; nothing leaves this computer.
            </p>
          </div>
        )}
      </PageGate>
    </>
  );
}

function Chip({ children, onClear }: { children: ReactNode; onClear: () => void }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-border bg-surface py-0.5 pl-3 pr-1 text-sm">
      {children}
      <button type="button" onClick={onClear} className="rounded-full p-1 text-muted hover:text-ink" aria-label={`Clear ${typeof children === 'string' ? children : 'filter'}`}><Icon name="x" size={12} /></button>
    </span>
  );
}

// ── Ask ─────────────────────────────────────────────────────────────────────────────────────────────
function AskBar({ fw, onAsk }: { fw: number; onAsk: (q: string) => Answer }) {
  const [q, setQ] = useState('');
  const [res, setRes] = useState<{ q: string; a: Answer } | null>(null);
  const add = useAsk((s) => s.add);
  const navigate = useNavigate();
  const go = (question: string) => {
    if (!question.trim()) return;
    const a = onAsk(question);
    setRes({ q: question.trim(), a });
    add({ q: question.trim(), fw, a });
  };
  return (
    <section aria-label="Ask your customers" className="rounded-[14px] border border-border bg-surface p-5">
      <div className="mb-3 flex items-start justify-between gap-3">
        <h2 className="font-display text-base font-semibold">Ask your customers</h2>
        <Tag>Answered on this computer</Tag>
      </div>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); go(q); }}>
        <label className="sr-only" htmlFor="hub-ask">Ask a question about the loaded surveys</label>
        <div className="relative flex-1">
          <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted"><Icon name="ask" size={18} /></span>
          <input id="hub-ask" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Why did LTR drop in R5 last week?"
            className="h-12 w-full rounded-[12px] border border-border bg-bg pl-10 pr-3 text-[15px] outline-none focus:border-pos" />
        </div>
        <Button variant="primary" className="h-12 px-5" type="submit">Ask</Button>
      </form>
      {!res && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {SUGGESTIONS.slice(0, 3).map((s) => <button key={s} type="button" onClick={() => { setQ(s); go(s); }} className="motion rounded-full border border-border px-3 py-1 text-xs text-muted hover:border-pos hover:text-pos">{s}</button>)}
        </div>
      )}
      {res && (
        <article className="mt-3 rounded-[12px] bg-surface-2 p-4" aria-live="polite" aria-label={`Answer to: ${res.q}`}>
          <p className="text-xs font-medium text-muted">{res.q}</p>
          <p className="mt-1 text-[15px] leading-relaxed tnum">{res.a.text.slice(0, 3).join(' ')}</p>
          <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-muted">
            {res.a.dataUsed && <span>Based on {res.a.dataUsed.n}</span>}
            <button type="button" className="font-medium text-pos underline-offset-2 hover:underline" onClick={() => navigate('/ask')}>View the comments and data →</button>
          </div>
        </article>
      )}
    </section>
  );
}

// ── KPIs ────────────────────────────────────────────────────────────────────────────────────────────
function KpiShell({ title, sub, children, tip }: { title: string; sub: string; children: ReactNode; tip: string }) {
  return (
    <div className="rounded-[14px] border border-border bg-surface p-4" title={tip}>
      <div className="text-sm font-medium text-ink">{title}</div>
      <div className="text-xs text-muted">{sub}</div>
      {children}
    </div>
  );
}

function Kpi({ title, sub, value, n, prior, priorN, unit, series, weeks }: { title: string; sub: string; value: number | null; n: number; prior: number | null; priorN: number; unit: string; series: (number | null)[]; weeks: number[] }) {
  return (
    <KpiShell title={title} sub={sub} tip={`${title}: ${fmt(value)}${unit} on ${n} surveys; prior period ${fmt(prior)}${unit} on ${priorN}. Trend: ${weeks.map((w, i) => `FW${w} ${fmt(series[i])}`).join(', ')}.`}>
      <div className="mt-3 flex items-end justify-between gap-2">
        <div>
          <div className="font-display text-4xl font-semibold tracking-tight tnum">{fmt(value)}<span className="text-xl text-muted">{unit}</span></div>
          <Change value={value !== null && prior !== null ? value - prior : null} />
        </div>
        <Sparkline values={series} width={104} height={36} color={value === null || prior === null || Math.abs(value - prior) < 0.5 ? 'var(--c-muted)' : value < prior ? 'var(--c-neg)' : 'var(--c-pos)'} label={`${title} by week`} />
      </div>
    </KpiShell>
  );
}

function KpiAttr({ title, sub, a, series, weeks }: { title: string; sub: string; a: { now: { pct: number | null; n: number }; prior: { pct: number | null; n: number }; weekly: boolean }; series: (number | null)[]; weeks: number[] }) {
  if (a.now.pct === null || a.now.n === 0) {
    return <KpiShell title={title} sub={sub} tip={title}><p className="mt-3 text-sm text-muted">Needs Medallia driver scores: the Analytics export (company-wide), or the driver questions in the Responses export (follows every filter).</p></KpiShell>;
  }
  return <Kpi title={title} sub={a.weekly ? `${sub} · Medallia Analytics, all regions` : sub} value={a.now.pct} n={a.now.n} prior={a.prior.pct} priorN={a.prior.n} unit="%" series={series} weeks={weeks} />;
}

function ResponsesKpi({ n, priorN, appts, series, weeks }: { n: number; priorN: number; appts: number; series: (number | null)[]; weeks: number[] }) {
  const rate = appts ? (100 * n) / appts : null;
  const change = priorN ? (100 * (n - priorN)) / priorN : null;
  return (
    <KpiShell title="Responses" sub={rate === null ? 'Surveys returned' : `${fmt(rate)}% of ${appts.toLocaleString('en-US')} completed visits`}
      tip={`${n} surveys vs ${priorN} in the prior period. By week: ${weeks.map((w, i) => `FW${w} ${series[i] ?? 0}`).join(', ')}.`}>
      <div className="mt-3 flex items-end justify-between gap-2">
        <div>
          <div className="font-display text-4xl font-semibold tracking-tight tnum">{n.toLocaleString('en-US')}</div>
          <Change value={change} unit="%" flat={5} />
        </div>
        <Sparkline values={series} width={104} height={36} color="var(--c-muted)" label="Responses by week" />
      </div>
    </KpiShell>
  );
}

// ── What moved LTR (waterfall) ──────────────────────────────────────────────────────────────────────
function Waterfall({ moved, label, slice, onPick, p }: { moved: Moved; label: (id: string) => string; slice: Slice; onPick: (id: string) => void; p: { from: number; to: number; priorFrom: number; priorTo: number } }) {
  const t = useChartTokens();
  const base = useBaseOption();
  const pos = t.dark ? '#8AA8F5' : '#1F4FD1', neg = t.dark ? '#F08A4B' : '#C2410C', gray = t.dark ? '#8A94A6' : '#6B7280';
  if (moved.start === null || moved.end === null) {
    return <HubCard title="What moved LTR" tag="LTR change"><p className="text-sm text-muted">Needs surveys in both periods.</p></HubCard>;
  }
  const steps = moved.steps.filter((s) => Math.abs(s.delta) >= 0.05);
  const delta = moved.end - moved.start;
  const named = steps.filter((s) => s.theme !== 'rest');
  const top = Math.abs(delta) < 0.05 ? undefined : delta > 0 ? [...named].sort((a, b) => b.delta - a.delta)[0] : [...named].sort((a, b) => a.delta - b.delta)[0];
  const title = !top || (delta > 0 ? top.delta <= 0 : top.delta >= 0) ? 'LTR held steady' : delta > 0 ? `${label(top.theme)} drove the gain` : `${label(top.theme)} cost the most`;
  const cats = [`FW${p.priorFrom}–${p.priorTo}`, ...steps.map((s) => label(s.theme)), `FW${p.from}–${p.to}`];
  let run = moved.start;
  const invisible: number[] = [moved.start > 0 ? 0 : 0], bars: { value: number; itemStyle: { color: string; opacity?: number }; theme?: string }[] = [];
  invisible[0] = 0;
  bars.push({ value: moved.start, itemStyle: { color: gray } });
  for (const s of steps) {
    const lo = Math.min(run, run + s.delta);
    invisible.push(lo);
    bars.push({ value: Math.abs(s.delta), theme: s.theme, itemStyle: { color: s.delta >= 0 ? pos : neg, opacity: slice && slice.id !== s.theme ? 0.35 : 1 } });
    run += s.delta;
  }
  invisible.push(0);
  bars.push({ value: moved.end, itemStyle: { color: gray } });
  const lows = [moved.start, moved.end, ...invisible.slice(1, -1)];
  const min = Math.max(0, Math.floor(Math.min(...lows) - 1));
  const max = Math.min(100, Math.ceil(Math.max(moved.start, moved.end, run) + 1));
  const rows = [[cats[0], null, moved.start, moved.priorN], ...steps.map((s) => [label(s.theme), s.delta, s.cur, s.curCount]), [cats[cats.length - 1], null, moved.end, moved.n]];
  const option: EChartsOption = base({
    grid: { left: 8, right: 56, top: 4, bottom: 24, containLabel: true },
    xAxis: { type: 'value', min, max, axisLabel: { formatter: (v: number) => `${v}%` }, splitLine: { lineStyle: { color: t.grid } } },
    yAxis: { type: 'category', data: cats, inverse: true, axisTick: { show: false }, axisLine: { show: false }, axisLabel: { color: t.ink, width: 150, overflow: 'truncate' } },
    tooltip: {
      trigger: 'item',
      formatter: (x: unknown) => {
        const i = (x as { dataIndex: number }).dataIndex;
        if (i === 0) return `FW${p.priorFrom}–FW${p.priorTo}: <b>${moved.start!.toFixed(1)}%</b> on ${moved.priorN} surveys`;
        if (i === cats.length - 1) return `FW${p.from}–FW${p.to}: <b>${moved.end!.toFixed(1)}%</b> on ${moved.n} surveys`;
        const s = steps[i - 1];
        return `<b>${label(s.theme)}</b>: ${signed(s.delta, 2)} pts of LTR<br/>Detractors: ${s.priorCount} → ${s.curCount}<br/>Points lost: ${s.prior.toFixed(2)} → ${s.cur.toFixed(2)}${s.theme !== 'rest' ? '<br/><i>Click to filter the page</i>' : ''}`;
      },
    },
    series: [
      { type: 'bar', stack: 'w', data: invisible.map((v) => Math.max(v, min)), itemStyle: { color: 'transparent' }, emphasis: { disabled: true }, tooltip: { show: false }, silent: true },
      {
        type: 'bar', stack: 'w', barWidth: 16, data: bars.map((b, i) => (i === 0 || i === bars.length - 1 ? { ...b, value: b.value - min } : b)),
        itemStyle: { borderRadius: 4 }, cursor: 'pointer',
        label: { show: true, position: 'right', color: t.ink, fontSize: 12, formatter: (x: unknown) => { const i = (x as { dataIndex: number }).dataIndex; return i === 0 ? `${moved.start!.toFixed(1)}%` : i === cats.length - 1 ? `${moved.end!.toFixed(1)}%` : signed(steps[i - 1].delta); } },
      },
    ],
  });
  return (
    <HubCard title={title} tag="What moved LTR">
      <p className="-mt-2 mb-2 text-xs text-muted">LTR {moved.start.toFixed(1)}% → {moved.end.toFixed(1)}% ({signed(delta)} pts). Each bar is a comment theme’s share of the change: <span className="font-medium text-pos">blue</span> = fewer detractors, <span className="font-medium text-neg">orange</span> = more.</p>
      <Chart quiet className="!border-0 !p-0" ariaLabel={`What moved LTR from ${moved.start.toFixed(1)}% to ${moved.end.toFixed(1)}%`} option={option} height={Math.max(220, cats.length * 34 + 40)}
        table={{ columns: ['Step', 'Change (pts)', 'Points lost / LTR', 'Detractors / surveys'], rows: rows.map((r) => r.map((c) => (typeof c === 'number' ? Number(c.toFixed(2)) : c))) }}
        onEvents={{ click: (x) => { const i = x.dataIndex; if (x.seriesIndex === 1 && i > 0 && i < cats.length - 1) onPick(steps[i - 1].theme); } }} />
    </HubCard>
  );
}

// ── Where to act (quadrant) ─────────────────────────────────────────────────────────────────────────
const SHORT: Partial<Record<AttributeKey, string>> = {
  value: 'Value', scheduling: 'Scheduling', quality: 'Quality', timeToAppt: 'Time to complete', processPrior: 'Process before visit',
  overall: 'Overall subscription', craftsmanship: 'Craftsmanship', professionalism: 'Professionalism', knowledge: 'Knowledge',
};
function Quadrant({ d, slice, onPick }: { d: ReturnType<typeof drivers>; slice: Slice; onPick: (x: DriverPoint) => void }) {
  const t = useChartTokens();
  const base = useBaseOption();
  const neg = t.dark ? '#F08A4B' : '#C2410C', dot = t.dark ? '#B4BCC9' : '#4B5563';
  if (!d.points.length) {
    return <HubCard title="Where to act" tag="Where to act"><p className="text-sm text-muted">Impact compares LTR for members who rated a driver 9–10 with those who didn’t, so it needs each member’s driver answers. Medallia Analytics only has weekly totals. To fill this in, add the HomeCare+ driver questions (ease of scheduling, quality, value and the rest) to the Medallia Responses export.</p></HubCard>;
  }
  const urgent = d.points.find((p) => p.urgent);
  const title = urgent ? `${SHORT[urgent.key] ?? urgent.label} is the friction point` : 'No driver needs fixing first';
  const xs = d.points.map((p) => p.impact), ys = d.points.map((p) => p.perf);
  const xPad = Math.max(5, (Math.max(...xs) - Math.min(...xs)) * 0.25);
  const xMin = Math.floor(Math.min(...xs, d.impactMid) - xPad), xMax = Math.ceil(Math.max(...xs, d.impactMid) + xPad);
  // Whole-number axis steps so the ticks never crowd (e.g. 99% next to 100%).
  const yStep = Math.max(1, Math.ceil((Math.max(...ys) - Math.min(...ys) + 6) / 5));
  const yMin = Math.max(0, Math.floor((Math.min(...ys, d.perfMid) - 2) / yStep) * yStep);
  const yMax = Math.min(100, yMin + yStep * Math.ceil((Math.max(...ys, d.perfMid) + 2 - yMin) / yStep));
  // Put each label on a side no nearby dot already uses, so clustered drivers stay readable.
  const near = (a: DriverPoint, b: DriverPoint) => Math.abs(a.impact - b.impact) < (xMax - xMin) * 0.14 && Math.abs(a.perf - b.perf) < (yMax - yMin) * 0.08;
  const side = new Map<AttributeKey, 'right' | 'left' | 'top' | 'bottom'>();
  for (const p of [...d.points].sort((a, b) => b.perf - a.perf)) {
    const taken = new Set(d.points.filter((q) => q !== p && side.has(q.key) && near(p, q)).map((q) => side.get(q.key)));
    side.set(p.key, (['right', 'left', 'bottom', 'top'] as const).find((x) => !taken.has(x)) ?? 'right');
  }
  const area = (x0: number, x1: number, y0: number, y1: number, name: string, pos: string) => [{ xAxis: x0, yAxis: y0, name, label: { position: pos } }, { xAxis: x1, yAxis: y1 }];
  const option: EChartsOption = base({
    grid: { left: 8, right: 24, top: 16, bottom: 28, containLabel: true },
    xAxis: { type: 'value', min: xMin, max: xMax, name: 'Impact on LTR (pts) →', nameLocation: 'middle', nameGap: 26, splitLine: { show: false }, axisLabel: { showMinLabel: false, showMaxLabel: false } },
    yAxis: { type: 'value', min: yMin, max: yMax, interval: yStep, name: 'Performance, % 9–10', nameLocation: 'middle', nameGap: 36, splitLine: { show: false }, axisLabel: { formatter: (v: number) => `${v}%` } },
    tooltip: {
      trigger: 'item',
      formatter: (x: unknown) => {
        const p = d.points[(x as { dataIndex: number }).dataIndex];
        if (!p) return '';
        return `<b>${p.label}</b><br/>${p.perf.toFixed(1)}% rated it 9–10 (n=${p.n})<br/>LTR when rated 9–10: ${p.ltrTop.toFixed(1)}%<br/>LTR otherwise: ${p.ltrRest.toFixed(1)}% (n=${p.nRest})<br/>Impact: ${signed(p.impact)} pts<br/><i>Click to filter the page</i>`;
      },
    },
    series: [{
      type: 'scatter', cursor: 'pointer',
      data: d.points.map((p) => ({
        value: [p.impact, p.perf], name: SHORT[p.key] ?? p.label,
        symbolSize: p.urgent ? 16 : 11,
        itemStyle: { color: p.urgent ? neg : dot, borderColor: t.surface, borderWidth: 2, opacity: slice && slice.id !== p.theme ? 0.35 : 1 },
        label: { show: true, position: side.get(p.key) ?? 'right', distance: 6, formatter: SHORT[p.key] ?? p.label, color: p.urgent ? neg : t.ink, fontWeight: p.urgent ? 600 : 400, fontSize: 12 },
      })),
      markLine: { silent: true, symbol: 'none', lineStyle: { color: t.border, type: 'dashed' }, label: { show: false }, data: [{ xAxis: d.impactMid }, { yAxis: d.perfMid }] },
      markArea: {
        silent: true, itemStyle: { color: 'transparent' }, label: { color: t.muted, fontSize: 11, fontWeight: 600 },
        data: [
          area(d.impactMid, xMax, yMin, d.perfMid, 'Fix first', 'insideBottomRight'),
          area(d.impactMid, xMax, d.perfMid, yMax, 'Protect', 'insideTopRight'),
          area(xMin, d.impactMid, d.perfMid, yMax, 'Maintain', 'insideTopLeft'),
          area(xMin, d.impactMid, yMin, d.perfMid, 'Monitor', 'insideBottomLeft'),
        ] as never,
      },
    }],
  });
  return (
    <HubCard title={title} tag="Where to act">
      <p className="-mt-2 mb-2 text-xs text-muted">Impact = how much higher LTR is when members rate a driver 9–10 than when they don’t. {urgent ? <>Bottom-right is <strong className="text-neg">fix first</strong>: it matters most and scores lowest.</> : 'Nothing sits in the high-impact, low-score corner.'}</p>
      <Chart quiet className="!border-0 !p-0" ariaLabel="Drivers by impact on LTR and performance" option={option} height={300}
        table={{ columns: ['Driver', 'Performance % 9–10', 'n', 'Impact (pts)', 'Quadrant'], rows: d.points.map((p) => [p.label, Number(p.perf.toFixed(1)), p.n, Number(p.impact.toFixed(1)), { fix: 'Fix first', protect: 'Protect', maintain: 'Maintain', monitor: 'Monitor' }[p.quadrant]]) }}
        onEvents={{ click: (x) => { const p = d.points[x.dataIndex]; if (p) onPick(p); } }} />
    </HubCard>
  );
}

// ── Journey ─────────────────────────────────────────────────────────────────────────────────────────
function Journey({ steps, slice, onPick }: { steps: JourneyStep[]; slice: Slice; onPick: (s: JourneyStep) => void }) {
  const weakest = steps.find((s) => s.weakest);
  return (
    <HubCard title={weakest ? `${weakest.label} is the weakest step` : 'The member journey'} tag="Journey">
      <ol className="flex flex-col gap-2 md:flex-row md:items-stretch md:gap-0">
        {steps.map((s, i) => (
          <li key={s.id} className="flex flex-col md:flex-1 md:flex-row md:items-center">
            <button type="button" onClick={() => onPick(s)} disabled={s.pct === null}
              title={`${s.label}: ${s.source}. ${s.pct === null ? 'No data.' : `${fmt(s.pct)}% (n=${s.n}).`} Click to filter the page to ${s.theme} comments.`}
              className={cx('motion flex w-full flex-col justify-start rounded-[12px] border p-3 text-left md:h-full',
                s.weakest ? 'border-neg bg-neg-soft' : 'border-border bg-surface hover:border-muted',
                slice && slice.id === s.theme && 'ring-2 ring-pos')}>
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium">{s.label}</span>
                {s.weakest && <span className="rounded-full bg-neg px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white dark:text-[#0d1524]">Friction</span>}
              </div>
              <div className={cx('mt-1 font-display text-2xl font-semibold tnum', s.weakest && 'text-neg')}>{s.pct === null ? '—' : `${fmt(s.pct, 0)}%`}</div>
              <div className="mt-2 h-1 w-full rounded-full bg-surface-2" aria-hidden>
                <div className={cx('h-1 rounded-full', s.weakest ? 'bg-neg' : 'bg-muted')} style={{ width: `${Math.max(0, Math.min(100, s.pct ?? 0))}%` }} />
              </div>
              <div className="mt-1.5 text-[11px] leading-snug text-muted">{s.source}{s.n ? ` · n=${s.n}` : ''}</div>
            </button>
            {i < steps.length - 1 && <span aria-hidden className="mx-auto h-3 w-px bg-border md:mx-1 md:h-px md:w-4" />}
          </li>
        ))}
      </ol>
    </HubCard>
  );
}

// ── Regions ─────────────────────────────────────────────────────────────────────────────────────────
function Regions({ rows, role, benchmark, onPick, selected }: { rows: RegionRow[]; role: HubRole; benchmark: number; onPick: (r: string) => void; selected: string | null }) {
  const alerts = rows.filter((r) => r.alert);
  const scored = rows.filter((r) => r.pct !== null && r.n >= 10);
  const low = scored.find((r) => r.pct! < benchmark);
  const title = alerts.length ? `${alerts[0].region} dropped sharply` : low ? `${low.region} is lowest at ${fmt(low.pct)}%` : `Every region is at ${benchmark} or above`;
  const shown = role === 'exec' ? [...alerts, ...rows.filter((r) => !r.alert)].slice(0, 6) : rows;
  return (
    <HubCard title={title} tag="Regions" highlight={alerts.length > 0}>
      {alerts[0] && (
        <p className="-mt-2 mb-3 text-sm text-neg">{alerts[0].region} fell {fmt(Math.abs(alerts[0].delta!))} pts ({fmt(alerts[0].prior)}% → {fmt(alerts[0].pct)}%, {alerts[0].priorN} → {alerts[0].n} surveys), more than chance would explain.</p>
      )}
      <table className="w-full text-sm tnum">
        <thead className="text-left text-xs text-muted">
          <tr><th className="py-1 font-medium">Region</th><th className="py-1 text-right font-medium">LTR</th><th className="py-1 text-right font-medium">Change</th>{role !== 'exec' && <th className="py-1 text-right font-medium">n</th>}</tr>
        </thead>
        <tbody>
          {shown.map((r) => (
            <tr key={r.region} className={cx('cursor-pointer border-t border-border hover:bg-surface-2', r.alert && 'bg-neg-soft', selected === r.region && 'outline outline-2 outline-pos')}
              onClick={() => onPick(r.region)} title={`${r.region}: ${fmt(r.pct)}% on ${r.n} surveys; before ${fmt(r.prior)}% on ${r.priorN}. Click to filter the page.`}>
              <td className="py-1.5"><button type="button" className="text-left font-medium" onClick={(e) => { e.stopPropagation(); onPick(r.region); }}>{r.region}</button>{r.n < 10 && <span className="ml-1 text-xs text-muted">*</span>}</td>
              <td className={cx('py-1.5 text-right', r.pct !== null && r.pct < benchmark && r.n >= 10 && 'text-neg')}>{fmt(r.pct)}%</td>
              <td className="py-1.5 text-right">{r.delta === null ? '—' : <span className={cx(Math.abs(r.delta) < 0.5 || r.n < 10 ? 'text-muted' : r.delta > 0 ? 'text-pos' : 'text-neg')}>{r.delta > 0 ? '▲' : r.delta < 0 ? '▼' : '◆'} {Math.abs(r.delta).toFixed(1)}</span>}</td>
              {role !== 'exec' && <td className="py-1.5 text-right text-muted">{r.n}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-xs text-muted">{role === 'exec' && rows.length > shown.length ? `Alerts and the lowest ${shown.length} shown; switch to Region for all. ` : ''}* fewer than 10 surveys. Click a region to filter the page.</p>
    </HubCard>
  );
}

// ── Close the loop ──────────────────────────────────────────────────────────────────────────────────
function CloseLoop({ loop, role, label, onPick }: { loop: Loop; role: HubRole; label: (id: string) => string; onPick: (id: string) => void }) {
  const title = loop.total === 0 ? 'No detractors to follow up' : loop.overdue ? `${loop.overdue} detractor${loop.overdue === 1 ? ' is' : 's are'} past their follow-up due date` : 'Every open detractor is within its follow-up due date';
  const list = loop.cases.filter((c) => c.open).slice(0, role === 'market' ? 50 : role === 'region' ? 6 : 4);
  return (
    <HubCard title={title} tag="Close the loop">
      <div className="grid grid-cols-3 gap-2">
        <Stat label="Open cases" value={String(loop.open)} />
        <Stat label="Past due" value={String(loop.overdue)} tone={loop.overdue ? 'neg' : undefined} />
        <Stat label="Recovered" value={loop.recoveredPct === null ? '—' : `${fmt(loop.recoveredPct, 0)}%`} tip="Detractors whose store follow-up is documented" />
      </div>
      {list.length > 0 && (
        <ul className={cx('mt-3 divide-y divide-border text-sm', role === 'market' && 'max-h-[420px] overflow-y-auto')}>
          {list.map((c) => (
            <li key={c.surveyId} className="flex items-center justify-between gap-2 py-1.5" title={`Survey ${c.surveyId} · ${c.date} · store ${c.storeNo} · follow-up: ${c.status}`}>
              <span className="min-w-0 truncate">
                <span className={cx('mr-1 inline-block w-5 text-right font-semibold tnum', c.score <= 6 && 'text-neg')}>{c.score}</span>
                <button type="button" className="hover:underline" onClick={() => onPick(c.theme)}>{label(c.theme)}</button>
                <span className="text-muted"> · {c.region}{role === 'market' ? ` · #${c.storeNo}` : ''}</span>
              </span>
              <span className={cx('shrink-0 text-xs tnum', c.overdue ? 'font-semibold text-neg' : 'text-muted')}>{hours(c.hoursOpen)}{role === 'market' ? ` · ${c.status}` : ''}</span>
            </li>
          ))}
        </ul>
      )}
      {role !== 'market' && loop.open > list.length && <p className="mt-2 text-xs text-muted">{loop.open - list.length} more open; switch to Market for the full queue.</p>}
    </HubCard>
  );
}
function Stat({ label, value, tone, tip }: { label: string; value: string; tone?: 'neg'; tip?: string }) {
  return (
    <div className={cx('rounded-[10px] border p-2.5', tone === 'neg' ? 'border-neg bg-neg-soft' : 'border-border')} title={tip}>
      <div className={cx('font-display text-2xl font-semibold tnum', tone === 'neg' && 'text-neg')}>{value}</div>
      <div className="text-[11px] text-muted">{label}</div>
    </div>
  );
}

// ── In their words ──────────────────────────────────────────────────────────────────────────────────
function Quotes({ quotes: qs, label, slice, onPick }: { quotes: Quote[]; label: (id: string) => string; slice: Slice; onPick: (id: string) => void }) {
  const tone = (v: Quote['voice']) => (v === 'Promoter' ? 'border-pos' : v === 'Detractor' ? 'border-neg' : 'border-border');
  const ink = (v: Quote['voice']) => (v === 'Promoter' ? 'text-pos' : v === 'Detractor' ? 'text-neg' : 'text-muted');
  return (
    <HubCard title={slice ? `What members say about ${slice.label.toLowerCase()}` : 'In their words'} tag="Comments">
      {qs.length === 0 ? <p className="text-sm text-muted">No comments in this slice.</p> : (
        <ul className="space-y-3">
          {qs.map((q) => (
            <li key={q.id} className={cx('rounded-[12px] border-l-4 bg-surface-2 p-3', tone(q.voice))}>
              <blockquote className="line-clamp-4 text-sm leading-relaxed">“{q.text}”</blockquote>
              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className={cx('font-semibold', ink(q.voice))}>{q.voice} · {q.score}</span>
                <button type="button" onClick={() => onPick(q.theme)} className="rounded-full bg-surface px-2 py-0.5 text-muted hover:text-ink">{label(q.theme)}</button>
                <span className="rounded-full bg-surface px-2 py-0.5 text-muted">{q.region}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </HubCard>
  );
}
