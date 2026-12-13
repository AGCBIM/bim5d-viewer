/**
 * Element ↔ activity linking (studio/activity_links.json), pure.
 *
 * Priority for each element: manual link (or manual "unlinked") → the first enabled rule that resolves.
 * Rule kinds:
 *   revitParam  element.activity.id (the AGC_ActivityID Revit parameter)
 *   param       a custom/shared parameter whose value equals the activity id (e.g. Activity_ID)
 *   filter      elements matching a filter → one fixed activity
 *   attributes  elements matching a filter → the activity with the same discipline / level / zone
 */
import type { ElementRecord } from '@b5d/schema/types';
import { customValue, matches, type ElementFilter } from './costing';
import { REVIT_BASELINE, type Activity } from './schedule';

interface RuleBase { id: string; name: string; enabled: boolean }
export type LinkRule =
  | (RuleBase & { kind: 'revitParam' })
  | (RuleBase & { kind: 'param'; param: string })
  | (RuleBase & { kind: 'filter'; filter: ElementFilter; activityId: string })
  | (RuleBase & { kind: 'attributes'; filter: ElementFilter; matchDiscipline: boolean; matchLevel: boolean; zoneParam: string; nameContains: string });

export interface LinkDoc {
  schemaVersion: '1';
  rules: LinkRule[];
  /** uniqueId → activityId; '' = explicitly unlinked (rules ignored). */
  manual: Record<string, string>;
  /** Saved rule sets by name. */
  sets: Record<string, LinkRule[]>;
}

export const DEFAULT_LINK_RULES: LinkRule[] = [
  { id: 'revit', name: 'Revit parameter AGC_ActivityID', enabled: true, kind: 'revitParam' },
  { id: 'param-activity', name: 'Shared parameter Activity_ID', enabled: true, kind: 'param', param: 'Activity_ID' },
];

export function emptyLinks(): LinkDoc {
  return { schemaVersion: '1', rules: DEFAULT_LINK_RULES.map((r) => ({ ...r })), manual: {}, sets: {} };
}

export function parseLinks(text: string | undefined): LinkDoc {
  if (!text) return emptyLinks();
  const r = JSON.parse(text) as Partial<LinkDoc>;
  return {
    schemaVersion: '1',
    rules: Array.isArray(r.rules) ? r.rules : emptyLinks().rules,
    manual: r.manual && typeof r.manual === 'object' ? r.manual : {},
    sets: r.sets && typeof r.sets === 'object' ? r.sets : {},
  };
}

export interface LinkHit { activityId: string; source: 'manual' | 'rule'; ruleId: string | null }

export interface LinkResult {
  byElement: Map<string, LinkHit>;
  byActivity: Map<string, string[]>;
  /** Elements with no activity (REF elements are ignored). */
  unlinked: string[];
  /** Activities with no linked element. */
  empty: string[];
  /** Links whose activity id is not in the schedule: [uniqueId, activityId]. */
  unknown: [string, string][];
  /** Per rule: elements it linked. */
  ruleCounts: Record<string, number>;
  /** attributes rules that found more than one candidate activity for an element (first by start used). */
  ambiguous: number;
}

const eq = (a: string | null | undefined, b: string | null | undefined) => (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();

function ruleActivity(r: LinkRule, e: ElementRecord, acts: Map<string, Activity>, list: Activity[], amb: { n: number }): string | null {
  switch (r.kind) {
    case 'revitParam':
      return e.activity?.id ?? null;
    case 'param':
      return customValue(e, r.param)?.trim() || null;
    case 'filter':
      return matches(e, r.filter) ? r.activityId : null;
    case 'attributes': {
      if (!matches(e, r.filter)) return null;
      const zone = r.zoneParam ? customValue(e, r.zoneParam) : null;
      const c = list.filter((a) =>
        (!r.matchDiscipline || a.discipline === e.discipline) &&
        (!r.matchLevel || eq(a.level, e.level)) &&
        (!r.zoneParam || eq(a.zone, zone)) &&
        (!r.nameContains || a.name.toLowerCase().includes(r.nameContains.toLowerCase())));
      if (c.length > 1) amb.n++;
      return c[0]?.activityId ?? null;
    }
  }
  void acts;
  return null;
}

export function resolveLinks(elements: ElementRecord[], activities: Activity[], doc: LinkDoc): LinkResult {
  const acts = new Map(activities.map((a) => [a.activityId, a]));
  const sorted = [...activities].sort((x, y) => (x.baselines[REVIT_BASELINE]?.start ?? '9').localeCompare(y.baselines[REVIT_BASELINE]?.start ?? '9'));
  const byElement = new Map<string, LinkHit>();
  const byActivity = new Map<string, string[]>();
  const unlinked: string[] = [];
  const unknown: [string, string][] = [];
  const ruleCounts: Record<string, number> = {};
  const amb = { n: 0 };
  const rules = doc.rules.filter((r) => r.enabled);
  for (const e of elements) {
    if (e.discipline === 'REF') continue;
    let hit: LinkHit | null = null;
    const m = doc.manual[e.uniqueId];
    if (m !== undefined) {
      if (m) hit = { activityId: m, source: 'manual', ruleId: null };
    } else {
      for (const r of rules) {
        const a = ruleActivity(r, e, acts, sorted, amb);
        if (a) { hit = { activityId: a, source: 'rule', ruleId: r.id }; break; }
      }
    }
    if (!hit) { unlinked.push(e.uniqueId); continue; }
    if (!acts.has(hit.activityId)) { unknown.push([e.uniqueId, hit.activityId]); continue; }
    byElement.set(e.uniqueId, hit);
    (byActivity.get(hit.activityId) ?? byActivity.set(hit.activityId, []).get(hit.activityId)!).push(e.uniqueId);
    if (hit.ruleId) ruleCounts[hit.ruleId] = (ruleCounts[hit.ruleId] ?? 0) + 1;
  }
  const empty = activities.filter((a) => !byActivity.has(a.activityId)).map((a) => a.activityId);
  return { byElement, byActivity, unlinked, empty, unknown, ruleCounts, ambiguous: amb.n };
}

/** Manual assignment of many elements at once (activityId '' = force unlinked, null = back to rules). */
export function assignManual(doc: LinkDoc, uids: string[], activityId: string | null): LinkDoc {
  const manual = { ...doc.manual };
  for (const u of uids) {
    if (activityId === null) delete manual[u];
    else manual[u] = activityId;
  }
  return { ...doc, manual };
}
