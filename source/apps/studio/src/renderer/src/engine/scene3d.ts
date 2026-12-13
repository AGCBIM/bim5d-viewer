/**
 * Three.js scene helpers shared by the Studio 3D page and the web viewer (apps/web): smooth shading,
 * Revit colour fix, element outlines, merging the visible elements for fast orbiting, sky and sun shadows.
 */
import * as THREE from 'three';
import { mergeVertices, toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * Smooth shading with crisp edges: GLBs carry no normals, so faces were drawn flat (faceted curves).
 * Normals are averaged across faces meeting at less than 35° (curved surfaces) and kept sharp at
 * box edges. Shared (instanced) geometries are processed once.
 */
export const CREASE = (35 * Math.PI) / 180;
export function smoothShade(root: THREE.Object3D) {
  const done = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    let g = done.get(mesh.geometry);
    if (!g) {
      const src = mesh.geometry;
      // toCreasedNormals un-indexes the mesh (3 vertices per triangle); merging equal vertices again
      // keeps the GPU memory close to the original
      g = src.attributes.normal ? src : mergeVertices(toCreasedNormals(src, CREASE), 1e-4);
      if (g !== src) src.dispose();
      done.set(src, g);
    }
    mesh.geometry = g;
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      const sm = m as THREE.MeshStandardMaterial;
      if (sm.flatShading) { sm.flatShading = false; sm.needsUpdate = true; }
    }
  });
}

/**
 * The add-in writes Revit colours (sRGB, 0-255 / 255) straight into glTF baseColorFactor, which glTF defines
 * as linear: shown as-is every colour looked pale and washed out. Convert them once per material.
 */
/**
 * Terrain (Toposolids) covers the whole site in saturated brown and drowned the building: drawn in a pale,
 * matt soil colour instead, so the eye goes to the model. Shared by every terrain element.
 */
const TERRAIN = new THREE.MeshStandardMaterial({ name: 'Terrain', color: '#d6cbb3', roughness: 1, metalness: 0, side: THREE.DoubleSide });
const TERRAIN_NAME = /^(toposolid|topography|site_?topo)/i;
const UNSET_BLACK = '#b4b4ae'; // concrete grey for materials Revit exported with no colour (pure black)

export function fixColors(root: THREE.Object3D) {
  const done = new Set<THREE.Material>();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    let p: THREE.Object3D | null = mesh, terrain = false;
    for (let k = 0; p && k < 3; k++, p = p.parent) if (TERRAIN_NAME.test(p.name)) { terrain = true; break; }
    if (terrain && !Array.isArray(mesh.material)) { mesh.material = TERRAIN; return; }
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      if (done.has(m) || m === TERRAIN) continue;
      done.add(m);
      const sm = m as THREE.MeshStandardMaterial;
      // pure black that is not named black is a material without a colour: show it as concrete
      if (sm.color && sm.color.getHex() === 0 && !/black|charcoal|dark/i.test(sm.name)) sm.color.setStyle(UNSET_BLACK, THREE.LinearSRGBColorSpace); // raw sRGB values, converted below like the rest
      sm.color?.convertSRGBToLinear();
      // nearly opaque Revit "transparency" only blurs the model: draw it solid
      if (sm.transparent && sm.opacity > 0.8) { sm.transparent = false; sm.opacity = 1; }
      sm.needsUpdate = true;
    }
  });
}

/**
 * Thin dark outlines on element edges (faces meeting at more than 30°) make the model read clearly, like
 * ACC/Navisworks. Built in the background in small batches after loading, one edge set per shared geometry;
 * each outline is a child of its mesh, so it hides with it. Skipped for very large models (memory).
 */
export const EDGE_MAT = new THREE.LineBasicMaterial({ color: '#1d2433', transparent: true, opacity: 0.32, depthWrite: false });
export const EDGE_TRI_LIMIT = 2_500_000;
const edgeGeo = new WeakMap<THREE.BufferGeometry, THREE.BufferGeometry>();
export const noRaycast = () => {};
export function buildEdges(root: THREE.Object3D, alive: () => boolean, onBatch: () => void, onDone: () => void) {
  const meshes: THREE.Mesh[] = [];
  let tris = 0;
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    // terrain triangles are not edges anyone needs to see: outlining them only scribbles over the site
    if (!m.isMesh || m.userData.edges !== undefined || m.material === TERRAIN) return;
    meshes.push(m);
    tris += (m.geometry.index?.count ?? m.geometry.attributes.position!.count) / 3;
  });
  if (!meshes.length || tris > EDGE_TRI_LIMIT) return;
  let i = 0;
  const step = (dl?: IdleDeadline) => {
    if (!alive()) return;
    const until = performance.now() + 12;
    while (i < meshes.length && (dl ? dl.timeRemaining() > 2 : performance.now() < until)) {
      const m = meshes[i++]!;
      let g = edgeGeo.get(m.geometry);
      if (!g) { g = new THREE.EdgesGeometry(m.geometry, 30); edgeGeo.set(m.geometry, g); }
      const line = new THREE.LineSegments(g, EDGE_MAT);
      line.raycast = noRaycast;
      line.matrixAutoUpdate = false;
      line.visible = !(m.material as THREE.Material).transparent;
      m.add(line);
      line.updateMatrixWorld();
      m.userData.edges = line;
    }
    onBatch();
    if (i < meshes.length) requestIdleCallback(step, { timeout: 200 });
    else onDone();
  };
  requestIdleCallback(step, { timeout: 200 });
}

export function uidOf(o: THREE.Object3D | null): string | null {
  while (o) {
    const u = (o.userData as { uniqueId?: string }).uniqueId;
    if (u) return u;
    o = o.parent;
  }
  return null;
}

/**
 * Speed: drawing every element (and its outline) separately means tens of thousands of draw calls per frame.
 * Once the view settles, the visible elements are merged into one mesh per material (and one outline set),
 * and the originals move to layer 1: the camera no longer draws them, but clicks still find them. Any change of
 * colours or visibility (4D playback, selection) switches back to the originals at once and merges again when
 * things stop changing. Skipped for very large models, where a second copy would cost too much memory.
 */
export const PICK_LAYER = 1;
const BATCH_VERT_LIMIT = 12_000_000;
const BATCH_CHUNK = 4_000_000;
export interface BatchCtx { world: THREE.Group; render: () => void; renderer: THREE.WebGLRenderer }
const batches = new WeakMap<BatchCtx, { group: THREE.Group | null; timer: number }>();
export function batchState(c: BatchCtx) {
  let b = batches.get(c);
  if (!b) { b = { group: null, timer: 0 }; batches.set(c, b); }
  return b;
}
export function unbatch(c: BatchCtx) {
  const b = batchState(c);
  clearTimeout(b.timer);
  if (!b.group) return;
  c.world.remove(b.group);
  b.group.traverse((o) => { const m = o as THREE.Mesh; if (m.geometry) m.geometry.dispose(); });
  b.group = null;
  for (const root of c.world.children) root.traverse((o) => o.layers.set(0));
}
export function scheduleBatch(c: BatchCtx, delay = 400) {
  const b = batchState(c);
  clearTimeout(b.timer);
  b.timer = window.setTimeout(() => { try { batch(c); } catch { unbatch(c); } }, delay);
}
export function batch(c: BatchCtx) {
  unbatch(c);
  const byMat = new Map<THREE.Material, THREE.Mesh[]>();
  const lines: THREE.LineSegments[] = [];
  let verts = 0;
  for (const root of c.world.children) {
    if (!root.visible) continue;
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || !m.visible || Array.isArray(m.material)) return;
      const list = byMat.get(m.material);
      if (list) list.push(m); else byMat.set(m.material, [m]);
      verts += m.geometry.attributes.position!.count;
      const ed = m.userData.edges as THREE.LineSegments | undefined;
      if (ed?.visible) lines.push(ed);
    });
  }
  if (!byMat.size || verts > BATCH_VERT_LIMIT) return;
  const inv = c.world.matrixWorld.clone().invert();
  const rel = new THREE.Matrix4(), nrm = new THREE.Matrix3(), v = new THREE.Vector3();
  const group = new THREE.Group();
  group.matrixAutoUpdate = false;
  const flush = (mat: THREE.Material, list: THREE.Mesh[]) => {
    let nv = 0, ni = 0;
    for (const m of list) { const g = m.geometry; nv += g.attributes.position!.count; ni += g.index ? g.index.count : g.attributes.position!.count; }
    const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), idx = new Uint32Array(ni);
    let ov = 0, oi = 0;
    for (const m of list) {
      const g = m.geometry, P = g.attributes.position!, N = g.attributes.normal;
      rel.multiplyMatrices(inv, m.matrixWorld);
      nrm.getNormalMatrix(rel);
      for (let k = 0; k < P.count; k++) {
        v.fromBufferAttribute(P, k).applyMatrix4(rel); pos.set([v.x, v.y, v.z], (ov + k) * 3);
        if (N) { v.fromBufferAttribute(N, k).applyMatrix3(nrm).normalize(); nor.set([v.x, v.y, v.z], (ov + k) * 3); }
      }
      if (g.index) for (let k = 0; k < g.index.count; k++) idx[oi++] = g.index.getX(k) + ov;
      else for (let k = 0; k < P.count; k++) idx[oi++] = k + ov;
      ov += P.count;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    mesh.raycast = noRaycast;
    mesh.matrixAutoUpdate = false;
    group.add(mesh);
  };
  for (const [mat, list] of byMat) {
    let part: THREE.Mesh[] = [], n = 0;
    for (const m of list) {
      part.push(m); n += m.geometry.attributes.position!.count;
      if (n >= BATCH_CHUNK) { flush(mat, part); part = []; n = 0; }
    }
    if (part.length) flush(mat, part);
  }
  if (lines.length) {
    let n = 0;
    for (const l of lines) n += l.geometry.attributes.position!.count;
    const pos = new Float32Array(n * 3);
    let o = 0;
    for (const l of lines) {
      const P = l.geometry.attributes.position!;
      rel.multiplyMatrices(inv, l.matrixWorld);
      for (let k = 0; k < P.count; k++) { v.fromBufferAttribute(P, k).applyMatrix4(rel); pos.set([v.x, v.y, v.z], (o + k) * 3); }
      o += P.count;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.computeBoundingSphere();
    const ls = new THREE.LineSegments(geo, EDGE_MAT);
    ls.raycast = noRaycast;
    ls.matrixAutoUpdate = false;
    group.add(ls);
  }
  for (const root of c.world.children) root.traverse((o) => o.layers.set(PICK_LAYER));
  group.updateMatrixWorld(true);
  c.world.add(group);
  batchState(c).group = group;
  c.renderer.shadowMap.needsUpdate = true;
  c.render();
}

export function skyTexture(): THREE.Texture {
  const cv = document.createElement('canvas');
  cv.width = 2; cv.height = 256;
  const g = cv.getContext('2d')!;
  const gr = g.createLinearGradient(0, 0, 0, 256);
  gr.addColorStop(0, '#9fbbdc');
  gr.addColorStop(0.55, '#d9e4f0');
  gr.addColorStop(1, '#eef0ec');
  g.fillStyle = gr;
  g.fillRect(0, 0, 2, 256);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Fits the sun's shadow box and the shadow-catching ground to what is visible, and redraws the shadow map once. */
export function fitShadows(c: { renderer: THREE.WebGLRenderer; world: THREE.Group; sun: THREE.DirectionalLight; ground: THREE.Mesh }) {
  const box = new THREE.Box3();
  for (const ch of c.world.children) if (ch.visible) box.expandByObject(ch);
  c.ground.visible = !box.isEmpty();
  if (box.isEmpty()) return;
  const center = box.getCenter(new THREE.Vector3());
  const r = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 1);
  const dir = new THREE.Vector3(0.6, 0.85, 0.35).normalize();
  c.sun.target.position.copy(center);
  c.sun.position.copy(center).addScaledVector(dir, r * 2);
  const cam = c.sun.shadow.camera;
  cam.left = -r; cam.right = r; cam.top = r; cam.bottom = -r;
  cam.near = r * 0.5; cam.far = r * 3.5;
  cam.updateProjectionMatrix();
  c.sun.shadow.normalBias = ((2 * r) / 4096) * 2;
  c.sun.target.updateMatrixWorld();
  c.sun.updateMatrixWorld();
  c.ground.position.set(center.x, box.min.y - 0.01, center.z);
  c.ground.scale.setScalar(r * 6);
  c.renderer.shadowMap.needsUpdate = true;
}

