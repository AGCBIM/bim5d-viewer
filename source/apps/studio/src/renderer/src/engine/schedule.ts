/**
 * Schedule model (studio/schedule.json) — baselines + actuals per activity.
 * Importers for P6 XML / XER / MS Project XML / Excel-CSV live in schedule-import.ts.
 */
import type { Discipline, ElementRecord } from '@b5d/schema/types';

export type Profile = 'linear' | 'front' | 'back';
/** How linked elements appear in the 4D simulation. */
export type Appearance = 'build' | 'temporary' | 'demolish';

export interface Activity {
  activityId: string;
  name: string;
  wbs: string;
  discipline: Discipline | '';
  zone: string;
  level: string;
  durationDays: number;
  predecessors: string[];
  baselines: Record<string, { start: string; finish: string }>;
  actualStart: string | null;
  actualFinish: string | null;
  percentComplete: number;
  profile?: Profile;
  appearance?: Appearance;
  /** 'revit' = created from element AGC_Activity* parameters, 'import' = from a schedule file. */
  origin?: 'revit' | 'import' | 'manual';
}

export interface ScheduleDoc {
  schemaVersion: '0.1';
  source: string;
  dataDate: string | null;
  baselines: { id: string; label: string }[];
  activities: Activity[];
}

export const REVIT_BASELINE = 'B0';

export function emptySchedule(): ScheduleDoc {
  return { schemaVersion: '0.1', source: '', dataDate: null, baselines: [{ id: REVIT_BASELINE, label: 'Baseline' }], activities: [] };
}

export function parseSchedule(text: string | undefined): ScheduleDoc {
  if (!text) return emptySchedule();
  const r = JSON.parse(text) as Partial<ScheduleDoc>;
  const s = emptySchedule();
  s.source = r.source ?? '';
  s.dataDate = r.dataDate ?? null;
  if (Array.isArray(r.baselines) && r.baselines.length) s.baselines = r.baselines;
  s.activities = (r.activities ?? []).map((a) => ({
    ...a,
    predecessors: a.predecessors ?? [],
    baselines: a.baselines ?? {},
    actualStart: a.actualStart ?? null,
    actualFinish: a.actualFinish ?? null,
    percentComplete: Number(a.percentComplete ?? 0),
    zone: a.zone ?? '', level: a.level ?? '', wbs: a.wbs ?? '', discipline: a.discipline ?? '',
    durationDays: Number(a.durationDays ?? 0),
  }));
  return s;
}

export const serializeSchedule = (s: ScheduleDoc) => JSON.stringify(s, null, 2) + '\n';

// ---------------------------------------------------------------- dates

const DAY = 86_400_000;
export const toT = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
export const toIso = (t: number) => new Date(t).toISOString().slice(0, 10);
export const addDays = (iso: string, n: number) => toIso(toT(iso) + n * DAY);
/** Calendar days from a to b inclusive (a ≤ b → ≥ 1). */
export const spanDays = (a: string, b: string) => Math.round((toT(b) - toT(a)) / DAY) + 1;
export const daysBetween = (a: string, b: string) => Math.round((toT(b) - toT(a)) / DAY);

/**
 * Activities derived from the elements' AGC_ActivityID / Name / PlannedStart / PlannedEnd parameters
 * (window = earliest start → latest end over the activity's elements), as baseline B0.
 */
export function activitiesFromElements(elements: ElementRecord[]): Activity[] {
  const by = new Map<string, Activity>();
  const discCount = new Map<string, Map<string, number>>();
  for (const e of elements) {
    const a = e.activity;
    if (!a?.id) continue;
    let act = by.get(a.id);
    if (!act) {
      act = { activityId: a.id, name: a.name ?? '', wbs: '', discipline: '', zone: '', level: '', durationDays: 0, predecessors: [], baselines: {}, actualStart: null, actualFinish: null, percentComplete: 0, origin: 'revit' };
      by.set(a.id, act);
    }
    if (!act.name && a.name) act.name = a.name;
    const b = act.baselines[REVIT_BASELINE];
    if (a.plannedStart || a.plannedEnd) {
      const s = a.plannedStart ?? a.plannedEnd!, f = a.plannedEnd ?? a.plannedStart!;
      act.baselines[REVIT_BASELINE] = b ? { start: s < b.start ? s : b.start, finish: f > b.finish ? f : b.finish } : { start: s, finish: f };
    }
    const dc = discCount.get(a.id) ?? new Map<string, number>();
    dc.set(e.discipline, (dc.get(e.discipline) ?? 0) + 1);
    discCount.set(a.id, dc);
  }
  for (const act of by.values()) {
    const b = act.baselines[REVIT_BASELINE];
    if (b) act.durationDays = spanDays(b.start, b.finish);
    const dc = discCount.get(act.activityId);
    if (dc) act.discipline = [...dc.entries()].sort((x, y) => y[1] - x[1])[0]![0] as Discipline;
  }
  return [...by.values()].sort((x, y) => (x.baselines[REVIT_BASELINE]?.start ?? '9').localeCompare(y.baselines[REVIT_BASELINE]?.start ?? '9') || x.activityId.localeCompare(y.activityId));
}

/**
 * The working schedule: the saved schedule.json plus any activity that only exists in the element
 * parameters (added with origin 'revit'). Saved activities win; missing B0 dates are filled from Revit.
 */
export function effectiveSchedule(doc: ScheduleDoc, elements: ElementRecord[]): ScheduleDoc {
  const fromRevit = activitiesFromElements(elements);
  const have = new Map(doc.activities.map((a) => [a.activityId, a]));
  const acts = doc.activities.map((a) => {
    const r = fromRevit.find((x) => x.activityId === a.activityId);
    if (r && !a.baselines[REVIT_BASELINE] && r.baselines[REVIT_BASELINE]) return { ...a, baselines: { ...a.baselines, [REVIT_BASELINE]: r.baselines[REVIT_BASELINE]! } };
    return a;
  });
  for (const r of fromRevit) if (!have.has(r.activityId)) acts.push(r);
  const baselines = doc.baselines.some((b) => b.id === REVIT_BASELINE) ? doc.baselines : [{ id: REVIT_BASELINE, label: 'Baseline' }, ...doc.baselines];
  return { ...doc, baselines, activities: acts };
}

export type ActState = 'notStarted' | 'inProgress' | 'complete' | 'delayed' | 'none';

export interface Window { start: string; finish: string }

export function plannedWindow(a: Activity, baseline: string): Window | null {
  return a.baselines[baseline] ?? a.baselines[REVIT_BASELINE] ?? null;
}

/**
 * Actual window known at `date`: actual start → actual finish (or the data date / date while running).
 * Uses only actual dates; null when the activity had not started by `date`.
 */
export function actualWindow(a: Activity, date: string): Window | null {
  if (!a.actualStart || a.actualStart > date) return null;
  return { start: a.actualStart, finish: a.actualFinish && a.actualFinish <= date ? a.actualFinish : date };
}

/** Planned state at a date (baseline only). */
export function plannedState(a: Activity, baseline: string, date: string): ActState {
  const w = plannedWindow(a, baseline);
  if (!w) return 'none';
  if (date < w.start) return 'notStarted';
  if (date > w.finish) return 'complete';
  return 'inProgress';
}

/** Actual state at a date: from actual dates; 'delayed' when the baseline says it should have started/finished. */
export function actualState(a: Activity, baseline: string, date: string, dataDate: string | null): ActState {
  const w = plannedWindow(a, baseline);
  const known = !dataDate || date <= dataDate;
  if (a.actualFinish && a.actualFinish <= date) return 'complete';
  if (a.actualStart && a.actualStart <= date) {
    if (w && date > w.finish) return 'delayed';
    return 'inProgress';
  }
  if (!known) return plannedState(a, baseline, date); // beyond the data date: forecast = plan
  if (w && date >= w.start) return 'delayed';
  return w ? 'notStarted' : 'none';
}

/** Fraction of the planned work done at `date` for a window and profile (0..1). */
export function plannedFraction(w: Window, date: string, profile: Profile = 'linear'): number {
  if (date < w.start) return 0;
  if (date >= w.finish) return 1;
  const x = (toT(date) - toT(w.start) + DAY) / (toT(w.finish) - toT(w.start) + DAY);
  if (profile === 'front') return 1 - (1 - x) * (1 - x);
  if (profile === 'back') return x * x;
  return x;
}

/**
 * Earned fraction at `date` from actual progress: 1 when finished by then; while running, the reported
 * % complete scaled linearly from actual start to the data date; 0 before the actual start.
 */
export function earnedFraction(a: Activity, date: string, dataDate: string | null): number {
  if (a.actualFinish && a.actualFinish <= date) return 1;
  if (!a.actualStart || a.actualStart > date) return 0;
  const pc = Math.max(0, Math.min(100, a.percentComplete)) / 100;
  const dd = dataDate ?? date;
  if (date >= dd) return a.actualFinish ? 1 : pc;
  const span = toT(dd) - toT(a.actualStart) + DAY;
  return span <= 0 ? pc : pc * Math.min(1, (toT(date) - toT(a.actualStart) + DAY) / span);
}
