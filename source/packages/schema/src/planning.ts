/**
 * 4D/5D data read from Revit instance parameters (schema v1.1).
 *
 * The user's models carry BOQ and schedule data directly on elements (AGC_* shared parameters).
 * The extractor reads them through a PlanningMapping and writes normalised `boq` / `activity`
 * blocks on each element. The C# add-in must implement the same rules (see docs/DATA-FORMAT.md).
 */
import type { Quantities } from './types.js';

/** Which Revit parameter feeds each field. Names are matched exactly as in Revit. */
export interface PlanningMapping {
  refNo: string;
  refName: string;
  unit: string;
  rate: string;
  quantity: string;
  totalCost: string;
  activityId: string;
  activityName: string;
  plannedStart: string;
  plannedEnd: string;
}

/** Default mapping: the AGC shared parameters used on the team's projects. */
export const AGC_MAPPING: PlanningMapping = {
  refNo: 'AGC_Reference Number',
  refName: 'AGC_Reference Name',
  unit: 'AGC_QuantityUnit',
  rate: 'AGC_Cost',
  quantity: 'AGC_Quantities',
  totalCost: 'AGC_TotalCost',
  activityId: 'AGC_ActivityID',
  activityName: 'AGC_ActivityName',
  plannedStart: 'AGC_PlannedStart',
  plannedEnd: 'AGC_PlannedEnd',
};

export type QuantitySource = 'parameter' | 'length' | 'area' | 'volume' | 'weight' | 'count' | 'lot';

export interface BoqData {
  refNo: string | null;
  refName: string | null;
  /** Unit exactly as written in the model, e.g. "m³", "PCS", "LOT". */
  unit: string | null;
  /** Unit rate (mapping.rate). */
  rate: number | null;
  /** Quantity used for this element; see resolveQuantity. */
  quantity: number | null;
  quantitySource: QuantitySource | null;
  /** Element cost. From mapping.totalCost; if empty, rate × quantity. */
  totalCost: number | null;
  totalCostSource: 'parameter' | 'computed' | null;
}

export interface ActivityData {
  id: string | null;
  name: string | null;
  /** ISO date YYYY-MM-DD, or null if empty/unreadable (the raw text stays in the parameters CSV). */
  plannedStart: string | null;
  plannedEnd: string | null;
}

export type UnitKind = 'length' | 'area' | 'volume' | 'weight_kg' | 'weight_t' | 'count' | 'lot' | 'unknown';

/** Classify a free-text BOQ unit. Accepts m, lm, m2, m², sqm, m3, m³, cum, kg, t, ton, PCS, no, nr, each, LOT, LS, item, sum. */
export function unitKind(unit: string | null | undefined): UnitKind {
  if (!unit) return 'unknown';
  const u = unit.trim().toLowerCase().replace('²', '2').replace('³', '3').replace(/[\s.]/g, '');
  if (['m', 'lm', 'rm', 'mtr', 'meter', 'metre', 'ml'].includes(u)) return 'length';
  if (['m2', 'sqm', 'sm', 'sq.m'].includes(u)) return 'area';
  if (['m3', 'cum', 'cm', 'cu.m'].includes(u)) return 'volume';
  if (['kg', 'kgs'].includes(u)) return 'weight_kg';
  if (['t', 'ton', 'tons', 'tonne', 'tonnes'].includes(u)) return 'weight_t';
  if (['pcs', 'pc', 'no', 'nos', 'nr', 'each', 'ea', 'unit', 'units', 'set', 'sets'].includes(u)) return 'count';
  if (['lot', 'lots', 'ls', 'lumpsum', 'item', 'sum', 'job'].includes(u)) return 'lot';
  return 'unknown';
}

/**
 * Quantity for an element: the quantity parameter when it has a value, otherwise the measured
 * Revit quantity that matches the unit (m → length, m² → area, m³ → volume, kg/t → weight,
 * PCS/no → count, LOT → 1).
 */
export function resolveQuantity(
  unit: string | null,
  paramQuantity: number | null,
  q: Quantities,
): { quantity: number | null; source: QuantitySource | null } {
  if (paramQuantity !== null && Number.isFinite(paramQuantity)) return { quantity: paramQuantity, source: 'parameter' };
  switch (unitKind(unit)) {
    case 'length':
      return q.length_m !== undefined ? { quantity: q.length_m, source: 'length' } : none;
    case 'area':
      return q.area_m2 !== undefined ? { quantity: q.area_m2, source: 'area' } : none;
    case 'volume':
      return q.volume_m3 !== undefined ? { quantity: q.volume_m3, source: 'volume' } : none;
    case 'weight_kg':
      return q.weight_kg !== undefined ? { quantity: q.weight_kg, source: 'weight' } : none;
    case 'weight_t':
      return q.weight_kg !== undefined ? { quantity: q.weight_kg / 1000, source: 'weight' } : none;
    case 'count':
      return { quantity: q.count, source: 'count' };
    case 'lot':
      return { quantity: 1, source: 'lot' };
    default:
      return none;
  }
}
const none = { quantity: null, source: null } as const;

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

/**
 * Parse a planned date as found in the models. Accepts ISO (2027-01-23, optionally with time)
 * and day-month-name forms (23-Jan-2027, 3-Mar-27, 23 Jan 2027, 06-Dec-2026 08:00 as Primavera writes
 * them; the time is ignored). Numeric d/m/y forms are
 * ambiguous (dd/mm vs mm/dd) and are rejected rather than guessed.
 */
export function parsePlanDate(text: string | null | undefined): { iso: string | null; problem: 'unreadable' | null } {
  const s = (text ?? '').trim();
  if (!s) return { iso: null, problem: null };
  let y: number, m: number, d: number;
  let mt = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/.exec(s);
  if (mt) {
    [y, m, d] = [Number(mt[1]), Number(mt[2]), Number(mt[3])];
  } else if ((mt = /^(\d{1,2})[-\s]([A-Za-z]{3})[A-Za-z]*[-\s,]+(\d{2}|\d{4})(?:[\sT]+\d{1,2}:\d{2}(?::\d{2})?(?:\s*[AaPp][Mm])?)?$/.exec(s)) && MONTHS[mt[2]!.toLowerCase()]) {
    d = Number(mt[1]);
    m = MONTHS[mt[2]!.toLowerCase()]!;
    y = Number(mt[3]);
    if (y < 100) y += 2000;
  } else {
    return { iso: null, problem: 'unreadable' };
  }
  const t = Date.UTC(y, m - 1, d);
  const back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== m - 1 || back.getUTCDate() !== d) return { iso: null, problem: 'unreadable' };
  return { iso: back.toISOString().slice(0, 10), problem: null };
}

/** Parse a number written by Revit (RawValue) or typed as text ("7,514,468.86", "1050 SAR"). */
export function parseNumber(text: string | null | undefined): number | null {
  if (text === null || text === undefined) return null;
  const s = String(text).replace(/,/g, '').replace(/[^\d.eE+-]/g, '');
  if (!s || !/\d/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Lookup of a parameter value by name; RawValue for numbers, the text for strings. Empty → null/undefined. */
export type ParamGetter = (name: string) => string | null | undefined;

export interface PlanningResult {
  boq: BoqData | null;
  activity: ActivityData | null;
  /** Human-readable problems for the export log, e.g. "AGC_PlannedStart unreadable: '31/02/27'". */
  issues: string[];
}

const clean = (v: string | null | undefined): string | null => {
  const s = (v ?? '').trim();
  return s ? s : null;
};

/** Build the boq/activity blocks for one element. Returns null blocks when none of their fields is filled. */
export function buildPlanning(get: ParamGetter, q: Quantities, mapping: PlanningMapping = AGC_MAPPING): PlanningResult {
  const issues: string[] = [];
  const refNo = clean(get(mapping.refNo));
  const refName = clean(get(mapping.refName));
  const unit = clean(get(mapping.unit));
  const rate = parseNumber(get(mapping.rate));
  const paramQty = parseNumber(get(mapping.quantity));
  const total = parseNumber(get(mapping.totalCost));

  let boq: BoqData | null = null;
  if (refNo || refName || unit || rate !== null || paramQty !== null || total !== null) {
    const { quantity, source } = resolveQuantity(unit, paramQty, q);
    let totalCost = total;
    let totalCostSource: BoqData['totalCostSource'] = total !== null ? 'parameter' : null;
    if (totalCost === null && rate !== null && quantity !== null) {
      totalCost = round2(rate * quantity);
      totalCostSource = 'computed';
    }
    if (quantity === null && unit && unitKind(unit) === 'unknown') issues.push(`${mapping.unit} not recognised: '${unit}'`);
    boq = { refNo, refName, unit, rate, quantity: quantity === null ? null : round6(quantity), quantitySource: source, totalCost, totalCostSource };
  }

  const id = clean(get(mapping.activityId));
  const name = clean(get(mapping.activityName));
  const startRaw = clean(get(mapping.plannedStart));
  const endRaw = clean(get(mapping.plannedEnd));
  let activity: ActivityData | null = null;
  if (id || name || startRaw || endRaw) {
    const s = parsePlanDate(startRaw);
    const e = parsePlanDate(endRaw);
    if (s.problem) issues.push(`${mapping.plannedStart} unreadable: '${startRaw}'`);
    if (e.problem) issues.push(`${mapping.plannedEnd} unreadable: '${endRaw}'`);
    if (s.iso && e.iso && e.iso < s.iso) issues.push(`${mapping.plannedEnd} (${e.iso}) is before ${mapping.plannedStart} (${s.iso})`);
    activity = { id, name, plannedStart: s.iso, plannedEnd: e.iso };
  }
  return { boq, activity, issues };
}

const round2 = (n: number): number => Math.round(n * 100) / 100;
const round6 = (n: number): number => Math.round(n * 1e6) / 1e6;
