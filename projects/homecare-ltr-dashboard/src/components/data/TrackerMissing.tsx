import { useDataset } from '@/data/dataset';
import { countsForLtr } from '@/domain/survey';

/**
 * LTR comes from the survey responses (Medallia Responses export or the LTR Tracker). When neither is loaded, say so
 * plainly — and catch the common cause: a Tracker saved as .csv keeps only one sheet (the Detractors tab), so it
 * imports as a follow-up file with no surveys.
 */
export function useTrackerMissing(): { other: number; csvTracker: string | null } | null {
  const { data } = useDataset();
  if (!data) return null;
  if (data.surveys.some(countsForLtr)) return null;
  const other = data.surveys.length;
  const csv = data.files.find((f) => /ltr[\s_-]*tracker/i.test(f.name) && f.kind !== 'tracker');
  if (!other && !csv) return null;
  return { other, csvTracker: csv?.name ?? null };
}

export function TrackerMissingNote({ className }: { className?: string }) {
  const m = useTrackerMissing();
  if (!m) return null;
  return (
    <div role="note" className={className ?? 'mt-3 max-w-xl rounded-lg border border-watch-ink/40 bg-watch px-3 py-2 text-left text-sm text-watch-ink'}>
      <strong>No survey responses with LTR are loaded, so there’s no LTR to show.</strong>{' '}
      {m.other > 0 && <>{m.other.toLocaleString('en-US')} comment rows are loaded (e.g. from the Commentary export); they add comments only. </>}
      {m.csvTracker && <>“{m.csvTracker}” was read as a detractor follow-up file: saving the Tracker as .csv keeps only one sheet (the Detractors tab). </>}
      Upload the <strong>Medallia Responses export</strong> or the original <strong>LTR_Tracker .xlsx</strong> on the Data Manager.
    </div>
  );
}
