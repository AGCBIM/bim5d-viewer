/**
 * BIM-5D web viewer: sign in with a read-only token, pick a published project, see the 3D model, run the 4D
 * simulation, and click an element for its cost (5D), dates and status (4D).
 */
import './style.css';
import type { WebElement, WebIndexEntry, WebProject } from '../../studio/src/shared/web';
import type { LinkResult } from '../../studio/src/renderer/src/engine/linking';
import { actualState, plannedWindow, addDays, daysBetween, type Activity, type ScheduleDoc } from '../../studio/src/renderer/src/engine/schedule';
import { STATE_COLORS, scheduleSpan, simFrame, type SimMode } from '../../studio/src/renderer/src/engine/sim4d';
import { DEFAULT_REPO, LocalSource, WebSource, localDir, saveToken, savedRepo, savedToken, signOut } from './github';
import { Scene3D, VIEW_STYLES, type ViewName, type ViewStyle } from './viewer';

const app = document.getElementById('app')!;
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const h = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', html = '') => { const e = document.createElement(tag); if (cls) e.className = cls; if (html) e.innerHTML = html; return e; };
const DISC: Record<string, string> = { site: 'Site', str: 'Structural', mec: 'Mechanical', elec: 'Electrical', arc: 'Architectural' };
/** Same discipline colours as the Studio. */
const DISC_COLOR: Record<string, string> = { site: '#1a9e8f', str: '#5b3fb5', mec: '#d9902a', elec: '#3d7fd6', arc: '#c2477d' };
/** The viewer's source code (AGPL-3.0, required by xeokit), published by Publish-Viewer next to the site. */
const SOURCE_URL = 'https://github.com/AGCBIM/bim5d-viewer/tree/gh-pages/source';
const STATE_LABEL: Record<string, string> = { notStarted: 'Not started', inProgress: 'In progress', complete: 'Complete', delayed: 'Delayed', none: 'No activity' };

// ------------------------------------------------------------------ sign in
function login(err?: string) {
  app.innerHTML = '';
  const box = h('div', 'login');
  box.innerHTML = `
    <h1>BIM-5D Viewer</h1>
    <p class="muted">3D model with schedule (4D) and cost (5D). The project data stays in the private repository; this page reads it with your own read-only token, kept in this browser only.</p>
    <label>GitHub token<input id="tok" type="password" autocomplete="off" placeholder="github_pat_…"></label>
    <label>Data repository<input id="repo" value="${esc(savedRepo())}"></label>
    <label class="check"><input id="rem" type="checkbox" checked> Remember on this computer</label>
    <button id="go" class="primary">Open</button>
    <p class="error">${esc(err ?? '')}</p>
    <details><summary>How to get a token (once)</summary><ol>
      <li>GitHub → your picture → <b>Settings</b> → <b>Developer settings</b> → <b>Fine-grained tokens</b> → <b>Generate new token</b>.</li>
      <li>Resource owner: <b>${esc(DEFAULT_REPO.split('/')[0])}</b>. Repository access: <b>Only select repositories</b> → <b>${esc(DEFAULT_REPO.split('/')[1])}</b>.</li>
      <li>Permissions → Repository → <b>Contents: Read-only</b>. Generate, copy, paste it above.</li>
    </ol><p class="muted">Ask the project admin if you have no access to the repository.</p></details>
    <p class="muted small"><a href="${SOURCE_URL}" target="_blank" rel="noopener">Source code</a> (AGPL-3.0, uses xeokit)</p>`;
  app.append(box);
  const go = async () => {
    const tok = (box.querySelector('#tok') as HTMLInputElement).value.trim();
    const repo = (box.querySelector('#repo') as HTMLInputElement).value.trim() || DEFAULT_REPO;
    if (!tok) return;
    const b = box.querySelector('#go') as HTMLButtonElement;
    b.disabled = true; b.textContent = 'Checking…';
    try {
      await new WebSource(repo, tok).test();
      saveToken(tok, repo, (box.querySelector('#rem') as HTMLInputElement).checked);
      void start();
    } catch (e) { login((e as Error).message); }
  };
  box.querySelector('#go')!.addEventListener('click', () => void go());
  box.querySelector('#tok')!.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Enter') void go(); });
}

// ------------------------------------------------------------------ app
async function start() {
  const token = savedToken();
  const dev = localDir();
  if (!token && !dev) return login();
  const src = dev ? new LocalSource(dev) : new WebSource(savedRepo(), token!);
  app.innerHTML = '';
  const top = h('header', 'top', `<b class="brand">BIM-5D Viewer</b>`);
  const pick = h('select', 'proj');
  const status = h('span', 'status muted');
  const out = h('button', 'ghost', 'Sign out');
  out.onclick = () => { signOut(); login(); };
  const srcLink = h('a', 'ghost src', 'Source') as HTMLAnchorElement;
  srcLink.href = SOURCE_URL; srcLink.target = '_blank'; srcLink.rel = 'noopener'; srcLink.title = 'Source code of this viewer (AGPL-3.0, uses xeokit)';
  top.append(pick, status, h('span', 'spacer'), srcLink, out);
  const main = h('main', 'main');
  const host = h('div', 'canvas');
  const chips = h('div', 'chips');
  const card = h('aside', 'card hidden');
  const sim = h('footer', 'sim hidden');
  const hint = h('div', 'hint muted', 'Drag: orbit · Right drag: pan · Wheel: zoom · Click: element info · Double-click: zoom to it');
  const views = h('div', 'views');
  const loading = h('div', 'loading hidden', '<b></b><span class="pbar"><i></i></span><small class="muted"></small>');
  main.append(host, chips, views, card, sim, hint, loading);
  app.append(top, main);
  const scene = new Scene3D(host);
  if (import.meta.env.DEV) (window as unknown as { b5dScene: Scene3D }).b5dScene = scene; // for testing
  const VIEWS: [ViewName | 'fit', string, string][] = [['fit', 'Fit', 'Show everything that is on'], ['iso', '3D', 'Corner view'], ['top', 'Top', 'Plan from above'], ['front', 'Front', 'Front elevation'], ['side', 'Side', 'Side elevation']];
  for (const [v, label, tip] of VIEWS) {
    const b = h('button', '', label) as HTMLButtonElement;
    b.title = tip;
    b.onclick = () => (v === 'fit' ? scene.fit() : scene.view(v));
    views.append(b);
  }
  // view styles like Revit's
  const STYLE_LABEL: Record<ViewStyle, string> = { wireframe: 'Wireframe', hidden: 'Hidden line', shaded: 'Shaded', consistent: 'Consistent colours', realistic: 'Realistic' };
  const style = h('select', 'style') as HTMLSelectElement;
  style.title = 'Visual style';
  style.innerHTML = VIEW_STYLES.map((v) => `<option value="${v}"${v === 'shaded' ? ' selected' : ''}>${STYLE_LABEL[v]}</option>`).join('');
  style.onchange = () => scene.setStyle(style.value as ViewStyle);
  views.append(style);
  const showLoading = (title: string, done: number, total: number, note = '') => {
    loading.classList.remove('hidden');
    (loading.querySelector('b') as HTMLElement).textContent = title;
    (loading.querySelector('.pbar i') as HTMLElement).style.width = `${total ? Math.min(100, (done / total) * 100) : 0}%`;
    (loading.querySelector('small') as HTMLElement).textContent = note;
  };

  let list: WebIndexEntry[];
  try { list = (await src.index()).projects; } catch (e) { status.textContent = (e as Error).message; return; }
  if (!list.length) { status.textContent = 'Nothing published yet.'; return; }
  pick.innerHTML = list.map((p) => `<option value="${esc(p.code)}">${esc(p.name)} (${esc(p.code)})</option>`).join('');
  const want = new URLSearchParams(location.search).get('p');
  if (want && list.some((p) => p.code === want)) pick.value = want;

  let loadId = 0;
  const open = async (code: string) => {
    const my = ++loadId;
    const q = new URLSearchParams(location.search); q.set('p', code); history.replaceState(null, '', `?${q}`);
    scene.clear(); card.classList.add('hidden'); sim.classList.add('hidden'); chips.innerHTML = '';
    status.textContent = 'Loading…';
    try {
      const files = await src.listing(code);
      const data = await src.project(code, files.get('data.json.gz')?.sha);
      if (my !== loadId) return;
      // all disciplines download at the same time; each one is shown as soon as it has arrived
      const got = new Map<string, { a: number; t: number }>();
      const progress = () => {
        let a = 0, t = 0;
        for (const d of data.disciplines) { const g = got.get(d.code); a += g?.a ?? 0; t += g?.t || files.get(d.file)?.size || 0; }
        showLoading('Loading the model…', a, t, `${(a / 2 ** 20).toFixed(1)} of ${(t / 2 ** 20).toFixed(1)} MB`);
      };
      progress();
      let shown = 0;
      let chain = Promise.resolve();
      await Promise.all(data.disciplines.map(async (d) => {
        const glb = await src.file(code, d.file, files.get(d.file)?.sha, (a, t) => { got.set(d.code, { a, t }); if (my === loadId) progress(); });
        { const g = got.get(d.code); const sz = g?.t || files.get(d.file)?.size || 0; got.set(d.code, { a: sz, t: sz }); if (my === loadId) progress(); }
        // parsing runs one model at a time, so the page stays responsive
        chain = chain.then(async () => {
          if (my !== loadId) return;
          status.textContent = `Preparing ${DISC[d.code] ?? d.code}…`;
          await scene.load(d.code, glb);
          if (shown++ === 0) scene.fit();
        });
        await chain;
      }));
      if (my !== loadId) return;
      loading.classList.add('hidden');
      scene.fit();
      const p = list.find((x) => x.code === code)!;
      status.textContent = `Published ${new Date(p.publishedUtc).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}${p.publishedBy ? ' by ' + p.publishedBy : ''}`;
      setup(data);
    } catch (e) { if (my === loadId) { status.textContent = (e as Error).message; loading.classList.add('hidden'); } }
  };

  const setup = (data: WebProject) => {
    const acts = new Map(data.activities.map((a) => [a.activityId, a]));
    const schedule = { activities: data.activities, dataDate: data.dataDate, baselines: [] } as unknown as ScheduleDoc;
    const links = { byActivity: new Map(Object.entries(data.links)) } as unknown as LinkResult;
    const span = scheduleSpan(schedule);
    let mode: SimMode | 'model' = 'model';
    let date = data.statusDate;
    let picked: string | null = null;
    let timer = 0;

    // disciplines on/off
    for (const d of data.disciplines) {
      const c = h('label', 'chip', `<input type="checkbox" checked><i class="sw" style="background:${DISC_COLOR[d.code] ?? '#9a9aa3'}"></i>${esc(DISC[d.code] ?? d.code)} <span class="muted">${(Object.values(data.elements).filter((e) => e.d?.toLowerCase() === d.code).length || d.elements).toLocaleString()}</span>`);
      c.querySelector('input')!.addEventListener('change', (e) => scene.setVisible(d.code, (e.target as HTMLInputElement).checked));
      chips.append(c);
    }

    const repaint = () => {
      scene.setPicked(picked);
      if (mode === 'model') { scene.paint(null); legend.innerHTML = ''; }
      else {
        const f = simFrame(schedule, links, { mode, baseline: data.baseline, date, ghostFuture: true, ghostUnlinked: true, realComplete: true });
        scene.paint((uid) => f.paint.get(uid) ?? f.defaultPaint);
        legend.innerHTML = (['complete', 'inProgress', 'delayed', 'notStarted'] as const).map((k) => `<span><i style="background:${STATE_COLORS[k]}"></i>${STATE_LABEL[k]} ${f.counts[k].toLocaleString()}</span>`).join('');
      }
      if (picked) showCard(picked);
    };

    // simulation bar
    const modeSel = h('select', '', `<option value="model">Model</option><option value="planned">4D: planned</option><option value="actual">4D: actual</option>`) as HTMLSelectElement;
    const play = h('button', 'primary', '▶') as HTMLButtonElement;
    const slider = h('input') as HTMLInputElement;
    const dateLbl = h('b', 'date');
    const legend = h('div', 'legend');
    slider.type = 'range'; slider.min = '0';
    const total = span ? Math.max(1, daysBetween(span.start, span.finish)) : 1;
    slider.max = String(total);
    const setDate = (d: string) => { date = d; dateLbl.textContent = d; if (span) slider.value = String(Math.min(total, Math.max(0, daysBetween(span.start, d)))); };
    setDate(span && (date < span.start || date > span.finish) ? span.start : date);
    slider.oninput = () => { if (span) { setDate(addDays(span.start, Number(slider.value))); repaint(); } };
    modeSel.onchange = () => { mode = modeSel.value as SimMode | 'model'; sim.classList.toggle('on', mode !== 'model'); repaint(); };
    const stop = () => { clearInterval(timer); timer = 0; play.textContent = '▶'; };
    play.onclick = () => {
      if (timer) return stop();
      if (!span) return;
      if (mode === 'model') { mode = 'planned'; modeSel.value = 'planned'; sim.classList.add('on'); }
      if (Number(slider.value) >= total) setDate(span.start);
      play.textContent = '❚❚';
      const step = Math.max(1, Math.round(total / 240));
      timer = window.setInterval(() => {
        const v = Number(slider.value) + step;
        if (v >= total) { setDate(span.finish); repaint(); stop(); return; }
        setDate(addDays(span.start, v)); repaint();
      }, 80);
    };
    const statusBtn = h('button', 'ghost', 'Status date') as HTMLButtonElement;
    statusBtn.title = `Go to the status date chosen when publishing (${data.statusDate})`;
    statusBtn.onclick = () => { setDate(data.statusDate); repaint(); };
    if (span) { sim.append(modeSel, play, dateLbl, slider, statusBtn, legend); sim.classList.remove('hidden'); }

    // element card
    const showCard = (uid: string) => {
      const e = data.elements[uid];
      if (!e) { card.classList.add('hidden'); return; }
      card.innerHTML = cardHtml(uid, e, data, e.x ? acts.get(e.x) ?? null : null, date);
      card.classList.remove('hidden');
      card.querySelector('.x')!.addEventListener('click', () => { picked = null; card.classList.add('hidden'); repaint(); });
    };
    scene.onPick = (uid) => { picked = uid; if (!uid) card.classList.add('hidden'); repaint(); };
    repaint();
  };

  pick.onchange = () => void open(pick.value);
  void open(pick.value);
}

// ------------------------------------------------------------------ card
function cardHtml(uid: string, e: WebElement, d: WebProject, a: Activity | null, date: string): string {
  const n = (v: number, dec = 2) => v.toLocaleString(undefined, { maximumFractionDigits: dec });
  const m = (v: number) => `${n(v, 0)} ${esc(d.currency)}`;
  const win = a ? plannedWindow(a, d.baseline) : null;
  const st = a ? actualState(a, d.baseline, date, d.dataDate) : null;
  const kv = (k: string, v: string) => `<dt>${k}</dt><dd>${v}</dd>`;
  let time = '<p class="muted">No activity linked to this element.</p>';
  if (a) {
    time = `<dl>${kv('Activity', `<b>${esc(a.activityId)}</b> · ${esc(a.name)}`)}${kv('Planned', `${esc(win?.start ?? '—')} → ${esc(win?.finish ?? '—')}`)}`
      + (a.actualStart || a.actualFinish ? kv('Actual', `${esc(a.actualStart ?? '—')} → ${esc(a.actualFinish ?? '…')}`) : '')
      + kv('Progress', `<span class="bar"><i style="width:${Math.max(0, Math.min(100, a.percentComplete))}%"></i></span> ${Math.round(a.percentComplete)}%`)
      + (st ? kv('Status', `<span class="dot" style="background:${STATE_COLORS[st as keyof typeof STATE_COLORS] ?? '#999'}"></span>${STATE_LABEL[st] ?? st} <span class="muted">on ${esc(date)}</span>`) : '') + '</dl>';
  }
  let cost = '<p class="muted">No cost item on this element.</p>';
  if (e.k) {
    const line = d.boq[e.k], tl = d.tender[e.k];
    const same = !!tl && !!line && tl.q > 0 && tl.u.trim().toLowerCase() === line.u.trim().toLowerCase();
    const earned = tl && line && tl.a ? Math.min(1, same ? line.q / tl.q : line.a / tl.a) : null;
    cost = `<dl>${kv('BOQ item', `<b>${esc(e.k)}</b>${line?.n ? ' · ' + esc(line.n) : ''}`)}`
      + (e.q !== undefined ? kv('Quantity', `${n(e.q)} ${esc(e.u ?? line?.u ?? '')}${e.r !== undefined ? ' × ' + n(e.r) : ''}`) : '')
      + (e.a !== undefined ? kv('This element', `<b>${m(e.a)}</b>`) : '')
      + (tl ? kv('Tender line', `${n(tl.q)} ${esc(tl.u)} × ${n(tl.r)} = <b>${m(tl.a)}</b>`) : kv('Tender line', '<span class="muted">not in the tender</span>'))
      + (line ? kv('Model line', `${n(line.q)} ${esc(line.u)} = <b>${m(line.a)}</b>`) : '')
      + (earned !== null ? kv('Earned', `<span class="bar ok"><i style="width:${earned * 100}%"></i></span> ${Math.round(earned * 100)}%`) : '') + '</dl>';
  }
  return `<div class="card-head"><div><b>${esc(e.c)}</b><span class="muted">${esc(e.f)} · ${esc(e.t)}</span><span class="muted">${esc(DISC[e.d?.toLowerCase()] ?? e.d)}${e.l ? ' · ' + esc(e.l) : ''}</span></div><button class="x ghost" title="Close">✕</button></div>
    <section><h3><span class="tag d5">5D</span> Cost</h3>${cost}</section>
    <section><h3><span class="tag d4">4D</span> Time and status</h3>${time}</section>
    <p class="uid muted">${esc(uid)}</p>`;
}

void start();
