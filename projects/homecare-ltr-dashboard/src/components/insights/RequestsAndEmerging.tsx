import { useState } from 'react';
import type { RequestRow } from '@/analytics/memberRequests';
import type { EmergingTopic } from '@/analytics/emerging';
import type { SurveyRecord } from '@/domain/types';
import { monthDay } from '@/lib/dates';
import { Card, cx } from '@/components/ui/primitives';
import { RedactedText } from '@/components/data/RedactedText';

function Quote({ s, lbl }: { s: SurveyRecord; lbl: (no: string) => string }) {
  return (
    <li>
      <div className="text-[11px] text-muted tnum">FW{s.fw} · {monthDay(s.date)} · {lbl(s.storeNo)} · score <span className={cx(s.ltr !== null && s.ltr <= 8 && 'font-semibold text-surveys')}>{s.ltr ?? '—'}</span></div>
      <RedactedText recordId={s.id} field="comment" text={s.comment} className="text-xs" />
    </li>
  );
}

/** Top 20 items and services members ask for, with the latest comments behind each. */
export function MemberRequestsCard({ rows, fromFw, toFw, lbl }: { rows: RequestRow[]; fromFw: number; toFw: number; lbl: (no: string) => string }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Card title={`What members ask for · top ${rows.length || 20} · FW${fromFw}–FW${toFw}`} actions={<span className="rounded-full border border-border px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted">WBR · Pilots & product</span>}>
      {rows.length === 0 ? <p className="text-sm text-muted">No comments in this range ask for a service or a program change.</p> : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-[11px] uppercase tracking-wide text-muted">
              <tr><th className="py-1 pr-2">#</th><th className="pr-2">Item or service</th><th className="pr-2">Type</th><th className="pr-2 text-right">Surveys</th><th className="pr-2 text-right">FW{toFw}</th><th className="pr-2 text-right">Last 4 wks</th><th className="pr-2 text-right">From 9–10s</th><th /></tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.id} className="border-t border-border align-top">
                  <td className="py-1 pr-2 tnum text-muted">{i + 1}</td>
                  <td className="pr-2">
                    <div className="font-medium">{r.label}</div>
                    {open === r.id && <ul className="mt-1 space-y-1.5 pb-1">{r.examples.map((s) => <Quote key={s.id} s={s} lbl={lbl} />)}</ul>}
                  </td>
                  <td className="pr-2 text-xs text-muted">{r.kind}</td>
                  <td className="pr-2 text-right tnum font-semibold">{r.surveys}</td>
                  <td className="pr-2 text-right tnum">{r.thisWeek || '—'}</td>
                  <td className="pr-2 text-right tnum">{r.last4 || '—'}</td>
                  <td className="pr-2 text-right tnum">{r.promoterPct === null ? '—' : `${Math.round(r.promoterPct)}%`}</td>
                  <td className="text-right">
                    <button type="button" className="text-xs font-medium text-calls hover:underline" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? null : r.id)}>
                      {open === r.id ? 'Hide' : 'Comments'}<span className="sr-only"> for {r.label}</span>
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-2 text-xs text-muted">A service counts when the comment asks for it or says it wasn’t covered; program items (same associate, arrival window, reminders…) count by their wording. One survey can ask for several things. “From 9–10s”: many asks come from members who are happy and want more.</p>
    </Card>
  );
}

/** Topics this week that no survey mentioned in the four weeks before. */
export function EmergingTopicsCard({ topics, fw, lbl }: { topics: EmergingTopic[]; fw: number; lbl: (no: string) => string }) {
  return (
    <Card title={`Emerging topics · new in FW${fw}`}>
      {topics.length === 0 ? <p className="text-sm text-muted">Nothing new in FW{fw}: every topic members raised was also raised in FW{Math.max(1, fw - 4)}–FW{fw - 1}.</p> : (
        <ul className="space-y-3 text-sm">
          {topics.map((t) => (
            <li key={t.key}>
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-medium">{t.source === 'Comment phrase' ? `“${t.label}”` : t.label}</span>
                <span className="text-xs text-muted">{t.source} · {t.surveys} survey{t.surveys === 1 ? '' : 's'}{t.avgLtr !== null ? ` · avg score ${t.avgLtr.toFixed(1)}` : ''}</span>
              </div>
              <ul className="mt-1 space-y-1.5 border-l-2 border-border pl-2">{t.examples.slice(0, 2).map((s) => <Quote key={s.id} s={s} lbl={lbl} />)}</ul>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-2 text-xs text-muted">New = no survey mentioned it in the four weeks before. Sources: listed member requests, theme details and Medallia topics (one survey is enough), and repeated two-word phrases in comments (two or more surveys).</p>
    </Card>
  );
}
