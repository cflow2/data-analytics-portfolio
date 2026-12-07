import { useMemo, useState } from 'react';
import { useWeekData } from '@/data/useWeekData';
import { SCREENS } from '@/screens';
import { db } from '@/db/db';
import { useLive } from '@/hooks/useLive';
import { candidateOf, pickRecognitions, writeRecognition, type Candidate } from '@/analytics/recognition';
import type { AppointmentRecord } from '@/domain/types';
import { normalizeApptId } from '@/ingest/normalize';
import { DEFAULT_BEHAVIOR, type RecognitionRecord, type RecognitionStatus } from '@/domain/recognition';
import { storeCity, storeLabel } from '@/domain/geo';
import { monthDay, todayISO } from '@/lib/dates';
import { copyText } from '@/data/export';
import { useSettings } from '@/state/settings';
import { KpiCard } from '@/components/ui/KpiCard';
import { PageGate } from '@/components/ui/PageGate';
import { Button, Card, PageHeader, Select, cx } from '@/components/ui/primitives';
import { RedactedText } from '@/components/data/RedactedText';

type Range = 'week' | '4' | 'fytd';
const MAX = 2000;

export function Invested() {
  const sc = SCREENS.find((x) => x.path === '/invested')!;
  const { data, loading, error } = useWeekData();
  const by = useSettings((x) => x.deviceName) || 'This device';
  const [range, setRange] = useState<Range>('week');
  const [howMany, setHowMany] = useState('5');
  const [unnamed, setUnnamed] = useState(false);
  const saved = useLive(() => db.recognitions.toArray(), []);
  const records = useMemo(() => new Map((saved.data ?? []).map((r) => [r.id, r])), [saved.data]);

  const v = useMemo(() => {
    if (!data) return null;
    const fw = data.week.fw;
    const from = range === 'fytd' || data.week.wholeYear ? 1 : range === '4' ? Math.max(1, fw - 3) : fw;
    const surveys = data.ltr.filter((s) => s.fw >= from && s.fw <= fw);
    const done = new Set([...records.values()].filter((r) => r.status !== 'Drafted').map((r) => r.id));
    const hasAppts = data.ds.appointments.size > 0;
    // Recognition needs the associate: by default only surveys the appointment file links to an Associate Name.
    const pool = unnamed || !hasAppts ? surveys : surveys.filter((s) => !!s.associate);
    const picks = pickRecognitions(pool, data.ds.tags, Number(howMany), done);
    const noName = surveys.filter((s) => !s.associate && candidateOf(s, data.ds.tags.get(s.id))).length;
    const promoterComments = surveys.filter((s) => s.ltr !== null && s.ltr >= 9 && s.comment.trim()).length;
    const eligible = surveys.filter((s) => candidateOf(s, data.ds.tags.get(s.id))).length;
    // An associate's latest sent recognition, to avoid recognizing the same person twice in a row.
    const lastSent = new Map<string, string>();
    for (const r of records.values()) if (r.status === 'Sent' && r.sentOn && (!lastSent.get(r.associate) || r.sentOn > lastSent.get(r.associate)!)) lastSent.set(r.associate, r.sentOn);
    return { fw, from, picks, promoterComments, eligible, lastSent, hasAppts, noName };
  }, [data, range, howMany, records, unnamed]);

  if (!data || !v) return <><PageHeader title={sc.title} subtitle={sc.subtitle} /><PageGate screen={sc} loading={loading} error={error} empty={false}>{null}</PageGate></>;
  const rangeLabel = v.from === v.fw ? `FW${v.fw}` : `FW${v.from}–FW${v.fw}`;
  const history = [...records.values()].filter((r) => r.status !== 'Drafted').sort((a, b) => (b.sentOn ?? b.updatedAt).localeCompare(a.sentOn ?? a.updatedAt));
  const sentFy = history.filter((r) => r.status === 'Sent').length;

  return (
    <>
      <PageHeader title={sc.title} subtitle={sc.subtitle} />
      <PageGate screen={sc} loading={loading} error={error} empty={data.ltr.length === 0}>
        <div className="space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <Select label="Surveys from" value={data.week.wholeYear ? 'fytd' : range} onChange={setRange} options={[
              { value: 'week', label: `FW${v.fw}` },
              { value: '4', label: `Last 4 weeks (FW${Math.max(1, v.fw - 3)}–FW${v.fw})` },
              { value: 'fytd', label: `Fiscal year to date (FW1–FW${v.fw})` },
            ]} />
            <Select label="Suggest" value={howMany} onChange={setHowMany} options={[{ value: '3', label: 'Top 3' }, { value: '5', label: 'Top 5' }, { value: '10', label: 'Top 10' }]} />
            {v.hasAppts && <label className="flex items-center gap-2 pb-1 text-xs"><input type="checkbox" checked={unnamed} onChange={(e) => setUnnamed(e.target.checked)} />Include surveys with no associate ({v.noName})</label>}
            <p className="max-w-xl text-xs text-muted">Picked from 9–10 surveys with a comment and no complaint: a 10, specific things the associate did, the member naming them, and what it meant for HomeCare+ (recommend, renew, value, peace of mind) score higher. One per associate.</p>
          </div>

          <div className="grid grid-cols-4 gap-3">
            <KpiCard label={`Promoter comments · ${rangeLabel}`} value={String(v.promoterComments)} sub="9–10 with a comment" />
            <KpiCard label="Worth recognizing" value={String(v.eligible)} sub="specific, no complaint in the comment" />
            <KpiCard label="Suggested" value={String(v.picks.length)} sub={v.picks.some((c) => !c.associate) ? 'some need the appointment file for a name' : 'best first, one per associate'} />
            <KpiCard label="InVesteds sent" value={String(sentFy)} sub="marked sent on this device" />
          </div>

          {!v.hasAppts && <div role="note" className="rounded-xl border border-watch-ink bg-watch px-3 py-2 text-sm"><strong>Load the appointment file</strong> (Data Manager) to know who to recognize. The app matches each survey to its appointment by Appointment ID (or Job ID) and takes the <strong>Associate Name</strong> column. Until then the recognitions say [Associate name].</div>}
          {v.hasAppts && v.noName > 0 && !unnamed && <p className="text-xs text-muted">{v.noName} survey{v.noName === 1 ? '' : 's'} worth recognizing {v.noName === 1 ? 'has' : 'have'} no associate: the Appointment ID isn’t in the appointment file, or the appointment has no Associate Name (unassigned or cancelled). Load a wider appointment file or tick “Include surveys with no associate”.</p>}

          <Card title="How to post it in InVested">
            <ol className="list-decimal space-y-0.5 pl-5 text-sm">
              <li>In InVested, search the associate under <strong>Who do you want to recognize?</strong> and choose <strong>Crushed It!</strong></li>
              <li><strong>Select a Behavior</strong>: the one shown on the card (usually {DEFAULT_BEHAVIOR}).</li>
              <li>Click <strong>Copy recognition</strong> here and paste it into <strong>Comments</strong> (2,000 characters max).</li>
              <li>Tick <strong>Send copy to manager</strong>, send it, then click <strong>Mark as sent</strong> here.</li>
            </ol>
          </Card>

          {v.picks.length === 0 ? <Card title="Suggestions"><p className="text-sm text-muted">No 9–10 comment in {rangeLabel} is specific enough to recognize (or they’re all sent or skipped). Try a wider range.</p></Card> : (
            <div className="space-y-3">
              {v.picks.map((c, i) => (
                <RecognitionCard key={c.s.id} rank={i + 1} c={c} appt={apptFor(c.s, data.ds.appointments)} rec={records.get(c.s.id)} by={by} lastSent={c.associate ? v.lastSent.get(c.associate) : undefined}
                  store={storeLabel(c.s.storeNo, data.ds.stores)} city={storeCity(c.s.storeNo, data.ds.stores)} />
              ))}
            </div>
          )}

          <Card title={`Sent and skipped · ${history.length}`}>
            {history.length === 0 ? <p className="text-sm text-muted">Nothing marked yet.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-left text-[11px] uppercase tracking-wide text-muted"><tr><th className="py-1 pr-2">Survey</th><th className="pr-2">Associate</th><th className="pr-2">Store</th><th className="pr-2">Score</th><th className="pr-2">Status</th><th className="pr-2">Behavior</th><th /></tr></thead>
                  <tbody>
                    {history.map((r) => (
                      <tr key={r.id} className="border-t border-border">
                        <td className="py-1 pr-2 tnum">{monthDay(r.date)} · FW{r.fw}</td>
                        <td className="pr-2">{r.associate || '—'}</td>
                        <td className="pr-2">{storeLabel(r.storeNo, data.ds.stores)}</td>
                        <td className="pr-2 tnum">{r.score}</td>
                        <td className="pr-2">{r.status}{r.sentOn ? ` ${monthDay(r.sentOn)}` : ''}</td>
                        <td className="pr-2 text-xs">{r.behavior}</td>
                        <td className="whitespace-nowrap text-right">
                          <Button variant="ghost" icon="copy" onClick={() => void copyText(r.text)} aria-label={`Copy recognition for survey ${r.id}`}>Copy</Button>
                          <Button variant="ghost" onClick={() => void db.recognitions.put({ ...r, status: 'Drafted', sentOn: undefined, updatedAt: new Date().toISOString(), updatedBy: by })}>Undo</Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      </PageGate>
    </>
  );
}

/** The appointment-file row a survey was matched to (Appointment ID first, then Job ID). */
function apptFor(s: Candidate['s'], appts: Map<string, AppointmentRecord>): { a: AppointmentRecord; via: 'Appointment ID' | 'Job ID' } | null {
  const a = s.appointmentId ? appts.get(normalizeApptId(s.appointmentId)) : undefined;
  if (a) return { a, via: 'Appointment ID' };
  if (s.jobId) { const j = s.jobId.trim().toUpperCase(); for (const x of appts.values()) if (x.jobId?.trim().toUpperCase() === j) return { a: x, via: 'Job ID' }; }
  return null;
}

function RecognitionCard({ rank, c, rec, by, store, city, lastSent, appt }: { appt: ReturnType<typeof apptFor>; rank: number; c: Candidate; rec?: RecognitionRecord; by: string; store: string; city: string; lastSent?: string }) {
  const [includeQuote, setIncludeQuote] = useState(true);
  const generated = writeRecognition(c, { includeQuote, storeCity: city || undefined });
  const [text, setText] = useState<string | null>(null);
  const [behavior, setBehavior] = useState(rec?.behavior ?? DEFAULT_BEHAVIOR);
  const [msg, setMsg] = useState<string | null>(null);
  const current = text ?? rec?.text ?? generated;

  const save = (status: RecognitionStatus, patch: Partial<RecognitionRecord> = {}) => db.recognitions.put({
    id: c.s.id, fw: c.s.fw, date: c.s.date, storeNo: c.s.storeNo, associate: c.associate ?? '', score: c.s.ltr ?? 0,
    behavior, text: current, status, updatedAt: new Date().toISOString(), updatedBy: by, demo: c.s.source === 'demo' || undefined, ...patch,
  });
  const flash = (m: string) => { setMsg(m); window.setTimeout(() => setMsg(null), 3000); };

  return (
    <Card title={<span className="flex flex-wrap items-center gap-2">
      <span className="tnum text-muted">#{rank}</span>
      <span>{c.associate ?? 'Associate unknown'}</span>
      <span className="text-xs font-normal text-muted">{store} · {monthDay(c.s.date)} · FW{c.s.fw}</span>
      <span className="rounded-full bg-pos-soft px-2 py-0.5 text-xs font-semibold">{c.s.ltr}</span>
    </span>} actions={<span className="text-xs text-muted">impact score {c.score}</span>}>
      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <div className="flex flex-wrap gap-1">
            {c.why.map((w) => <span key={w} className={cx('rounded-full border px-2 py-0.5 text-[11px]', /not in the appointment/.test(w) ? 'border-surveys text-surveys' : 'border-border')}>{w}</span>)}
            {lastSent && <span className="rounded-full border border-watch-ink px-2 py-0.5 text-[11px] text-watch-ink">Recognized {monthDay(lastSent)}</span>}
          </div>
          <p className="text-xs text-muted" data-testid="assoc-source">
            {appt?.a.associate
              ? <>Associate Name from the appointment file, matched by {appt.via} {appt.via === 'Appointment ID' ? appt.a.id : appt.a.jobId}{appt.a.associateId ? ` · Assigned Associate ${appt.a.associateId}` : ''}{appt.a.date ? ` · visit ${monthDay(appt.a.date)}` : ''}{appt.a.status ? ` · ${appt.a.status.toLowerCase()}` : ''}</>
              : appt ? <>The appointment ({appt.via} {appt.via === 'Appointment ID' ? appt.a.id : appt.a.jobId}) has no Associate Name{appt.a.associateId ? ` (Assigned Associate ${appt.a.associateId})` : ''}: fill the name in the text before posting.</>
              : <>No appointment-file row for this survey{c.s.appointmentId ? ` (Appointment ID ${c.s.appointmentId})` : ''}: fill the name in the text before posting.</>}
          </p>
          <p className="text-[11px] font-medium uppercase tracking-wide text-muted">What the member said</p>
          <RedactedText recordId={c.s.id} field="comment" text={c.s.comment} className="text-sm" />
        </div>
        <div className="space-y-2">
          <label className="flex flex-col gap-0.5 text-sm">
            <span className="text-[11px] font-medium uppercase tracking-wide text-muted">Behavior</span>
            <input value={behavior} onChange={(e) => setBehavior(e.target.value)} className="h-8 rounded-lg border border-border bg-surface px-2" />
          </label>
          <label className="flex flex-col gap-0.5 text-sm">
            <span className="flex justify-between text-[11px] font-medium uppercase tracking-wide text-muted"><span>Comments (InVested)</span><span className={cx('tnum', current.length > MAX && 'text-surveys')}>{MAX - current.length} left</span></span>
            <textarea value={current} rows={9} maxLength={MAX} onChange={(e) => setText(e.target.value)} onBlur={() => { if (text !== null && text !== (rec?.text ?? generated)) void save(rec?.status ?? 'Drafted'); }}
              aria-label={`InVested recognition for ${c.associate ?? 'the associate'}`} className="rounded-lg border border-border bg-surface p-2 text-sm leading-relaxed" />
          </label>
          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" checked={includeQuote} onChange={(e) => { setIncludeQuote(e.target.checked); setText(null); }} />
            Include the member’s words (redacted; left out when the comment has a redaction)
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" icon="copy" onClick={() => void copyText(current).then((ok) => { flash(ok ? 'Copied. Paste it into InVested Comments.' : 'Copy failed.'); if (ok && !rec) void save('Drafted'); })}>Copy recognition</Button>
            <Button onClick={() => void save('Sent', { sentOn: todayISO() }).then(() => flash('Marked as sent.'))}>Mark as sent</Button>
            <Button variant="ghost" onClick={() => void save('Skipped')}>Skip</Button>
            {(text !== null || rec?.text) && <Button variant="ghost" onClick={() => { setText(null); if (rec) void db.recognitions.put({ ...rec, text: generated }); }}>Reset text</Button>}
            {msg && <span role="status" className="text-xs font-medium text-calls">{msg}</span>}
          </div>
        </div>
      </div>
    </Card>
  );
}
