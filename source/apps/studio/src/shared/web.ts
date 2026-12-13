/**
 * Data contract of the web viewer (AGCBIM/bim5d-viewer). Studio's "Publish to web viewer" writes, in the branch
 * "web" of the private data repository:
 *   index.json               WebIndex: the published projects
 *   <code>/data.json.gz      WebProject (gzip)
 *   <code>/<disc>.glb.gz     the discipline model, meshopt-compressed GLB (gzip); node.extras.uniqueId per element
 * The branch is replaced on every publish (one commit, no history), so old models do not pile up.
 */
import type { Activity } from '../renderer/src/engine/schedule';

export const WEB_BRANCH = 'web';
export const WEB_SCHEMA = 'b5d-web/1';
/** Where the web viewer is served (GitHub Pages of AGCBIM/bim5d-viewer); ?p=<code> opens a project. */
export const WEB_VIEWER_URL = 'https://agcbim.github.io/bim5d-viewer/';

export interface WebIndexEntry { code: string; name: string; publishedUtc: string; publishedBy: string; disciplines: string[]; bytes: number }
export interface WebIndex { schema: typeof WEB_SCHEMA; projects: WebIndexEntry[] }

/** One element: short keys keep the file small (projects have up to ~100 000 elements). */
export interface WebElement {
  /** category, family, type, discipline, level */
  c: string; f: string; t: string; d: string; l?: string;
  /** BOQ code, quantity, unit, rate, amount (priced cost of this element) */
  k?: string; q?: number; u?: string; r?: number; a?: number;
  /** linked activity id */
  x?: string;
}

export interface WebProject {
  schema: typeof WEB_SCHEMA;
  code: string; name: string; publishedUtc: string; publishedBy: string;
  currency: string;
  /** status date chosen in Studio when publishing, and the schedule's data date */
  statusDate: string; dataDate: string | null;
  /** baseline used for the planned dates */
  baseline: string;
  disciplines: { code: string; file: string; elements: number }[];
  activities: Activity[];
  /** activity id → element unique ids */
  links: Record<string, string[]>;
  elements: Record<string, WebElement>;
  /** BOQ code → description, unit, BIM quantity, BIM amount (whole line) */
  boq: Record<string, { n: string; u: string; q: number; a: number }>;
  /** BOQ code → tender line: unit, quantity, rate, amount */
  tender: Record<string, { u: string; q: number; r: number; a: number }>;
}
