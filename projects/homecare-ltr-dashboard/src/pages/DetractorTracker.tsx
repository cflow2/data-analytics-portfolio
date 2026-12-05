import { Fragment, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import * as XLSX from 'xlsx';
import { useWeekData } from '@/data/useWeekData';
import { SCREENS } from '@/screens';
import { db } from '@/db/db';
import {
  caseState, caseStatus, daysOpen, editCase, inbox, logSurvey, mergeFromTracker, resolveConflict, smRoster, trackerKpis, trackerRows, trackerTsv,
  TRACKER_HEADER, type CaseState, type ExportCell,
} from '@/analytics/tracker';
import { FIELD_LABEL, TRACKER_STATUSES, type TrackerCase, type TrackerField } from '@/domain/tracker';
import { storeLabel } from '@/domain/geo';
import { redact } from '@/ingest/redact';
import { monthDay, todayISO } from '@/lib/dates';
import { useSettings } from '@/state/settings';
import { useUi } from '@/state/ui';
import { useEmailEdits, useEmailTemplate } from '@/state/emailTemplate';
import { copyHtml, copyText, downloadBlob } from '@/data/export';
import { KpiCard } from '@/components/ui/KpiCard';
import { PageGate } from '@/components/ui/PageGate';
import { Drawer } from '@/components/ui/Drawer';
import { Icon } from '@/components/ui/Icon';
import { Button, Card, PageHeader, Segmented, Select, cx } from '@/components/ui/primitives';
import { SmEmailDrawer } from '@/components/detractors/SmEmailDrawer';

type Range = '1' | '4' | '13' | 'fytd';
type Show = 'all' | 'open' | 'overdue' | 'contacted';
const ROW_CLS: Record<CaseState, string> = {
  overdue: 'bg-neg-soft', contacted: 'bg-pos-soft', open: 'bg-watch/40',
};
const STATE_LABEL: Record<CaseState, string> = { overdue: 'Overdue', contacted: 'Contacted', open: 'Open' };
const input = 'h-7 w-full min-w-0 rounded border border-border bg-surface px-1.5 text-xs focus:outline-2 focus:outline-calls';

/** The exact words for the shared workbook: the original comment/insights when this device has them, else the stored (redacted) text. */
async function originalsFor(cases: TrackerCase[]) {
  const keys = cases.flatMap((c) => [[c.id, 'comment'], [c.id, 'insights']] as [string, string][]);
  const got = await db.originals.bulkGet(keys);
  const m = new Map<string, string>();
  got.forEach((o) => { if (o) m.set(`${o.recordId}|${o.field}`, o.text); });
  return (c: TrackerCase, f: 'comment' | 'insights') => m.get(`${c.id}|${f}`) ?? c[f];
}

const toDate = (d: string) => { const [y, m, day] = d.split('-').map(Number); return new Date(y, m - 1, day); };

export function DetractorTracker() {
  const s = SCREENS.find((x) => x.path === '/tracker')!;
  const { data, loading, error } = useWeekData();
  const presentation = useUi((x) => x.presentation);
  const followUpDays = useSettings((x) => x.followUpDays);
  const by = useSettings((x) => x.deviceName) || 'This device';
  const [range, setRange] = useState<Range>('4');
  const [show, setShow] = useState<Show>('all');
  const [emailFor, setEmailFor] = useState<string | null>(null);
  const [cardFor, setCardFor] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const emailEdits = useEmailEdits();
  const template = useEmailTemplate();
  const tableRef = useRef<HTMLTableElement>(null);
  const today = todayISO();

  const v = useMemo(() => {
    if (!data) return null;
    const ds = data.ds;
    const fw = data.week.fw;
    const from = range === 'fytd' ? 1 : Math.max(1, fw - Number(range) + 1);
    const surveys = data.ltr.filter((x) => x.fw >= from && x.fw <= fw);
    const ids = new Set(surveys.map((x) => x.id));
    const all = [...ds.trackerCases.values()];
    const cases = all.filter((c) => (ids.has(c.id) || (!data.geoFiltered && c.fw >= from && c.fw <= fw)));
    const waiting = inbox(surveys, ds.trackerCases);
    const roster = smRoster(ds.smRoster, all, ds.importedFollowups);
    const seedable = ds.importedFollowups.filter((f) => f.surveyId && !ds.trackerCases.has(f.surveyId));
    const conflicts = all.filter((c) => c.conflicts?.length);
    const rows = [...cases].sort((a, b) => b.ll.localeCompare(a.ll) || a.storeNo.localeCompare(b.storeNo) || a.id.localeCompare(b.id));
    return { from, fw, cases, rows, waiting, roster, seedable, conflicts, kpi: trackerKpis(cases, waiting.length, today) };
  }, [data, range, today]);

  if (!data || !v) return <><PageHeader title={s.title} subtitle={s.subtitle} /><PageGate screen={s} loading={loading} error={error} empty={false}>{null}</PageGate></>;
  const ds = data.ds;
  const lbl = (no: string) => storeLabel(no, ds.stores);
  const rangeLabel = v.from === v.fw ? `FW${v.fw}` : `FW${v.from}–FW${v.fw}`;
  const now = () => new Date().toISOString();
  const flash = (m: string) => { setMsg(m); window.setTimeout(() => setMsg(null), 4000); };

  const save = (c: TrackerCase, field: TrackerField, value: string) => {
    if (field === 'insights') {
      // Keep the current redaction: the case stores the redacted words; the exact words stay in this device's originals table for the export.
      const red = redact(value).text;
      const next = editCase(c, field, red, by, now());
      if (next === c) return;
      void db.transaction('rw', [db.trackerCases, db.originals], async () => {
        if (red !== value) await db.originals.put({ recordId: c.id, field: 'insights', text: value });
        else await db.originals.delete([c.id, 'insights']);
        await db.trackerCases.put(next);
      });
      return;
    }
    const next = editCase(c, field, value, by, now());
    if (next !== c) void db.trackerCases.put(next);
  };
  const logAll = (list = v.waiting) => {
    const at = now();
    void db.trackerCases.bulkPut(list.map((x) => logSurvey(x, v.roster, by, at, followUpDays))).then(() => flash(`Logged ${list.length} detractor${list.length === 1 ? '' : 's'}.`));
  };
  const seed = () => {
    const m = mergeFromTracker(new Map(ds.trackerCases), v.seedable, 'earlier Tracker import', now(), followUpDays);
    void db.trackerCases.bulkPut(m.cases).then(() => flash(`Brought in ${m.created} row${m.created === 1 ? '' : 's'} from the imported Tracker.`));
  };
  const markExported = (cs: TrackerCase[]) => { const at = now(); void db.trackerCases.bulkPut(cs.map((c) => ({ ...c, exportedAt: at }))); };
  const exportList = () => (show === 'all' ? v.rows : v.rows.filter((c) => caseState(c, today) === show));
  const exportXlsx = async () => {
    const cs = exportList();
    const rows = trackerRows(cs, await originalsFor(cs)).map((r) => r.map((x: ExportCell) => (typeof x === 'object' ? toDate(x.date) : x)));
    const ws = XLSX.utils.aoa_to_sheet([TRACKER_HEADER, ...rows], { cellDates: true, dateNF: 'm/d/yyyy' });
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Detractors');
    downloadBlob(`Detractors_${rangeLabel}.xlsx`, XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    markExported(cs);
  };
  const copyRows = async () => {
    const cs = exportList();
    const ok = await copyText(trackerTsv(trackerRows(cs, await originalsFor(cs))));
    if (ok) markExported(cs);
    flash(ok ? `Copied ${cs.length} row${cs.length === 1 ? '' : 's'} in the Tracker's column order (${TRACKER_HEADER[0]} … ${TRACKER_HEADER[TRACKER_HEADER.length - 1]}). Paste into the Detractors tab.` : 'Copy failed.');
  };

  /** Enter / Shift+Enter moves to the same column in the next / previous row (Tab moves across, as usual). */
  const onKey = (e: KeyboardEvent<HTMLTableElement>) => {
    if (e.key !== 'Enter') return;
    const el = e.target as HTMLElement;
    const col = el.dataset.col, row = Number(el.dataset.row);
    if (!col || Number.isNaN(row) || el.tagName === 'TEXTAREA' && !e.ctrlKey) return;
    e.preventDefault();
    (el as HTMLInputElement).blur?.();
    const nextEl = tableRef.current?.querySelector<HTMLElement>(`[data-col="${col}"][data-row="${row + (e.shiftKey ? -1 : 1)}"]`);
    nextEl?.focus();
  };

  const themes = ds.taxonomy.map((t) => t.name);
  const shown = show === 'all' ? v.rows : v.rows.filter((c) => caseState(c, today) === show);
  const emailSurvey = emailFor ? ds.surveys.find((x) => x.id === emailFor) : undefined;
  const cardCase = cardFor ? ds.trackerCases.get(cardFor) : undefined;
  const k = v.kpi;

  const text = (c: TrackerCase, i: number, field: 'sm' | 'smEmail' | 'insights', label: string, wide = false) => (
    <input key={`${c.id}-${field}-${c[field]}`} defaultValue={c[field]} data-row={i} data-col={field} aria-label={`${label}, survey ${c.id}`}
      className={cx(input, wide && 'min-w-[12rem]')} onBlur={(e) => save(c, field, e.currentTarget.value)} />
  );
  const date = (c: TrackerCase, i: number, field: 'dueDate' | 'contactedOn', label: string) => (
    <input type="date" key={`${c.id}-${field}-${c[field]}`} defaultValue={c[field]} data-row={i} data-col={field} aria-label={`${label}, survey ${c.id}`}
      className={input} onBlur={(e) => save(c, field, e.currentTarget.value)} />
  );
  const pick = (c: TrackerCase, i: number, field: 'status' | 'rootCause', label: string, options: readonly string[]) => (
    <select value={c[field]} data-row={i} data-col={field} aria-label={`${label}, survey ${c.id}`} className={input}
      onChange={(e) => save(c, field, e.currentTarget.value)}>
      <option value="">—</option>
      {c[field] && !options.includes(c[field]) && <option value={c[field]}>{c[field]}</option>}
      {options.map((o) => <option key={o} value={o}>{o}</option>)}
    </select>
  );

  return (
    <>
      <PageHeader title={s.title} subtitle={s.subtitle} />
      <PageGate screen={s} loading={loading} error={error} empty={ds.surveys.length === 0 && ds.trackerCases.size === 0}>
        <div className="space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <Select label="Surveys from" value={range} onChange={setRange} options={[
              { value: '1', label: `This week (FW${v.fw})` },
              { value: '4', label: `Last 4 weeks (FW${Math.max(1, v.fw - 3)}–FW${v.fw})` },
              { value: '13', label: `Last 13 weeks (FW${Math.max(1, v.fw - 12)}–FW${v.fw})` },
              { value: 'fytd', label: `Fiscal year to date (FW1–FW${v.fw})` },
            ]} />
            {v.seedable.length > 0 && (
              <Button onClick={seed} icon="upload">Bring in {v.seedable.length} row{v.seedable.length === 1 ? '' : 's'} from your imported Tracker</Button>
            )}
            <p className="text-xs text-muted">Edits save on this device as you go{by !== 'This device' ? ` (as ${by})` : ' (set a device name in Settings)'}. Follow-up Due = survey date + {followUpDays} business days.</p>
            {msg && <p role="status" className="text-sm font-medium text-calls">{msg}</p>}
          </div>

          <div className="grid grid-cols-5 gap-3">
            <KpiCard label={`Open · ${rangeLabel}`} value={<>{k.open}<span className="font-sans text-sm font-normal text-muted"> of {k.cases}</span></>} sub="logged, no documented contact yet" />
            <KpiCard label="Overdue" value={<span className={cx(k.overdue > 0 && 'text-surveys')}>{k.overdue}</span>} sub="past Follow-up Due" />
            <KpiCard label="Not yet logged" value={<span className={cx(k.notLogged > 0 && 'text-surveys')}>{k.notLogged}</span>} sub="0–8 surveys in the inbox" />
            <KpiCard label="Contacted" value={k.contactedPct === null ? '—' : `${Math.round(k.contactedPct)}%`} n={k.cases} sub={`${k.cases - k.open} of ${k.cases} logged cases`} />
            <KpiCard label="Median days to contact" value={k.medianDaysToContact === null ? '—' : String(k.medianDaysToContact)} sub={k.timed ? `${k.timed} case${k.timed === 1 ? '' : 's'} with Contacted On` : 'fill Contacted On to time cases'} />
          </div>

          <Card title={`New detractors · ${v.waiting.length} not yet logged`}
            actions={v.waiting.length > 0 ? <Button variant="primary" onClick={() => logAll()}>Log all {v.waiting.length}</Button> : undefined}>
            {v.waiting.length === 0 ? <p className="text-sm text-muted">Every 0–8 survey in {rangeLabel} is logged.</p> : (
              <ul className="max-h-72 divide-y divide-border overflow-auto" aria-label="New detractors, newest first">
                {v.waiting.map((x) => (
                  <li key={x.id} className="flex items-start gap-3 py-1.5 text-sm">
                    <span className="w-12 shrink-0 tnum text-muted">{monthDay(x.date)}</span>
                    <span className={cx('w-6 shrink-0 text-right font-semibold tnum', (x.ltr ?? 9) <= 6 && 'text-surveys')}>{x.ltr}</span>
                    <span className="w-44 shrink-0 truncate">{lbl(x.storeNo)}</span>
                    <span className="min-w-0 flex-1 truncate text-muted" title={x.comment}>{x.comment || '(no comment)'}</span>
                    <Button onClick={() => logAll([x])} aria-label={`Log survey ${x.id}`}>Log</Button>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {v.conflicts.length > 0 && (
            <Card title={`Changed in both places · ${v.conflicts.reduce((n, c) => n + (c.conflicts?.length ?? 0), 0)}`}>
              <p className="mb-2 text-xs text-muted">These fields changed in the app and in the re-imported Tracker since the last sync. Pick the value to keep.</p>
              <ul className="space-y-1.5 text-sm">
                {v.conflicts.flatMap((c) => (c.conflicts ?? []).map((x) => (
                  <li key={`${c.id}-${x.field}`} className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{lbl(c.storeNo)} · {monthDay(c.ll)} · {FIELD_LABEL[x.field]}</span>
                    <Button onClick={() => void db.trackerCases.put(resolveConflict(c, x.field, 'app', by, now()))}>Keep app: {x.app || '(blank)'}</Button>
                    <Button onClick={() => void db.trackerCases.put(resolveConflict(c, x.field, 'file', by, now()))}>Use {x.fileName}: {x.file || '(blank)'}</Button>
                  </li>
                )))}
              </ul>
            </Card>
          )}

          <Card title={`Tracker · ${shown.length} case${shown.length === 1 ? '' : 's'}`}
            actions={<div className="flex flex-wrap items-center gap-2">
              <Segmented label="Show" value={show} onChange={setShow} options={[{ value: 'all', label: 'All' }, { value: 'open', label: 'Open' }, { value: 'overdue', label: 'Overdue' }, { value: 'contacted', label: 'Contacted' }]} />
              <Button icon="copy" onClick={() => void copyRows()} disabled={!shown.length}>Copy rows</Button>
              <Button icon="download" onClick={() => void exportXlsx()} disabled={!shown.length}>Export .xlsx</Button>
            </div>}>
            {v.rows.length === 0 ? <p className="text-sm text-muted">No cases logged in {rangeLabel} yet. Log detractors from the inbox above{v.seedable.length ? ', or bring in the rows from your imported Tracker' : ''}.</p> : (
              <div className="max-h-[640px] overflow-auto">
                <table ref={tableRef} onKeyDown={onKey} className="w-full border-separate border-spacing-0 text-xs">
                  <thead className="sticky top-0 z-10 bg-surface text-left text-[11px] uppercase tracking-wide text-muted">
                    <tr>
                      {['LL', 'Store', 'Score', 'Comment', 'Survey ID', ...(presentation ? [] : ['SM', 'SM email']), 'Status', 'Root Cause', 'Follow-up Due', 'Contacted On', 'Days Open', 'Insights', ''].map((h) => (
                        <th key={h || 'actions'} scope="col" className="border-b border-border px-1.5 py-1 font-medium">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((c, i) => {
                      const st = caseState(c, today);
                      const d = daysOpen(c, today);
                      return (
                        <tr key={c.id} className={ROW_CLS[st]}>
                          <td className="whitespace-nowrap px-1.5 py-1 tnum">{monthDay(c.ll)}<span className="sr-only"> {STATE_LABEL[st]}</span></td>
                          <td className="max-w-[10rem] truncate px-1.5 py-1" title={lbl(c.storeNo)}>{lbl(c.storeNo)}</td>
                          <td className={cx('px-1.5 py-1 text-right font-semibold tnum', c.score <= 6 && 'text-surveys')}>{c.score}</td>
                          <td className="max-w-[16rem] truncate px-1.5 py-1 text-muted" title={c.comment}>{c.comment || '—'}</td>
                          <td className="whitespace-nowrap px-1.5 py-1 tnum text-muted">{c.id}</td>
                          {!presentation && <td className="w-32 px-1 py-1">{text(c, i, 'sm', 'SM')}</td>}
                          {!presentation && <td className="w-40 px-1 py-1">{text(c, i, 'smEmail', 'SM email')}</td>}
                          <td className="w-44 px-1 py-1">{pick(c, i, 'status', 'Status', TRACKER_STATUSES)}</td>
                          <td className="w-40 px-1 py-1">{pick(c, i, 'rootCause', 'Root Cause', themes)}</td>
                          <td className="w-32 px-1 py-1">{date(c, i, 'dueDate', 'Follow-up Due')}</td>
                          <td className="w-32 px-1 py-1">{date(c, i, 'contactedOn', 'Contacted On')}</td>
                          <td className={cx('px-1.5 py-1 text-right tnum', st === 'overdue' && 'font-semibold text-surveys')}>{d ?? ''}</td>
                          <td className="px-1 py-1">{text(c, i, 'insights', 'Insights', true)}</td>
                          <td className="whitespace-nowrap px-1 py-1">
                            <div className="flex gap-1">
                              {!presentation && (
                                <button type="button" onClick={() => setEmailFor(c.id)} aria-label={`Email SM about survey ${c.id}`} disabled={!ds.surveys.some((x) => x.id === c.id)}
                                  className="inline-flex h-7 items-center gap-1 rounded-lg border border-calls bg-calls px-2 text-xs font-medium text-white hover:opacity-90 disabled:opacity-40 dark:text-[#0d1524]">
                                  <Icon name="mail" size={14} />Email SM
                                </button>
                              )}
                              <button type="button" onClick={() => setCardFor(c.id)} aria-label={`Detractor card for survey ${c.id}`}
                                className="inline-flex h-7 items-center rounded-lg border border-border px-2 text-xs font-medium hover:bg-surface-2">Card</button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <p className="mt-2 text-[11px] text-muted">
                  Rows: <span className="rounded bg-neg-soft px-1">red</span> overdue, <span className="rounded bg-watch/40 px-1">amber</span> open, <span className="rounded bg-pos-soft px-1">green</span> contacted.
                  Tab moves across; Enter moves down a column. A Contacted On date marks the case Documented.
                </p>
              </div>
            )}
          </Card>
        </div>
      </PageGate>
      {emailSurvey && !presentation && (
        <SmEmailDrawer survey={emailSurvey} ds={ds} rootCause={null} edits={emailEdits.get(emailSurvey.id) ?? {}} template={template} onClose={() => setEmailFor(null)} />
      )}
      {cardCase && <DetractorCard c={cardCase} store={lbl(cardCase.storeNo)} today={today} showSm={!presentation} onClose={() => setCardFor(null)} />}
    </>
  );
}

const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** One case on a card the user can copy into an email or Teams, or print. Uses the redacted comment (no customer names). */
function DetractorCard({ c, store, today, showSm, onClose }: { c: TrackerCase; store: string; today: string; showSm: boolean; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const status = caseStatus(c);
  const lines: [string, string][] = [
    ['Survey date', monthDay(c.ll)], ['Store', store], ['Region', c.region], ['Score', String(c.score)], ['Survey ID', c.id],
    ...(showSm ? [['SM', c.sm || '—'] as [string, string]] : []),
    ['Status', c.status || '—'], ['Root cause', c.rootCause || '—'], ['Follow-up due', c.dueDate ? monthDay(c.dueDate) : '—'],
    ['Contacted on', c.contactedOn ? monthDay(c.contactedOn) : '—'], ['Follow-up', status === 'Documented' ? 'Documented' : `${STATE_LABEL[caseState(c, today)]} · ${daysOpen(c, today)} day(s)`],
  ];
  const plain = ['HomeCare+ detractor', ...lines.map(([a, b]) => `${a}: ${b}`), `Comment: ${c.comment || '—'}`, ...(c.insights ? [`Insights: ${c.insights}`] : [])].join('\n');
  const html = `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:13px;border:1px solid #ccc;border-radius:8px;padding:12px;max-width:520px">
<div style="font-weight:600;font-size:15px;margin-bottom:6px">HomeCare+ detractor · ${esc(store)}</div>
<table style="border-collapse:collapse">${lines.map(([a, b]) => `<tr><td style="color:#666;padding:2px 12px 2px 0">${esc(a)}</td><td style="padding:2px 0">${esc(b)}</td></tr>`).join('')}</table>
<p style="margin:8px 0 0"><b>Comment</b><br>${esc(c.comment || '—')}</p>${c.insights ? `<p style="margin:8px 0 0"><b>Insights</b><br>${esc(c.insights)}</p>` : ''}</div>`;
  const print = () => {
    const w = window.open('', '_blank', 'width=640,height=720');
    if (!w) return;
    w.document.write(`<!doctype html><title>Detractor ${esc(c.id)}</title><body style="margin:24px">${html}</body>`);
    w.document.close(); w.focus(); w.print();
  };
  return (
    <Drawer title="Detractor card" subtitle={`${store} · survey ${c.id}`} onClose={onClose} width={560}>
      <div className="rounded-xl border border-border p-4 text-sm" data-testid="detractor-card">
        <dl className="grid grid-cols-[9rem_1fr] gap-y-1">
          {lines.map(([a, b]) => <Fragment key={a}><dt className="text-muted">{a}</dt><dd>{b}</dd></Fragment>)}
        </dl>
        <p className="mt-3 text-muted">Comment</p>
        <p>{c.comment || '—'}</p>
        {c.insights && <><p className="mt-3 text-muted">Insights</p><p>{c.insights}</p></>}
      </div>
      <div className="mt-3 flex gap-2">
        <Button variant="primary" icon="copy" onClick={() => void copyHtml(html, plain).then((ok) => setCopied(ok))}>{copied ? 'Copied' : 'Copy card'}</Button>
        <Button onClick={print}>Print</Button>
      </div>
    </Drawer>
  );
}
