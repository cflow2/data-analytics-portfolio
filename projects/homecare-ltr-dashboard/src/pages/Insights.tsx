import { useMemo, useState } from 'react';
import { useWeekData } from '@/data/useWeekData';
import { SCREENS } from '@/screens';
import { surveyDivision } from '@/analytics/ltr';
import { weekToDate } from '@/analytics/weekToDate';
import { buildInsights, ownerBrief, ownerMatches, weekOutlook, type OwnerInsight } from '@/analytics/insights';
import { storeLabel } from '@/domain/geo';
import { themeName } from '@/domain/taxonomy';
import { addDays, monthDay } from '@/lib/dates';
import { copyText } from '@/data/export';
import { useSettings } from '@/state/settings';
import { useUi } from '@/state/ui';
import { PageGate } from '@/components/ui/PageGate';
import { Button, Card, PageHeader, cx } from '@/components/ui/primitives';
import { RedactedText } from '@/components/data/RedactedText';

const DIV = (d: string) => d.charAt(0) + d.slice(1).toLowerCase();

export function Insights() {
  const sc = SCREENS.find((x) => x.path === '/insights')!;
  const { data, loading, error } = useWeekData();
  const fyStart = useSettings((s) => s.fyStart);
  const presentation = useUi((s) => s.presentation);

  const v = useMemo(() => {
    if (!data) return null;
    const ins = buildInsights(data.ltr, data.week.fw, (s) => surveyDivision(s), data.ds.tags);
    const wtd = weekToDate(data.ltr, data.benchmark, fyStart);
    const outlook = wtd && wtd.inProgress ? weekOutlook(data.ltr, wtd.fw, wtd.through, data.benchmark, fyStart) : null;
    // members who may still have something broken: Field Support mentions in the last 14 days, any score
    const latest = data.ltr.reduce((m, s) => (s.date > m ? s.date : m), '');
    const callbacks = data.ltr.filter((s) => s.date >= addDays(latest || '2000-01-01', -13) && s.comment.trim() && ownerMatches(s.comment).includes('field'))
      .sort((a, b) => b.date.localeCompare(a.date));
    return { ins, outlook, callbacks };
  }, [data, fyStart]);

  if (!data || !v) return <><PageHeader title={sc.title} subtitle={sc.subtitle} /><PageGate screen={sc} loading={loading} error={error} empty={false}>{null}</PageGate></>;
  const { ins, outlook, callbacks } = v;
  const lbl = (no: string) => storeLabel(no, data.ds.stores);

  return (
    <>
      <PageHeader title={sc.title} subtitle={sc.subtitle} />
      <PageGate screen={sc} loading={false} error={null} empty={ins.base.n === 0} emptyTitle="No Tracker surveys loaded">
        <div className="space-y-3">
          <p className="text-sm text-muted">
            FW{ins.window.fromFw}–FW{ins.window.toFw}: {ins.base.n.toLocaleString('en-US')} surveys, LTR {ins.base.ltr.toFixed(1)}%, {ins.base.commented.toLocaleString('en-US')} with a comment.
            Each insight is shown only when the data supports it; anything without evidence is left out. Signals come from what members wrote, never from the score alone.
          </p>

          <div className="grid grid-cols-3 gap-3">
            {outlook ? <OutlookCard o={outlook} benchmark={data.benchmark} /> : (
              <Card title="This week’s outlook"><p className="text-sm text-muted">No week in progress (or not enough history) to forecast.</p></Card>
            )}
            <Card title="Friction hidden in 9s and 10s">
              <p className="font-display text-2xl font-semibold tnum">{ins.absorbed.total}</p>
              <p className="text-sm">members scored 9–10 but still described a problem the teams below own. The associate saved the score; the problem is still there. They show up before the problem costs LTR.</p>
            </Card>
            <Card title="Where detractors come from">
              {ins.concentration ? (
                <p className="text-sm">
                  {ins.concentration.systemic
                    ? <>Mostly <strong>program-wide, not a few problem stores</strong>: a store with a detractor in the last 4 weeks has {ins.concentration.flaggedRate.toFixed(1)}% detractors over the next 4, against {ins.concentration.otherRate.toFixed(1)}% elsewhere. Fixes belong with the program owners below more than with store coaching.</>
                    : <><strong>Concentrated in repeat stores</strong>: stores with a recent detractor run {ins.concentration.flaggedRate.toFixed(1)}% detractors over the next 4 weeks against {ins.concentration.otherRate.toFixed(1)}% elsewhere ({ins.concentration.lift.toFixed(1)}×). Store-level follow-up pays off.</>}
                </p>
              ) : <p className="text-sm text-muted">Not enough weeks yet.</p>}
            </Card>
          </div>

          {ins.lukewarm && <LukewarmCard l={ins.lukewarm} base={ins.base.ltr} benchmark={data.benchmark} />}

          <h2 className="pt-1 font-display text-base font-semibold">For other teams</h2>
          {ins.owners.length > 0 && (
            <p className="text-sm">
              Together, the causes below cost about <strong>{ins.teamPoints.points.toFixed(1)} LTR points</strong> ({ins.teamPoints.detractors} detractors).
              Each card shows its own points: what LTR would gain if those members had scored 9–10.
            </p>
          )}
          {ins.owners.length === 0 ? <p className="text-sm text-muted">No team-level signal is strong enough yet.</p> : (
            <div className="grid grid-cols-2 gap-3">
              {ins.owners.map((o) => <OwnerCard key={o.def.id} o={o} base={ins.base.ltr} copyBrief={presentation ? null : () => copyText(ownerBrief(o, ins.base, ins.window, lbl))} lbl={lbl} />)}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            {ins.weekday && (
              <Card title={`Surveys answered on ${ins.weekday.low.label} score lower`}>
                <p className="text-sm">
                  Surveys answered on <strong>{ins.weekday.low.label}</strong> score <strong>{ins.weekday.low.ltr.toFixed(1)}%</strong> against {ins.weekday.low.rest.toFixed(1)}% on other days
                  ({ins.weekday.low.n} surveys; {ins.weekday.low.z.toFixed(1)} standard errors, so not chance).
                  {/sunday|monday/i.test(ins.weekday.low.label) ? ' Surveys go out after the visit, so these are likely weekend visits: worth checking weekend staffing, routing and support with Resources and Scheduling.' : ' Worth checking what is different about visits that lead to surveys on that day (staffing, routing, which services).'}
                  {' '}An appointment export with the appointment date and slot would confirm the cause.
                </p>
                <div className="mt-2 flex gap-1 text-[11px] tnum">
                  {ins.weekday.days.map((d) => (
                    <div key={d.day} className={cx('flex-1 rounded px-1 py-0.5 text-center', d.n && d.ltr < data.benchmark ? 'bg-surveys-soft text-surveys' : 'bg-surface-2')}>
                      <div>{['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.day]}</div><div className="font-semibold">{d.n ? `${d.ltr.toFixed(0)}%` : '—'}</div><div className="text-muted">n={d.n}</div>
                    </div>
                  ))}
                </div>
              </Card>
            )}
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

function OutlookCard({ o, benchmark }: { o: NonNullable<ReturnType<typeof weekOutlook>>; benchmark: number }) {
  const word = o.chance >= 0.8 ? 'Likely' : o.chance >= 0.55 ? 'Leaning yes' : o.chance > 0.45 ? 'Toss-up' : o.chance > 0.2 ? 'Leaning no' : 'Unlikely';
  return (
    <Card title={`Will FW${o.fw} finish at ${benchmark}?`}>
      <p className="flex items-baseline gap-2"><span className={cx('font-display text-2xl font-semibold', o.chance < 0.45 && 'text-surveys')}>{word}</span><span className="text-sm text-muted tnum">{Math.round(o.chance * 100)}% chance</span></p>
      <p className="text-sm tnum">So far {o.soFar.pct.toFixed(1)}% on {o.soFar.n} surveys after {o.days} day{o.days === 1 ? '' : 's'}. About {o.remaining} more expected; likely finish <strong>{o.likely[0].toFixed(1)}%–{o.likely[1].toFixed(1)}%</strong>.</p>
      <p className="mt-1 text-xs text-muted">
        {o.needed > o.remaining ? `Can’t reach ${benchmark} even if every remaining survey is a 9–10.` : `Needs ${o.needed} of the ~${o.remaining} remaining to score 9–10.`} Based on the pace and swing of the last 8 weeks; checked against past weeks before use.
      </p>
    </Card>
  );
}

function OwnerCard({ o, base, copyBrief, lbl }: { o: OwnerInsight; base: number; copyBrief: (() => Promise<boolean>) | null; lbl: (no: string) => string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Card title={o.def.owner} actions={copyBrief && (
      <Button className="h-7 px-2 text-xs" onClick={async () => { await copyBrief(); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>{copied ? 'Copied' : 'Copy brief'}</Button>
    )}>
      <p className="text-sm text-muted">{o.def.what}</p>
      <div className="mt-2 grid grid-cols-3 gap-2 text-sm tnum">
        <div><div className="text-xs text-muted">Members</div><div className="font-display text-xl font-semibold">{o.mentions}</div><div className="text-xs text-muted">{o.detractors} scored 0–8 · {o.promoters} scored 9–10</div></div>
        <div><div className="text-xs text-muted">Their LTR</div><div className={cx('font-display text-xl font-semibold', o.ltr < base && 'text-surveys')}>{o.ltr.toFixed(0)}%</div><div className="text-xs text-muted">all members {base.toFixed(1)}%</div></div>
        <div><div className="text-xs text-muted">LTR points at stake</div><div className="font-display text-xl font-semibold">+{o.points.toFixed(1)}</div><div className="text-xs text-muted">{o.shareOfDetractors.toFixed(0)}% of every 0–8</div></div>
      </div>
      <ul className="mt-2 flex flex-wrap gap-1 text-[11px]">
        {o.evidence.includes('rising') && <li className="rounded-full bg-surveys-soft px-2 py-0.5 font-medium text-surveys">Rising: {o.recent.toFixed(1)} per 100 comments, last 4 weeks vs {o.before.toFixed(1)}</li>}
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

/** The 7–8s: most of the detractor count, often happy members who stopped short of a 9. */
function LukewarmCard({ l, base, benchmark }: { l: NonNullable<ReturnType<typeof buildInsights>['lukewarm']>; base: number; benchmark: number }) {
  return (
    <Card title="The biggest lever: lukewarm 7s and 8s">
      <div className="grid grid-cols-4 gap-3 text-sm tnum max-sm:grid-cols-2">
        <div><div className="text-xs text-muted">Scored 7–8</div><div className="font-display text-2xl font-semibold">{l.n}</div><div className="text-xs text-muted">{l.shareOfDetractors.toFixed(0)}% of all detractors</div></div>
        <div><div className="text-xs text-muted">LTR points at stake</div><div className="font-display text-2xl font-semibold">+{l.points.toFixed(1)}</div><div className="text-xs text-muted">LTR {base.toFixed(1)}% → {(base + l.points).toFixed(1)}% if they were 9s</div></div>
        <div><div className="text-xs text-muted">Said nothing / praised</div><div className="font-display text-2xl font-semibold">{l.noComment} / {l.praise}</div><div className="text-xs text-muted">no complaint to fix: a nudge, not a repair</div></div>
        <div><div className="text-xs text-muted">Two a week</div><div className="font-display text-2xl font-semibold">+{l.twoAWeek.toFixed(1)}</div><div className="text-xs text-muted">points if 2 of the ~{l.perWeek.toFixed(0)} a week became 9s (of ~{l.weeklyN.toFixed(0)} surveys)</div></div>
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
