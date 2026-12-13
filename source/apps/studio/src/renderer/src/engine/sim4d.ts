/**
 * 4D simulation states (pure): for a date, the state of every linked element and the paint the viewer
 * uses. Modes: planned (baseline), actual (actual dates; beyond the data date = plan), compare (actual
 * solid, with elements that should be complete per baseline but are not shown as red ghosts and
 * elements ahead of plan in green).
 */
import type { LinkResult } from './linking';
import { actualState, plannedFraction, plannedState, plannedWindow, type ActState, type Activity, type ScheduleDoc } from './schedule';

export type SimMode = 'planned' | 'actual' | 'compare';
export type Paint = { color: string; opacity: number } | 'hidden' | 'normal';

export const STATE_COLORS = {
  notStarted: '#b9b7c6',
  inProgress: '#e8a33d',
  complete: '#4f9a6a',
  delayed: '#d0453a',
  demolished: '#7a3b2e',
  temporary: '#3d7fd6',
  ahead: '#2a9d5c',
  unlinked: '#c9c8d4',
} as const;

export interface SimOptions {
  mode: SimMode;
  baseline: string;
  date: string;
  /** Show not-started elements as faint ghosts instead of hiding them. */
  ghostFuture: boolean;
  /** Show unlinked elements as faint ghosts (else hidden). */
  ghostUnlinked: boolean;
  /** Completed elements keep their Revit material (true) or the "complete" colour. */
  realComplete: boolean;
}

export interface SimFrame {
  paint: Map<string, Paint>;
  defaultPaint: Paint;
  counts: Record<ActState | 'demolished', number>;
  activityStates: Map<string, ActState>;
}

const ghost = (c: string, o = 0.08): Paint => ({ color: c, opacity: o });

export function stateOf(a: Activity, o: Pick<SimOptions, 'mode' | 'baseline' | 'date'>, dataDate: string | null): ActState {
  return o.mode === 'planned' ? plannedState(a, o.baseline, o.date) : actualState(a, o.baseline, o.date, dataDate);
}

export function simFrame(schedule: ScheduleDoc, links: LinkResult, o: SimOptions): SimFrame {
  const paint = new Map<string, Paint>();
  const counts: SimFrame['counts'] = { notStarted: 0, inProgress: 0, complete: 0, delayed: 0, none: 0, demolished: 0 };
  const activityStates = new Map<string, ActState>();
  const acts = new Map(schedule.activities.map((a) => [a.activityId, a]));
  for (const [aid, uids] of links.byActivity) {
    const a = acts.get(aid);
    if (!a) continue;
    const st = stateOf(a, o, schedule.dataDate);
    activityStates.set(aid, st);
    const ap = a.appearance ?? 'build';
    let p: Paint;
    let counted: keyof SimFrame['counts'] = st;
    if (st === 'none') p = o.ghostUnlinked ? ghost(STATE_COLORS.unlinked) : 'hidden';
    else if (ap === 'demolish') {
      // existing until the work starts, removed while running, gone after
      if (st === 'notStarted') p = 'normal';
      else if (st === 'complete') { p = 'hidden'; counted = 'demolished'; }
      else p = { color: STATE_COLORS.demolished, opacity: 0.55 };
    } else if (ap === 'temporary') {
      p = st === 'inProgress' || st === 'delayed' ? { color: STATE_COLORS.temporary, opacity: 0.85 } : 'hidden';
    } else if (st === 'notStarted') p = o.ghostFuture ? ghost(STATE_COLORS.notStarted) : 'hidden';
    else if (st === 'complete') p = o.realComplete ? 'normal' : { color: STATE_COLORS.complete, opacity: 1 };
    else if (st === 'delayed') p = { color: STATE_COLORS.delayed, opacity: 0.9 };
    else {
      // in progress: grows from transparent to solid with the planned fraction
      const w = plannedWindow(a, o.baseline);
      const f = w ? plannedFraction(w, o.date, a.profile) : 0.5;
      p = { color: STATE_COLORS.inProgress, opacity: Math.round((0.3 + 0.65 * f) * 20) / 20 };
    }
    if (o.mode === 'compare' && ap === 'build') {
      const ps = plannedState(a, o.baseline, o.date);
      if (ps === 'complete' && st !== 'complete') p = { color: STATE_COLORS.delayed, opacity: st === 'notStarted' || st === 'delayed' ? 0.35 : 0.6 };
      else if (st === 'complete' && ps !== 'complete') p = { color: STATE_COLORS.ahead, opacity: 1 };
      else if (st === 'inProgress' && ps === 'notStarted') p = { color: STATE_COLORS.ahead, opacity: 0.7 };
    }
    counts[counted] += uids.length;
    for (const u of uids) paint.set(u, p);
  }
  return { paint, defaultPaint: o.ghostUnlinked ? ghost(STATE_COLORS.unlinked, 0.06) : 'hidden', counts, activityStates };
}

/** Planned/actual span of the whole schedule (for the timeline). */
export function scheduleSpan(s: ScheduleDoc): { start: string; finish: string } | null {
  let a: string | null = null, b: string | null = null;
  for (const x of s.activities) {
    for (const w of Object.values(x.baselines)) { if (!a || w.start < a) a = w.start; if (!b || w.finish > b) b = w.finish; }
    if (x.actualStart && (!a || x.actualStart < a)) a = x.actualStart;
    if (x.actualFinish && (!b || x.actualFinish > b)) b = x.actualFinish;
  }
  return a && b ? { start: a, finish: b } : null;
}
