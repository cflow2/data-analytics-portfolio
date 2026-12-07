import { useMemo } from 'react';
import { useDataset, type Dataset } from './dataset';
import { useSelectedWeek } from '@/hooks/useWeek';
import { useFilters, type Filters } from '@/state/filters';
import { useSettings } from '@/state/settings';
import { byWeek, isGeoFiltered, ltrSurveys, poolWeeks, weekOf, type GeoFilter } from '@/analytics/ltr';
import type { SelectedWeek } from '@/hooks/useWeek';
import { attributeScores, type AttributeScore } from '@/analytics/attributes';
import type { LtrSummary } from '@/lib/ltr';
import type { SurveyRecord } from '@/domain/types';

export interface WeekData {
  ds: Dataset;
  /** the selected week; with `wholeYear`, `cur`, `weekSurveys` and `attrs` pool FW1 through `week.fw` */
  week: SelectedWeek;
  filters: Filters;
  geo: GeoFilter;
  geoFiltered: boolean;
  benchmark: number;
  /** LTR-source surveys matching the geography filter (all weeks) */
  ltr: SurveyRecord[];
  weekly: Map<number, LtrSummary>;
  cur: LtrSummary;
  weekSurveys: SurveyRecord[];
  attrs: AttributeScore[];
  attrsFor: (fw: number) => AttributeScore[];
}

export function useWeekData(): { data: WeekData | undefined; loading: boolean; error: Error | null } {
  const { data: ds, loading, error } = useDataset();
  const week = useSelectedWeek();
  const [filters] = useFilters();
  const benchmark = useSettings((s) => s.benchmark);
  const data = useMemo<WeekData | undefined>(() => {
    if (!ds) return undefined;
    const geo: GeoFilter = { division: filters.division, region: filters.region, district: filters.district, store: filters.store, associate: filters.associate };
    const geoFiltered = isGeoFiltered(geo);
    const ltr = ltrSurveys(ds.surveys, geo, ds.stores);
    const weekly = byWeek(ltr);
    const attrsFor = (fw: number) => attributeScores(ltr.filter((s) => s.fw === fw), ds.attributeWeekly.filter((a) => a.fw === fw), geoFiltered);
    if (week.wholeYear) {
      const fySurveys = ltr.filter((s) => s.fw >= 1 && s.fw <= week.fw);
      return {
        ds, week, filters, geo, geoFiltered, benchmark, ltr, weekly,
        cur: poolWeeks(weekly, 1, week.fw), weekSurveys: fySurveys,
        // Medallia Analytics scores are weekly, so the year uses per-member answers when loaded
        attrs: attributeScores(fySurveys, [], true), attrsFor,
      };
    }
    return {
      ds, week, filters, geo, geoFiltered, benchmark, ltr, weekly,
      cur: weekOf(weekly, week.fw), weekSurveys: ltr.filter((s) => s.fw === week.fw),
      attrs: attrsFor(week.fw), attrsFor,
    };
  }, [ds, week, filters, benchmark]);
  return { data, loading, error };
}
