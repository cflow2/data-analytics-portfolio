import { useMemo, useRef, useState, type ReactNode } from 'react';
import { SCREENS } from '@/screens';
import { useWeekData } from '@/data/useWeekData';
import { db } from '@/db/db';
import { useLive } from '@/hooks/useLive';
import { buildSnapshot, REGION_MIN_N, type LtrPoint, type Snapshot } from '@/analytics/snapshot';
import { themeName } from '@/domain/taxonomy';
import { storeLabel } from '@/domain/geo';
import { downloadBlob } from '@/data/export';
import type { MedalliaRange } from '@/ingest/types';
import { PageGate } from '@/components/ui/PageGate';
import { Button, PageHeader, cx } from '@/components/ui/primitives';

const f1 = (v: number | null) => (v === null ? '—' : v.toFixed(1));
const sgn = (v: number | null, d = 1) => (v === null ? '' : `${v > 0 ? '▲ +' : v < 0 ? '▼ −' : '◆ '}${Math.abs(v).toFixed(d)}`);
const tone = (v: number | null, flat = 0.5) => (v === null || Math.abs(v) < flat ? 'text-muted' : v > 0 ? 'text-pos' : 'text-neg');

export function DirectorSnapshot() {
  const sc = SCREENS.find((x) => x.path === '/snapshot')!;
  const { data, loading, error } = useWeekData();
  const ranges = useLive(async () => (await db.kv.where('key').startsWith('medalliaRange:').toArray()).map((r) => r.value as MedalliaRange), []);
  const ref = useRef<HTMLDivElement>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const snap = useMemo(() => {
    if (!data) return null;
    const { ds } = data;
    return buildSnapshot({
      surveys: ds.surveys, tags: ds.tags, analytics: ds.attributeWeekly, ranges: ranges.data ?? [], followups: ds.followups, subscriptionWeeks: ds.subscriptionWeeks,
      fw: data.week.fw, goal: data.benchmark, themeName: (t) => themeName(t, ds.taxonomy), storeLabel: (no) => storeLabel(no, ds.stores),
    });
  }, [data, ranges.data]);

  const save = () => {
    if (!ref.current || !snap) return;
    const css = [...document.querySelectorAll('style')].map((s) => s.textContent ?? '').join('\n');
    const html = `<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>HomeCare+ Director Snapshot FW${snap.fw}</title><style>${css}
body{background:#fff;margin:0;padding:24px}
@media print{@page{size:letter landscape;margin:0.3in}body{padding:0}body>div{width:1300px;zoom:0.75}.snap-grid{grid-template-columns:repeat(3,minmax(0,1fr))!important}.snap-span{grid-column:span 2/span 2!important}.snap-card{break-inside:avoid}}</style></head>
<body>${ref.current.outerHTML}</body></html>`;
    downloadBlob(`HomeCare_Director_Snapshot_FW${snap.fw}.html`, html, 'text/html');
    setMsg('Saved. Open the file to view it, or press Ctrl+P there to save a one-page PDF.');
    window.setTimeout(() => setMsg(null), 6000);
  };

  return (
    <>
      <PageHeader title={sc.title} subtitle={sc.subtitle} />
      <PageGate screen={sc} loading={loading} error={error} empty={!data || data.ds.surveys.length === 0}>
        {snap && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="primary" icon="download" onClick={save}>Save snapshot (.html)</Button>
              {msg && <span role="status" className="text-xs font-medium text-calls">{msg}</span>}
              <p className="text-xs text-muted">Whole program for the week picked above; region, store and associate filters don’t apply. The saved file has this week’s numbers built in, no customer names, and opens in any browser. Share it by email or Teams, not a public link.</p>
            </div>
            <div className="mx-auto max-w-[1100px] rounded-2xl border border-border bg-surface shadow-sm">
              <div ref={ref}><SnapshotView s={snap} /></div>
            </div>
          </div>
        )}
      </PageGate>
    </>
  );
}

function Card({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  return (
    <section className={cx('snap-card rounded-xl border border-border bg-surface p-4', className)}>
      <h2 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted">{title}</h2>
      {children}
    </section>
  );
}

function Trend({ pts, goal }: { pts: LtrPoint[]; goal: number }) {
  const vals = pts.map((p) => p.pct).filter((v): v is number => v !== null);
  if (vals.length < 2) return null;
  const W = 680, H = 120, P = 26;
  const lo = Math.min(goal, ...vals) - 1.5, hi = Math.max(goal, ...vals) + 1.5;
  const x = (i: number) => P + (i * (W - 2 * P)) / (pts.length - 1);
  const y = (v: number) => H - P - ((v - lo) * (H - 2 * P)) / (hi - lo);
  const line = pts.map((p, i) => (p.pct === null ? '' : `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.pct).toFixed(1)}`)).join(' ');
  return (
    <svg viewBox={`0 0 ${W} ${H + 16}`} className="h-auto w-full" role="img" aria-label={`LTR by week: ${pts.map((p) => `FW${p.fw} ${f1(p.pct)}`).join(', ')}; benchmark ${goal}`}>
      <line x1={P} x2={W - P} y1={y(goal)} y2={y(goal)} stroke="currentColor" className="text-muted" strokeDasharray="3 3" strokeWidth="1" />
      <text x={W - 2} y={y(goal) + 3} textAnchor="end" fontSize="10" fill="currentColor" className="text-muted">{goal}</text>
      <path d={line} fill="none" stroke="currentColor" className="text-calls" strokeWidth="2" />
      {pts.map((p, i) => p.pct !== null && (
        <g key={p.fw}>
          <circle cx={x(i)} cy={y(p.pct)} r="3.5" fill="currentColor" className={p.pct < goal ? 'text-neg' : 'text-calls'} />
          <text x={x(i)} y={p.pct < goal ? y(p.pct) + 15 : y(p.pct) - 7} textAnchor="middle" fontSize="11" fontWeight="600" fill="currentColor" className={p.pct < goal ? 'text-neg' : 'text-ink'}>{p.pct.toFixed(1)}</text>
          <text x={x(i)} y={H + 13} textAnchor="middle" fontSize="11" fill="currentColor" className="text-muted">FW{p.fw}</text>
        </g>
      ))}
    </svg>
  );
}

/** The snapshot itself: static markup only (it is saved as a file), so no handlers or canvases in here. */
function SnapshotView({ s }: { s: Snapshot }) {
  const d = s.prior?.pct != null && s.ltr.pct !== null ? s.ltr.pct - s.prior.pct : null;
  const gap = s.ltr.pct === null ? null : s.ltr.pct - s.goal;
  const mixed = s.prior && s.prior.source !== s.ltr.source;
  const ranked = s.regions.filter((r) => !r.small);
  const below = ranked.filter((r) => r.below).length;
  const small = s.regions.length - ranked.length;
  return (
    <div className="space-y-3 bg-bg p-5 text-ink" data-testid="director-snapshot">
      <header className="flex flex-wrap items-end justify-between gap-2 border-b border-border pb-3">
        <div>
          <h1 className="font-display text-xl font-semibold">HomeCare+ LTR · Director Snapshot</h1>
          <p className="text-sm text-muted">Fiscal week {s.fw} · whole program · benchmark {s.goal}</p>
        </div>
        <p className="text-xs text-muted">LTR = % of members rating 9–10 · source: {s.ltr.source === 'Medallia' ? 'Medallia Analytics' : 'LTR Tracker surveys'}</p>
      </header>

      <div className="snap-grid grid grid-cols-1 gap-3 md:grid-cols-3">
        <Card title={`LTR · FW${s.fw}`} className={cx(gap !== null && gap < 0 && 'border-neg')}>
          <div className="flex items-baseline gap-3">
            <span className={cx('font-display text-4xl font-semibold tnum', gap !== null && gap < 0 ? 'text-neg' : 'text-ink')}>{f1(s.ltr.pct)}</span>
            <span className={cx('text-sm font-medium tnum', tone(d))}>{sgn(d)} vs FW{s.fw - 1}</span>
          </div>
          <p className="mt-1 text-sm tnum">{gap === null ? '' : gap >= 0 ? `${f1(gap)} pts above the ${s.goal} benchmark` : `${f1(-gap)} pts below the ${s.goal} benchmark`} · {s.ltr.n.toLocaleString('en-US')} surveys</p>
          {s.ytd && <p className="mt-1 text-sm tnum">Year to date <strong>{f1(s.ytd.pct)}</strong> on {s.ytd.n.toLocaleString('en-US')} (FW{s.ytd.from}–FW{s.fw}{s.ytd.source === 'Tracker' ? ', Tracker' : ''})</p>}
          {s.ltr.source === 'Medallia' && s.trackerWeek.n > 0 && <p className="mt-1 text-[11px] text-muted tnum">Tracker for the same week: {f1(s.trackerWeek.pct)} on {s.trackerWeek.n} (Medallia counts slightly differently).</p>}
          {mixed && <p className="mt-1 text-[11px] text-muted">FW{s.fw - 1} is from the {s.prior!.source}.</p>}
        </Card>
        <Card title={`LTR by week · dashed line = ${s.goal} benchmark`} className="snap-span md:col-span-2">
          <Trend pts={s.trend} goal={s.goal} />
        </Card>
      </div>

      <div className="snap-grid grid grid-cols-1 gap-3 md:grid-cols-3">
        <Card title={`Regions · FW${s.regionWeeks.from}–FW${s.regionWeeks.to}`}>
          {ranked.length === 0 ? <p className="text-sm text-muted">No region has {REGION_MIN_N}+ surveys in these weeks.</p> : (
            <>
              <p className="text-sm"><span className="font-display text-2xl font-semibold tnum">{ranked.length - below}</span> of {ranked.length} regions at or above {s.goal}</p>
              {below > 0 && (
                <table className="mt-1 w-full text-sm">
                  <tbody>
                    {ranked.filter((r) => r.below).slice(0, 6).map((r) => (
                      <tr key={r.region} className="border-t border-border">
                        <td className="py-0.5 pr-2">{r.region}</td>
                        <td className="pr-2 text-right font-semibold tnum text-neg">{f1(r.pct)}</td>
                        <td className={cx('pr-2 text-right text-xs tnum', tone(r.delta, 1))}>{sgn(r.delta)}</td>
                        <td className="text-right text-[11px] text-muted tnum">n {r.n}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {below > 6 && <p className="text-[11px] text-muted">+{below - 6} more below {s.goal}.</p>}
            </>
          )}
          <p className="mt-1 text-[11px] text-muted">Last 4 weeks of Tracker surveys (one week per region is too few); change vs the 4 weeks before.{small ? ` ${small} region${small === 1 ? '' : 's'} with fewer than ${REGION_MIN_N} surveys not ranked.` : ''}</p>
        </Card>
        <Card title={`What cost LTR points · ${f1(s.lostTotal)} pts lost in all`} className="snap-span md:col-span-2">
          {s.causes.length === 0 ? <p className="text-sm text-muted">No tagged 0–8 comments this week.</p> : (
            <ol className="space-y-2">
              {s.causes.map((c, i) => (
                <li key={c.theme} className="text-sm">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-semibold">{i + 1}. {c.label}</span>
                    <span className="tnum text-neg">−{c.pts.toFixed(1)} pts</span>
                    <span className="text-xs text-muted tnum">{c.count} detractor{c.count === 1 ? '' : 's'}{c.priorPts !== null ? ` · FW${s.fw - 1}: −${c.priorPts.toFixed(1)}` : ''}</span>
                  </div>
                  {c.quote && <p className="mt-0.5 border-l-2 border-border pl-2 text-xs italic text-muted">“{c.quote}”</p>}
                </li>
              ))}
            </ol>
          )}
        </Card>
      </div>

      <div className="snap-grid grid grid-cols-1 gap-3 md:grid-cols-3">
        <Card title="Weakest drivers">
          {!s.drivers ? <p className="text-sm text-muted">Load the Medallia Analytics export for driver scores.</p> : (
            <ul className="space-y-1 text-sm">
              {s.drivers.map((x) => (
                <li key={x.key} className="flex items-baseline justify-between gap-2">
                  <span>{x.label}</span>
                  <span className="whitespace-nowrap tnum"><strong>{f1(x.pct)}</strong> <span className={cx('text-xs', tone(x.prior === null ? null : x.pct - x.prior))}>{x.prior === null ? '' : sgn(x.pct - x.prior)}</span></span>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-1 text-[11px] text-muted">% 9–10 on Medallia’s driver questions; change vs FW{s.fw - 1}.</p>
        </Card>
        <Card title="Detractor follow-up">
          {!s.followUp ? <p className="text-sm text-muted">{s.trackerWeek.n ? 'Load the follow-up file to show this.' : 'No detractors.'}</p> : (
            <>
              <p className="text-sm"><span className="font-display text-2xl font-semibold tnum">{Math.round((100 * s.followUp.documented) / s.followUp.total)}%</span> documented</p>
              <p className="text-sm tnum">{s.followUp.documented} of {s.followUp.total} detractors · <span className={cx(s.followUp.overdue > 0 && 'font-semibold text-neg')}>{s.followUp.overdue} overdue</span></p>
            </>
          )}
        </Card>
        <Card title="Subscriptions">
          {!s.subs ? <p className="text-sm text-muted">Load the subscription file to show this.</p> : (
            <>
              <p className="text-sm"><span className="font-display text-2xl font-semibold tnum">{s.subs.net.toLocaleString('en-US')}</span> net new in FW{s.fw} <span className={cx('text-xs tnum', tone(s.subs.prior === null ? null : s.subs.net - s.subs.prior, 1))}>{s.subs.prior === null ? '' : `${sgn(s.subs.net - s.subs.prior, 0)} vs FW${s.fw - 1}`}</span></p>
              <p className="text-sm tnum">{s.subs.instore.toLocaleString('en-US')} in store · {s.subs.fytd.toLocaleString('en-US')} fiscal year to date</p>
            </>
          )}
        </Card>
      </div>

      <div className="snap-grid grid grid-cols-1 gap-3 md:grid-cols-3">
        <Card title={`What members ask for · FW1–FW${s.fw}`}>
          {s.asks.length === 0 ? <p className="text-sm text-muted">No requests in comments yet.</p> : (
            <ol className="list-decimal space-y-0.5 pl-5 text-sm">{s.asks.map((a) => <li key={a.label}>{a.label} <span className="text-xs text-muted tnum">({a.surveys})</span></li>)}</ol>
          )}
          {s.emerging.length > 0 && <p className="mt-2 text-xs"><span className="font-semibold">New this week:</span> {s.emerging.join(' · ')}</p>}
        </Card>
        <Card title="Associates members praised" className="snap-span md:col-span-2">
          {s.recognition.length === 0 ? <p className="text-sm text-muted">Load the appointment file to name the associates behind this week’s best surveys.</p> : (
            <ul className="space-y-2">
              {s.recognition.map((r) => (
                <li key={r.associate} className="text-sm">
                  <span className="font-semibold">{r.associate}</span> <span className="text-xs text-muted">· {r.store} · {r.score}/10{r.points.length ? ` · ${r.points.join(', ')}` : ''}</span>
                  {r.quote && <p className="mt-0.5 border-l-2 border-border pl-2 text-xs italic text-muted">“{r.quote}”</p>}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      <footer className="pt-1 text-[11px] text-muted">Prepared with the HomeCare+ LTR & Customer Intelligence app. Comments are redacted; no customer names or contact details.</footer>
    </div>
  );
}
