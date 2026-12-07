import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router';

export type CompareTo = 'prior' | 'avg4' | 'fytd';

export interface Filters {
  fw: number | null;
  /** whole fiscal year to date (FW1 through the latest week), URL fw=fy */
  fy: boolean;
  compare: CompareTo;
  division: string | null;
  region: string | null;
  district: string | null;
  store: string | null;
  associate: string | null;
}

const COMPARES: CompareTo[] = ['prior', 'avg4', 'fytd'];

export function parseFilters(p: URLSearchParams): Filters {
  const fw = Number(p.get('fw'));
  const compare = p.get('cmp') as CompareTo;
  return {
    fw: Number.isInteger(fw) && fw >= 1 && fw <= 53 ? fw : null,
    fy: p.get('fw') === 'fy',
    compare: COMPARES.includes(compare) ? compare : 'prior',
    division: ['NORTH', 'SOUTH', 'WEST'].includes(p.get('div') ?? '') ? p.get('div') : null,
    region: p.get('region') || null,
    district: p.get('district') || null,
    store: p.get('store') || null,
    associate: p.get('assoc') || null,
  };
}

export function serializeFilters(f: Partial<Filters>, base = new URLSearchParams()): URLSearchParams {
  const p = new URLSearchParams(base);
  const set = (k: string, v: string | number | null | undefined, dflt?: string) => {
    if (v === null || v === undefined || v === '' || String(v) === dflt) p.delete(k);
    else p.set(k, String(v));
  };
  if ('fw' in f) set('fw', f.fw);
  if (f.fy) p.set('fw', 'fy');
  else if ('fy' in f && p.get('fw') === 'fy') p.delete('fw');
  if ('compare' in f) set('cmp', f.compare, 'prior');
  if ('division' in f) set('div', f.division);
  if ('region' in f) set('region', f.region);
  if ('district' in f) set('district', f.district);
  if ('store' in f) set('store', f.store);
  if ('associate' in f) set('assoc', f.associate);
  return p;
}

/** Filters live in the URL hash query so every view is linkable and survives reloads. */
export function useFilters(): [Filters, (patch: Partial<Filters>) => void] {
  const [params, setParams] = useSearchParams();
  const filters = useMemo(() => parseFilters(params), [params]);
  const update = useCallback(
    (patch: Partial<Filters>) => {
      // Cascading: division → region → district → store → associate; changing one clears those below it.
      const p = { ...patch };
      if ('division' in p && !('region' in p)) p.region = null;
      if (('division' in p || 'region' in p) && !('district' in p)) p.district = null;
      if (('division' in p || 'region' in p || 'district' in p) && !('store' in p)) p.store = null;
      if (('division' in p || 'region' in p || 'district' in p || 'store' in p) && !('associate' in p)) p.associate = null;
      setParams((prev) => serializeFilters(p, prev), { replace: true });
    },
    [setParams],
  );
  return [filters, update];
}
