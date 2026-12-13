/**
 * BIM-5D readable data contract, schema v1.1 (v1.1 = v1.0 + optional boq/activity blocks).
 * Must stay in sync with /schema/*.schema.json and /docs/DATA-FORMAT.md.
 */

import type { ActivityData, BoqData, PlanningMapping } from './planning.js';

/** Version written by this code. Readers accept every SchemaVersion. */
export const SCHEMA_VERSION = '1.1' as const;
export type SchemaVersion = '1.0' | '1.1';

/** The 4 BOQ disciplines plus the optional view-only reference model. */
export const DISCIPLINES = ['SITE', 'STR', 'MEC', 'ELEC', 'REF'] as const;
export type Discipline = (typeof DISCIPLINES)[number];
export const BOQ_DISCIPLINES = ['SITE', 'STR', 'MEC', 'ELEC'] as const satisfies readonly Discipline[];

export const DISCIPLINE_LABEL: Record<Discipline, string> = {
  SITE: 'Site / Civil',
  STR: 'Structural',
  MEC: 'Mechanical (HVAC, Plumbing, Fire Fighting)',
  ELEC: 'Electrical',
  REF: 'Reference (view only)',
};

/** File prefix for a discipline: lowercase code, e.g. "str_elements.json". */
export const filePrefix = (d: Discipline): string => d.toLowerCase();

export type Vec3 = [number, number, number];

// ---------------------------------------------------------------- project.json

export interface ProjectFile {
  schemaVersion: SchemaVersion;
  projectName: string;
  projectCode: string;
  /** Free-form client/location info; all optional. */
  info?: {
    client?: string;
    location?: string;
    contractor?: string;
    description?: string;
  };
  createdUtc: string;
  updatedUtc: string;
  extractor: { name: string; version: string };
  models: ModelHeader[];
  /** v1.1: Revit parameter names that fed each element's boq/activity block. Absent = AGC_MAPPING. */
  planningMapping?: PlanningMapping;
}

export interface ModelHeader {
  discipline: Discipline;
  /** Original .rvt file name (no path). */
  sourceFile: string;
  /** Model title in Revit (Document.Title). */
  title: string;
  revitVersion: string;
  /** Revit build string, e.g. "25.3.10.17". */
  revitBuild?: string;
  exportedUtc: string;
  /** Always metric in our files; records Revit's display units for reference. */
  units: {
    length: 'm';
    area: 'm2';
    volume: 'm3';
    /** Revit project length display unit, e.g. "millimeters". */
    revitDisplayLength?: string;
  };
  coordinates: CoordinateInfo;
  elementCount: number;
  parameterRowCount: number;
  files: {
    elements: string;
    parameters: string;
    quantities: string;
    geometry: string | null;
  };
  status: 'complete' | 'partial' | 'failed';
  warnings: string[];
}

export interface CoordinateInfo {
  /** Which origin bbox/GLB coordinates are relative to. Default "shared". */
  system: 'shared' | 'internal' | 'projectBasePoint';
  /** Project base point in shared coordinates (metres). */
  projectBasePoint: PointInfo;
  /** Survey point (metres). In "shared" system this is (0,0,0) by definition. */
  surveyPoint: PointInfo;
  /** Angle from project north to true north, degrees, counter-clockwise positive. */
  angleToTrueNorth_deg: number;
}

export interface PointInfo {
  eastWest_m: number;
  northSouth_m: number;
  elevation_m: number;
}

// ---------------------------------------------------------- <disc>_elements.json

export interface ElementsFile {
  schemaVersion: SchemaVersion;
  projectCode: string;
  discipline: Discipline;
  exportedUtc: string;
  elements: ElementRecord[];
}

export interface ElementRecord {
  uniqueId: string;
  elementId: number;
  discipline: Discipline;
  /** Revit category name as displayed, e.g. "Structural Columns". */
  category: string;
  /** BuiltInCategory name, e.g. "OST_StructuralColumns" (stable across languages). */
  builtInCategory: string;
  family: string;
  type: string;
  level: string | null;
  phaseCreated: string | null;
  phaseDemolished: string | null;
  workset: string | null;
  designOption: string | null;
  room: string | null;
  space: string | null;
  system: { name: string | null; classification: string | null } | null;
  /** Host element UniqueId (e.g. a device's host ceiling/wall), used by sequence clash rules. */
  hostUniqueId: string | null;
  quantities: Quantities;
  rebar: RebarInfo | null;
  materials: MaterialQuantity[];
  classification: Classification;
  bbox: BoundingBox | null;
  /** Number of rows this element has in <disc>_parameters.csv. */
  parameterCount: number;
  /** v1.1: BOQ/cost data from mapped Revit parameters. Absent/null = none filled. */
  boq?: BoqData | null;
  /** v1.1: schedule data from mapped Revit parameters. Absent/null = none filled. */
  activity?: ActivityData | null;
}

/** All metric. Absent key = not applicable / not available. */
export interface Quantities {
  count: number;
  length_m?: number;
  area_m2?: number;
  volume_m3?: number;
  width_m?: number;
  height_m?: number;
  thickness_m?: number;
  perimeter_m?: number;
  weight_kg?: number;
  diameter_mm?: number;
  /** Revit "Size" string for MEP, e.g. "600x400" or "Ø110". */
  mepSize?: string;
  flow_ls?: number;
}

export interface RebarInfo {
  barSize: string;
  barDiameter_mm: number;
  quantity: number;
  totalLength_m: number;
  weight_kg: number;
}

export interface MaterialQuantity {
  name: string;
  area_m2: number;
  volume_m3: number;
  density_kgm3?: number;
}

export interface Classification {
  assemblyCode: string | null;
  assemblyDescription: string | null;
  keynote: string | null;
  omniClass: string | null;
  /** User-selected shared parameters, e.g. BOQ_Code, Activity_ID, Zone. */
  custom: Record<string, string | null>;
}

export interface BoundingBox {
  min: Vec3;
  max: Vec3;
}

// ------------------------------------------------------- <disc>_parameters.csv

export const PARAMETER_CSV_COLUMNS = [
  'UniqueId',
  'ParameterName',
  'DisplayValue',
  'RawValue',
  'Unit',
  'Group',
  'StorageType',
  'Scope',
] as const;

export type StorageType = 'Double' | 'Integer' | 'String' | 'ElementId' | 'None';
export type ParameterScope = 'Instance' | 'Type';

export interface ParameterRow {
  UniqueId: string;
  ParameterName: string;
  DisplayValue: string;
  /** Metric number as string, or the string value, or the ElementId. Empty if no value. */
  RawValue: string;
  /** Unit of RawValue after conversion ("m", "m2", "m3", "kg", "mm", "deg", ...), empty for unitless. */
  Unit: string;
  /** Revit parameter group label, e.g. "Dimensions", "Identity Data". */
  Group: string;
  StorageType: StorageType;
  Scope: ParameterScope;
}

// ------------------------------------------------- Studio-owned files (draft v0.1)
// Finalised in P3–P5. Kept here so the sample dataset covers schedule & cost demos.

export const COST_TYPES = [
  'Material',
  'Labor',
  'Equipment',
  'Installation',
  'Subcontract',
  'TestingCommissioning',
  'Inspection',
  'Transportation',
] as const;
export type BuiltInCostType = (typeof COST_TYPES)[number];

export interface CostLibraryFile {
  schemaVersion: '0.1';
  currency: string;
  decimals: number;
  vatPercent: number;
  /** Built-in plus user-defined cost types. */
  costTypes: { id: string; label: string; builtIn: boolean }[];
  items: CostItem[];
}

export interface CostItem {
  code: string;
  description: string;
  discipline: Discipline;
  /** Section / sub-section path, e.g. ["03 Concrete", "03 30 Cast-in-place"]. */
  section: string[];
  unit: 'm' | 'm2' | 'm3' | 'kg' | 't' | 'nr' | 'item' | 'ls';
  /** Direct rate per unit, by cost type id. */
  breakdown: Record<string, number>;
  wastagePercent: number;
  overheadPercent: number;
  profitPercent: number;
}

export interface ScheduleActivity {
  activityId: string;
  name: string;
  wbs: string;
  discipline: Discipline | '';
  zone: string;
  level: string;
  durationDays: number;
  predecessors: string[];
  /** ISO dates (YYYY-MM-DD). baselines keyed by baseline id, e.g. B0. */
  baselines: Record<string, { start: string; finish: string }>;
  actualStart: string | null;
  actualFinish: string | null;
  percentComplete: number;
}

export interface ActualCostRecord {
  date: string;
  boqCode: string;
  activityId: string;
  costType: string;
  amount: number;
  source: 'Invoice' | 'Timesheet' | 'Delivery' | 'SubcontractorPayment' | 'Other';
  reference: string;
  note: string;
}
