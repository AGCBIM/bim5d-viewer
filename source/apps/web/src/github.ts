/**
 * Reads the published web data from the private data repository with the visitor's own read-only token
 * (kept in this browser only). Files are read through the contents API (the only GitHub download that
 * browsers may read cross-origin) from the branch "web", gunzipped here, and cached by their git sha so a
 * model is downloaded again only when it was republished.
 */
import { WEB_BRANCH, type WebIndex, type WebProject } from '../../studio/src/shared/web';

export const DEFAULT_REPO = 'AGCBIM/bim5d-data';
const KEY = 'b5d-viewer-token';
const REPO_KEY = 'b5d-viewer-repo';

export const savedToken = () => localStorage.getItem(KEY) ?? sessionStorage.getItem(KEY);
export const savedRepo = () => new URLSearchParams(location.search).get('repo') ?? localStorage.getItem(REPO_KEY) ?? DEFAULT_REPO;
export function saveToken(token: string, repo: string, remember: boolean) {
  (remember ? localStorage : sessionStorage).setItem(KEY, token);
  localStorage.setItem(REPO_KEY, repo);
}
export function signOut() { localStorage.removeItem(KEY); sessionStorage.removeItem(KEY); }

export class WebSource {
  constructor(readonly repo: string, private readonly token: string) {}

  private async get(path: string, raw: boolean): Promise<Response> {
    const r = await fetch(`https://api.github.com/repos/${this.repo}/contents/${path}?ref=${WEB_BRANCH}`, {
      headers: { Authorization: `Bearer ${this.token}`, Accept: raw ? 'application/vnd.github.raw' : 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
      cache: 'no-store',
    });
    if (r.status === 401) throw new Error('GitHub rejected the token (expired or wrong). Sign out and paste a new one.');
    if (r.status === 404) throw new Error(path === 'index.json' ? `Nothing published yet in ${this.repo}, or the token cannot read it.` : `Not found: ${path}`);
    if (!r.ok) throw new Error(`GitHub: ${r.status} ${r.statusText}`);
    return r;
  }

  /** Checks the token; returns the repository's visibility. */
  async test(): Promise<void> {
    const r = await fetch(`https://api.github.com/repos/${this.repo}`, { headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/vnd.github+json' } });
    if (r.status === 401) throw new Error('GitHub rejected the token (expired or wrong).');
    if (r.status === 404) throw new Error(`Repository ${this.repo} not found, or the token has no access to it.`);
    if (!r.ok) throw new Error(`GitHub: ${r.status} ${r.statusText}`);
  }

  async index(): Promise<WebIndex> { return (await (await this.get('index.json', true)).json()) as WebIndex; }

  /** sha and size of every file of a project */
  async listing(code: string): Promise<Map<string, { sha: string; size: number }>> {
    const xs = (await (await this.get(encodeURIComponent(code), false)).json()) as { name: string; sha: string; size: number }[];
    return new Map(xs.map((x) => [x.name, { sha: x.sha, size: x.size }]));
  }

  /** A gzip file of the project, unzipped; cached by sha. */
  async file(code: string, name: string, sha: string | undefined, onProgress?: (done: number, total: number) => void): Promise<ArrayBuffer> {
    const cacheKey = sha ? `https://b5d-cache.invalid/${sha}` : null;
    const cache = cacheKey && 'caches' in window ? await caches.open('b5d-web').catch(() => null) : null;
    const hit = cache ? await cache.match(cacheKey!) : undefined;
    let gz: ArrayBuffer;
    if (hit) gz = await hit.arrayBuffer();
    else {
      const r = await this.get(`${encodeURIComponent(code)}/${name}`, true);
      gz = await readAll(r, onProgress);
      if (cache) await cache.put(cacheKey!, new Response(gz)).catch(() => undefined);
    }
    return gunzip(gz);
  }

  async project(code: string, sha?: string): Promise<WebProject> {
    return JSON.parse(new TextDecoder().decode(await this.file(code, 'data.json.gz', sha))) as WebProject;
  }
}

async function readAll(r: Response, onProgress?: (done: number, total: number) => void): Promise<ArrayBuffer> {
  const total = Number(r.headers.get('content-length') ?? 0);
  if (!r.body || !onProgress) return r.arrayBuffer();
  const reader = r.body.getReader();
  const parts: Uint8Array[] = [];
  let done = 0;
  for (;;) {
    const { value, done: end } = await reader.read();
    if (end) break;
    parts.push(value); done += value.length; onProgress(done, total);
  }
  const out = new Uint8Array(done);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out.buffer;
}

async function gunzip(buf: ArrayBuffer): Promise<ArrayBuffer> {
  const ds = new DecompressionStream('gzip');
  return new Response(new Blob([buf]).stream().pipeThrough(ds)).arrayBuffer();
}

declare const __B5D_LOCAL_DIR__: string;
/** Development only (vite with B5D_LOCAL_DIR, page opened with ?local): the same files from a local folder. */
export const localDir = () => (__B5D_LOCAL_DIR__ && new URLSearchParams(location.search).has('local') ? __B5D_LOCAL_DIR__ : '');
export class LocalSource {
  readonly repo = 'local';
  constructor(private readonly dir: string) {}
  private url = (p: string) => `/@fs/${this.dir.replace(/^\/+/, '')}/${p}`;
  async test(): Promise<void> {}
  async index(): Promise<WebIndex> { return (await (await fetch(this.url('index.json'))).json()) as WebIndex; }
  async listing(): Promise<Map<string, { sha: string; size: number }>> { return new Map(); }
  async file(code: string, name: string, _sha?: string, onProgress?: (done: number, total: number) => void): Promise<ArrayBuffer> {
    const r = await fetch(this.url(`${code}/${name}`));
    if (!r.ok) throw new Error(`Not found: ${code}/${name}`);
    const buf = await readAll(r, onProgress);
    const b = new Uint8Array(buf, 0, 2);
    return b[0] === 0x1f && b[1] === 0x8b ? gunzip(buf) : buf; // the dev server may already have unzipped it
  }
  async project(code: string): Promise<WebProject> {
    return JSON.parse(new TextDecoder().decode(await this.file(code, 'data.json.gz'))) as WebProject;
  }
}
