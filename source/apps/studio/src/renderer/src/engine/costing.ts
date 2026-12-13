/**
 * 5D engine (pure, tested in test/costing.test.ts).
 *
 * Priority for each element's BOQ assignment:
 *   1. manual override (overrides.elementCodes, audited)
 *   2. the Revit parameters (element.boq: AGC_Reference Number / AGC_Cost / AGC_Quantities / AGC_TotalCost)
 *   3. the first enabled rate-mapping rule that matches (cost library rate, rule quantity source + waste)
 * A BOQ line's rate can be overridden (overrides.lineRates, audited); then amount = quantity × override.
 */
import type { CostItem, Discipline, ElementRecord } from '@b5d/schema/types';

// ---------------------------------------------------------------- files

export interface CostType { id: string; label: string; builtIn: boolean }

export interface CostLibrary {
  schemaVersion: '0.1';
  currency: string;
  decimals: number;
  vatPercent: number;
  costTypes: CostType[];
  items: LibraryItem[];
}

export type LibraryItem = Omit<CostItem, 'unit' | 'discipline'> & { unit: string; discipline: Discipline | '' };

export const BUILT_IN_COST_TYPES: CostType[] = [
  { id: 'Material', label: 'Material', builtIn: true },
  { id: 'Labor', label: 'Labor', builtIn: true },
  { id: 'Equipment', label: 'Equipment / Plant', builtIn: true },
  { id: 'Installation', label: 'Installation', builtIn: true },
  { id: 'Subcontract', label: 'Subcontract', builtIn: true },
  { id: 'TestingCommissioning', label: 'Testing & Commissioning', builtIn: true },
  { id: 'Inspection', label: 'Inspection', builtIn: true },
  { id: 'Transportation', label: 'Transportation', builtIn: true },
];

export function emptyLibrary(): CostLibrary {
  return { schemaVersion: '0.1', currency: 'SAR', decimals: 2, vatPercent: 0, costTypes: BUILT_IN_COST_TYPES.map((c) => ({ ...c })), items: [] };
}

export function parseLibrary(text: string | undefined): CostLibrary {
  if (!text) return emptyLibrary();
  const raw = JSON.parse(text) as Partial<CostLibrary>;
  const lib = emptyLibrary();
  lib.currency = typeof raw.currency === 'string' && raw.currency ? raw.currency : lib.currency;
  lib.decimals = Number.isInteger(raw.decimals) ? raw.decimals! : lib.decimals;
  lib.vatPercent = typeof raw.vatPercent === 'number' ? raw.vatPercent : 0;
  if (Array.isArray(raw.costTypes) && raw.costTypes.length) lib.costTypes = raw.costTypes;
  lib.items = (raw.items ?? []).map((i) => ({
    code: String(i.code ?? ''),
    description: String(i.description ?? ''),
    discipline: (i.discipline ?? '') as Discipline | '',
    section: Array.isArray(i.section) ? i.section.map(String) : [],
    unit: String(i.unit ?? ''),
    breakdown: i.breakdown ?? {},
    wastagePercent: Number(i.wastagePercent ?? 0),
    overheadPercent: Number(i.overheadPercent ?? 0),
    profitPercent: Number(i.profitPercent ?? 0),
  }));
  return lib;
}

export type QuantityKind = 'volume' | 'area' | 'length' | 'count' | 'weight';

/** Selects elements. Empty/undefined fields match everything; text fields match "contains", case-insensitive. */
export interface ElementFilter {
  disciplines?: Discipline[];
  category?: string;
  family?: string;
  type?: string;
  level?: string;
  material?: string;
  /** Custom/shared parameter tests on classification.custom. */
  params?: { name: string; op: 'eq' | 'contains' | 'empty' | 'notEmpty'; value?: string }[];
}

export interface RateRule {
  id: string;
  name: string;
  enabled: boolean;
  filter: ElementFilter;
  boqCode: string;
  quantity: QuantityKind;
  wastePercent: number;
  /** Also applies to elements that already carry a BOQ code from Revit. */
  overrideRevit: boolean;
}

export interface AuditEntry {
  at: string; // ISO timestamp
  action: 'line-rate' | 'element-code' | 'clear';
  target: string; // BOQ code or element UniqueId(s)
  from: string;
  to: string;
  note?: string;
}

export interface Overrides {
  schemaVersion: '1';
  /** BOQ code → tender rate override. */
  lineRates: Record<string, number>;
  /** Element UniqueId → BOQ code ("" = excluded from the BOQ). */
  elementCodes: Record<string, string>;
  audit: AuditEntry[];
}

export const emptyOverrides = (): Overrides => ({ schemaVersion: '1', lineRates: {}, elementCodes: {}, audit: [] });

export function parseOverrides(text: string | undefined): Overrides {
  if (!text) return emptyOverrides();
  const r = JSON.parse(text) as Partial<Overrides>;
  return { schemaVersion: '1', lineRates: r.lineRates ?? {}, elementCodes: r.elementCodes ?? {}, audit: r.audit ?? [] };
}

export function parseRules(text: string | undefined): RateRule[] {
  if (!text) return [];
  const r = JSON.parse(text) as { rules?: RateRule[] };
  return r.rules ?? [];
}

// ---------------------------------------------------------------- maths

/** Tender rate = Σ breakdown × (1 + wastage) × (1 + overhead) × (1 + profit). */
export function directRate(i: Pick<LibraryItem, 'breakdown'>): number {
  let s = 0;
  for (const v of Object.values(i.breakdown)) if (Number.isFinite(v)) s += v;
  return s;
}

export function tenderRate(i: Pick<LibraryItem, 'breakdown' | 'wastagePercent' | 'overheadPercent' | 'profitPercent'>): number {
  return directRate(i) * (1 + i.wastagePercent / 100) * (1 + i.overheadPercent / 100) * (1 + i.profitPercent / 100);
}

/** Fixes "mÂ³" style mojibake and trims. */
export function cleanUnit(u: string | null | undefined): string {
  return (u ?? '').replace(/Â(?=[²³])/g, '').trim();
}

export function quantityOf(e: ElementRecord, kind: QuantityKind): number {
  const q = e.quantities;
  switch (kind) {
    case 'volume': return q.volume_m3 ?? 0;
    case 'area': return q.area_m2 ?? 0;
    case 'length': return q.length_m ?? 0;
    case 'weight': return q.weight_kg ?? (e.rebar?.weight_kg ?? 0);
    default: return q.count ?? 1;
  }
}

const has = (hay: string | null | undefined, needle: string | undefined) =>
  !needle || (hay ?? '').toLowerCase().includes(needle.trim().toLowerCase());

export function matches(e: ElementRecord, f: ElementFilter): boolean {
  if (f.disciplines?.length && !f.disciplines.includes(e.discipline)) return false;
  if (!has(e.category, f.category) || !has(e.family, f.family) || !has(e.type, f.type) || !has(e.level, f.level)) return false;
  if (f.material && !e.materials.some((m) => has(m.name, f.material))) return false;
  for (const p of f.params ?? []) {
    if (!p.name) continue;
    const v = customValue(e, p.name);
    const empty = v === null || v === '';
    if (p.op === 'empty' && !empty) return false;
    if (p.op === 'notEmpty' && empty) return false;
    if (p.op === 'eq' && (v ?? '').toLowerCase() !== (p.value ?? '').toLowerCase()) return false;
    if (p.op === 'contains' && !has(v, p.value)) return false;
  }
  return true;
}

export function customValue(e: ElementRecord, name: string): string | null {
  const c = e.classification.custom as unknown;
  if (Array.isArray(c)) {
    const hit = (c as { key?: string; name?: string; value?: unknown }[]).find((x) => (x.key ?? x.name) === name);
    return hit?.value == null ? null : String(hit.value);
  }
  const v = (c as Record<string, unknown> | null)?.[name];
  return v == null ? null : String(v);
}

/** Primary/main-model elements count; secondary design options are excluded from the BOQ. */
export function inBoqScope(e: ElementRecord): boolean {
  const d = e.designOption;
  return !d || /main model|primary/i.test(d);
}

// ---------------------------------------------------------------- BOQ

export type CostSource = 'override' | 'revit' | 'rule';

export interface ElementCost {
  uid: string;
  code: string;
  quantity: number;
  rate: number;
  amount: number;
  source: CostSource;
  ruleId?: string;
}

export interface BoqLine {
  code: string;
  description: string;
  unit: string;
  discipline: Discipline | '';
  section: string[]; // [section, sub-section]
  quantity: number;
  tenderRate: number;
  tenderAmount: number;
  rateSource: 'override' | 'library' | 'revit' | 'mixed';
  breakdown: Record<string, number>; // cost type → tender amount
  uids: string[];
  elementCount: number;
  /** filled by applyActuals */
  actualAmount: number;
  actualByType: Record<string, number>;
}

export interface BoqResult {
  lines: BoqLine[];
  byElement: Map<string, ElementCost>;
  /** in scope but with no BOQ code */
  unpriced: string[];
  excluded: string[];
  total: number;
}

/** Splits a code into [section, sub-section] when the library has no section path. */
export function sectionOf(code: string): string[] {
  const c = code.trim();
  // CSI MasterFormat "03 30 00.10"
  const csi = /^(\d{2})\s(\d{2})/.exec(c);
  if (csi) return [csi[1]!, `${csi[1]} ${csi[2]}`];
  const parts = c.split(/[.\-/]/).filter(Boolean);
  if (parts.length >= 4) return [`${parts[0]}.${parts[1]}`, `${parts[0]}.${parts[1]}.${parts[2]}`];
  if (parts.length === 3) return [parts[0]!, `${parts[0]}.${parts[1]}`];
  if (parts.length === 2) return [parts[0]!, c];
  return [c || '—', c || '—'];
}

export function buildBoq(elements: ElementRecord[], lib: CostLibrary, rules: RateRule[], ov: Overrides): BoqResult {
  const items = new Map(lib.items.map((i) => [i.code, i]));
  const byElement = new Map<string, ElementCost>();
  const unpriced: string[] = [];
  const excluded: string[] = [];
  const active = rules.filter((r) => r.enabled && r.boqCode);
  const meta = new Map<string, { description: string; unit: string; discipline: Discipline | ''; revitRates: Set<number> }>();
  const note = (code: string, e: ElementRecord, desc: string | null, unit: string | null) => {
    let m = meta.get(code);
    if (!m) { m = { description: '', unit: '', discipline: e.discipline, revitRates: new Set() }; meta.set(code, m); }
    if (!m.description && desc) m.description = desc;
    if (!m.unit && unit) m.unit = cleanUnit(unit);
    return m;
  };

  for (const e of elements) {
    if (!inBoqScope(e)) { excluded.push(e.uniqueId); continue; }
    const forced = ov.elementCodes[e.uniqueId];
    if (forced === '') { excluded.push(e.uniqueId); continue; }
    const revit = e.boq?.refNo ? e.boq : null;
    let cost: ElementCost | null = null;

    if (forced) {
      const item = items.get(forced);
      // same code as Revit: keep the model's quantity; otherwise measure by the library unit
      const q = revit?.refNo === forced && revit.quantity != null ? revit.quantity : quantityOf(e, kindForUnit(item?.unit ?? meta.get(forced)?.unit ?? 'nr'));
      const rate = revit?.refNo === forced && revit.rate != null ? revit.rate : item ? tenderRate(item) : 0;
      cost = { uid: e.uniqueId, code: forced, quantity: q, rate, amount: q * rate, source: 'override' };
      note(forced, e, item?.description ?? null, item?.unit ?? null);
    } else {
      const rule = active.find((r) => (r.overrideRevit || !revit) && matches(e, r.filter));
      if (rule) {
        const item = items.get(rule.boqCode);
        const q = quantityOf(e, rule.quantity) * (1 + rule.wastePercent / 100);
        const rate = item ? tenderRate(item) : 0;
        cost = { uid: e.uniqueId, code: rule.boqCode, quantity: q, rate, amount: q * rate, source: 'rule', ruleId: rule.id };
        note(rule.boqCode, e, item?.description ?? rule.name, item?.unit ?? null);
      } else if (revit) {
        const q = revit.quantity ?? 0;
        const rate = revit.rate ?? 0;
        const amount = revit.totalCost ?? q * rate;
        cost = { uid: e.uniqueId, code: revit.refNo!, quantity: q, rate, amount, source: 'revit' };
        const m = note(revit.refNo!, e, revit.refName, revit.unit);
        if (revit.rate != null) m.revitRates.add(revit.rate);
      }
    }
    if (cost) byElement.set(e.uniqueId, cost);
    else unpriced.push(e.uniqueId);
  }

  // group into lines
  const lines = new Map<string, BoqLine>();
  for (const c of byElement.values()) {
    let l = lines.get(c.code);
    if (!l) {
      const item = items.get(c.code);
      const m = meta.get(c.code);
      l = {
        code: c.code,
        description: item?.description || m?.description || '',
        unit: cleanUnit(item?.unit || m?.unit || ''),
        discipline: item?.discipline || m?.discipline || '',
        section: item?.section.length ? [item.section[0]!, item.section[1] ?? item.section[0]!] : sectionOf(c.code),
        quantity: 0, tenderRate: 0, tenderAmount: 0, rateSource: 'revit', breakdown: {}, uids: [], elementCount: 0,
        actualAmount: 0, actualByType: {},
      };
      lines.set(c.code, l);
    }
    l.quantity += c.quantity;
    l.tenderAmount += c.amount;
    l.uids.push(c.uid);
    l.elementCount++;
  }

  let total = 0;
  for (const l of lines.values()) {
    const item = items.get(l.code);
    const override = ov.lineRates[l.code];
    if (override != null && Number.isFinite(override)) {
      l.tenderRate = override;
      l.tenderAmount = l.quantity * override;
      l.rateSource = 'override';
      for (const uid of l.uids) { const c = byElement.get(uid)!; c.rate = override; c.amount = c.quantity * override; }
    } else {
      l.tenderRate = l.quantity ? l.tenderAmount / l.quantity : 0;
      const srcs = new Set(l.uids.map((u) => byElement.get(u)!.source));
      l.rateSource = srcs.size > 1 ? 'mixed' : srcs.has('rule') ? 'library' : 'revit';
    }
    const dr = item ? directRate(item) : 0;
    if (item && dr > 0) {
      for (const [t, v] of Object.entries(item.breakdown)) if (v) l.breakdown[t] = (l.tenderAmount * v) / dr;
    } else l.breakdown['Unclassified'] = l.tenderAmount;
    total += l.tenderAmount;
  }

  const sorted = [...lines.values()].sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));
  return { lines: sorted, byElement, unpriced, excluded, total };
}

export function kindForUnit(unit: string): QuantityKind {
  const u = cleanUnit(unit).toLowerCase();
  if (/^(m3|m³|cum|cu\.?m)$/.test(u)) return 'volume';
  if (/^(m2|m²|sqm|sq\.?m)$/.test(u)) return 'area';
  if (/^(m|lm|rm|mtr|meter|metre)s?$/.test(u)) return 'length';
  if (/^(kg|t|ton|tonne)s?$/.test(u)) return 'weight';
  return 'count';
}

// ---------------------------------------------------------------- actual costs (P5 uses the full set)

export type ActualSource = 'Invoice' | 'Timesheet' | 'Delivery' | 'SubcontractorPayment' | 'Other';
export interface ActualRecord {
  date: string;
  boqCode: string;
  activityId: string;
  costType: string;
  amount: number;
  source: ActualSource;
  reference: string;
  note: string;
}

export const ACTUAL_COLUMNS = ['date', 'boqCode', 'activityId', 'costType', 'amount', 'source', 'reference', 'note'] as const;

/** Adds actual amounts (to an optional status date, inclusive) to BOQ lines. Returns records with unknown codes. */
export function applyActuals(lines: BoqLine[], actuals: ActualRecord[], statusDate?: string): ActualRecord[] {
  const by = new Map(lines.map((l) => [l.code, l]));
  const orphans: ActualRecord[] = [];
  for (const l of lines) { l.actualAmount = 0; l.actualByType = {}; }
  for (const a of actuals) {
    if (statusDate && a.date > statusDate) continue;
    const l = by.get(a.boqCode);
    if (!l) { orphans.push(a); continue; }
    l.actualAmount += a.amount;
    l.actualByType[a.costType] = (l.actualByType[a.costType] ?? 0) + a.amount;
  }
  return orphans;
}

export function round(v: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(v * f) / f;
}
