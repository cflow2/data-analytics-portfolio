import { useState } from 'react';
import { db } from '@/db/db';
import { useDataset } from '@/data/dataset';
import { useSettings } from '@/state/settings';
import { normalizeStoreNo } from '@/domain/geo';
import { followUpDue, type RosterEntry } from '@/domain/tracker';
import { smRoster } from '@/analytics/tracker';
import { monthDay, todayISO } from '@/lib/dates';
import { Button } from '@/components/ui/primitives';

const field = 'h-8 rounded-lg border border-border bg-surface px-2 text-sm';
const saveRoster = (r: RosterEntry[]) => db.kv.put({ key: 'smRoster', value: r });

/** Detractor Tracker settings: the follow-up rule, this device's name (who made an edit) and the store SM roster. */
export function TrackerSettings() {
  const st = useSettings();
  const { data: ds } = useDataset();
  const [name, setName] = useState(st.deviceName);
  const [draft, setDraft] = useState<RosterEntry>({ storeNo: '', sm: '', email: '' });
  const roster = ds?.smRoster ?? [];
  const known = ds ? smRoster([], [...ds.trackerCases.values()], ds.importedFollowups) : new Map();
  const today = todayISO();

  const add = () => {
    const storeNo = normalizeStoreNo(draft.storeNo);
    if (!storeNo || (!draft.sm.trim() && !draft.email.trim())) return;
    void saveRoster([...roster.filter((r) => r.storeNo !== storeNo), { storeNo, sm: draft.sm.trim(), email: draft.email.trim() }].sort((a, b) => a.storeNo.localeCompare(b.storeNo)));
    setDraft({ storeNo: '', sm: '', email: '' });
  };

  return (
    <div className="space-y-3 text-sm">
      <div className="flex flex-wrap items-end gap-4">
        <label className="flex flex-col gap-0.5">
          <span className="text-[11px] font-medium uppercase tracking-wide text-muted">Follow-up due (business days)</span>
          <input type="number" min={1} max={10} value={st.followUpDays} className={`${field} w-28 tnum`}
            onChange={(e) => { const v = Number(e.target.value); if (Number.isInteger(v) && v >= 1 && v <= 10) st.update({ followUpDays: v }); }} />
          <span className="text-xs text-muted">A survey on {monthDay(today)} is due {monthDay(followUpDue(today, st.followUpDays))} (Sat/Sun skipped).</span>
        </label>
        <label className="flex flex-col gap-0.5">
          <span className="text-[11px] font-medium uppercase tracking-wide text-muted">This device's name</span>
          <div className="flex gap-2">
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Work laptop" className={`${field} w-48`} />
            <Button disabled={name.trim() === st.deviceName} onClick={() => st.update({ deviceName: name.trim() })}>Save</Button>
          </div>
          <span className="text-xs text-muted">Recorded with every tracker edit; used when a re-imported Tracker is merged.</span>
        </label>
      </div>

      <div>
        <p className="mb-1 font-medium">Store SM roster</p>
        <p className="mb-2 text-xs text-muted">New cases take the SM and email from here first, then from the latest tracker case or Tracker file row for the store ({known.size} store{known.size === 1 ? '' : 's'} known from files). Stays on this device.</p>
        <div className="flex flex-wrap items-end gap-2">
          <input aria-label="Store number" placeholder="Store #" value={draft.storeNo} onChange={(e) => setDraft({ ...draft, storeNo: e.target.value })} className={`${field} w-24`} />
          <input aria-label="SM name" placeholder="SM name" value={draft.sm} onChange={(e) => setDraft({ ...draft, sm: e.target.value })} className={`${field} w-48`} />
          <input aria-label="SM email" type="email" placeholder="SM email" value={draft.email} onChange={(e) => setDraft({ ...draft, email: e.target.value })} className={`${field} w-64`} />
          <Button variant="primary" onClick={add}>Add / update</Button>
        </div>
        {roster.length > 0 && (
          <table className="mt-2 w-full max-w-2xl text-xs">
            <thead className="text-left text-muted"><tr><th className="py-1">Store</th><th>SM</th><th>Email</th><th /></tr></thead>
            <tbody>
              {roster.map((r) => (
                <tr key={r.storeNo} className="border-t border-border">
                  <td className="py-1 tnum">{r.storeNo}</td><td>{r.sm || '—'}</td><td>{r.email || '—'}</td>
                  <td className="text-right"><Button variant="ghost" icon="trash" aria-label={`Remove store ${r.storeNo}`} onClick={() => void saveRoster(roster.filter((x) => x.storeNo !== r.storeNo))} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
