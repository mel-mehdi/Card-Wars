import { BufferAttribute, BufferGeometry, Color, CylinderGeometry, DoubleSide, IcosahedronGeometry, InstancedBufferAttribute, InstancedMesh, LatheGeometry, Matrix4, Mesh, MeshLambertMaterial, Quaternion, Raycaster, Vector2, Vector3, type Intersection, type Material, type MeshStandardMaterial, type Object3D, type Scene, type Texture } from 'three';
import type { Land } from '../engine/types';
import { GROUND, HALF_LANE, LANE_Z } from './kit3d';
import { sway, TIME } from './look';

type Shape = 'corn' | 'tree' | 'cotton' | 'tuft' | 'reed' | 'flower' | 'rock' | 'crystal' | 'drop' | 'mushroom';
interface Crop { shape: Shape; n: number; size: [number, number]; colors?: string[]; tint?: number; groups: number; spread: number; glow?: number; on: (h: number, s: number, l: number) => boolean }
const GRASS = (h: number, s: number, l: number): boolean => h > 0.17 && h < 0.42 && s > 0.18 && l > 0.08;
const ANY = (): boolean => true;
const SAND = (h: number, _s: number, l: number): boolean => h > 0.04 && h < 0.18 && l > 0.35;
/** What grows or lies around the table in each place. */
const CROPS: Record<string, Crop[]> = {
  Picnic: [{ shape: 'tuft', n: 520, size: [4.6, 9.2], groups: 70, spread: 15, tint: 0.82, on: GRASS }, { shape: 'flower', n: 90, size: [4.2, 6.5], groups: 16, spread: 13, colors: ['#ffffff', '#ffe04a', '#ff9ec4', '#c9a4ff'], on: GRASS }],
  DarkForest: [{ shape: 'tuft', n: 360, size: [4.6, 9.7], groups: 60, spread: 15, tint: 0.9, on: ANY }, { shape: 'mushroom', n: 34, size: [3.8, 8.0], groups: 9, spread: 9, colors: ['#7fe9d6', '#b58cff', '#ff9bd1'], glow: 0.55, on: ANY }],
  BeachParty: [{ shape: 'reed', n: 170, size: [6.3, 12.6], groups: 15, spread: 7, colors: ['#b9bf62', '#94a552', '#d3c878'], on: SAND }, { shape: 'rock', n: 46, size: [1.5, 4.2], groups: 18, spread: 11, colors: ['#cbb79a', '#b7a48f', '#e4d5bb'], on: SAND }],
  Sand: [{ shape: 'reed', n: 130, size: [5.0, 10.5], groups: 14, spread: 7, colors: ['#b39a55', '#8f9350', '#c9ad68'], on: ANY }, { shape: 'rock', n: 60, size: [1.7, 5.9], groups: 18, spread: 13, colors: ['#c98f62', '#b27a52', '#dba878'], on: ANY }],
  Ice: [{ shape: 'crystal', n: 44, size: [5.0, 13.7], groups: 12, spread: 11, colors: ['#bfeaff', '#93d3ff', '#e6f8ff'], glow: 0.12, on: ANY }],
  Cave: [{ shape: 'crystal', n: 46, size: [4.6, 13.7], groups: 12, spread: 10, colors: ['#6fe0ff', '#b48cff', '#ff8fd8'], glow: 0.6, on: ANY }, { shape: 'rock', n: 50, size: [1.7, 5.5], groups: 18, spread: 13, tint: 0.85, on: ANY }],
  Candy: [{ shape: 'drop', n: 60, size: [2.7, 6.3], groups: 18, spread: 13, colors: ['#ff7eb6', '#ffd84d', '#8fe388', '#7fcfff', '#c79bff', '#ff9e5e'], on: ANY }],
};

function dice(seed: number): () => number { let a = seed; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/** Collects triangles with a shade per corner; every shape is one unit tall and stands on the ground. */
class Mould {
  private p: number[] = []; private n: number[] = []; private c: number[] = [];
  corner(x: number, y: number, z: number, normal: Vector3, shade: Color): void { this.p.push(x, y, z); this.n.push(normal.x, normal.y, normal.z); this.c.push(shade.r, shade.g, shade.b); }
  add(g: BufferGeometry, at: Matrix4, shade: (y: number) => Color): void {
    const f = (g.index ? g.toNonIndexed() : g.clone()).applyMatrix4(at), p = f.attributes.position, n = f.attributes.normal;
    for (let i = 0; i < p.count; i++) this.corner(p.getX(i), p.getY(i), p.getZ(i), new Vector3(n.getX(i), n.getY(i), n.getZ(i)), shade(p.getY(i)));
  }
  build(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.p), 3)); g.setAttribute('normal', new BufferAttribute(new Float32Array(this.n), 3)); g.setAttribute('color', new BufferAttribute(new Float32Array(this.c), 3));
    return g;
  }
}
const grey = (v: number): Color => new Color(v, v, v);
function blades(m: Mould, count: number, width: number, lean: number, tall = 1): void {
  const up = new Vector3(0, 1, 0), r = dice(count * 31);
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2 + r() * 0.8, h = tall * (0.62 + r() * 0.38), out = lean * (0.5 + r() * 0.8), dx = Math.cos(a), dz = Math.sin(a), base = 0.09, row = (t: number): [Vector3, Vector3] => { const c = new Vector3(dx * (base + out * t * t), h * t, dz * (base + out * t * t)), w = width * (1 - t * t) * 0.5; return [c.clone().add(new Vector3(-dz * w, 0, dx * w)), c.add(new Vector3(dz * w, 0, -dx * w))]; };
    const steps = [0, 0.4, 0.75, 1].map((t) => ({ t, e: row(t) }));
    for (let k = 0; k < 3; k++) { const [a0, a1] = steps[k].e, [b0, b1] = steps[k + 1].e, s0 = grey(0.62 + steps[k].t * 0.5), s1 = grey(0.62 + steps[k + 1].t * 0.5); m.corner(...a0.toArray(), up, s0); m.corner(...a1.toArray(), up, s0); m.corner(...b0.toArray(), up, s1); if (k < 2) { m.corner(...a1.toArray(), up, s0); m.corner(...b1.toArray(), up, s1); m.corner(...b0.toArray(), up, s1); } }
  }
}
function shape(kind: Shape): BufferGeometry {
  const m = new Mould(), at = new Matrix4(), lathe = (points: [number, number][], sides = 12) => new LatheGeometry(points.map(([x, y]) => new Vector2(x, y)), sides);
  if (kind === 'tuft') blades(m, 7, 0.17, 0.42);
  if (kind === 'reed') blades(m, 9, 0.075, 0.55);
  if (kind === 'corn') {
    // A stalk with long leaves on both sides and a plume of grain at the top.
    const up = new Vector3(0, 1, 0), r = dice(7), leaf = (y: number, a: number, long: number, wide: number, rise: number) => {
      const dx = Math.cos(a), dz = Math.sin(a), p = (t: number, side: number): [number, number, number] => { const out = long * t, w = wide * Math.sin(Math.PI * Math.min(1, 0.12 + t * 0.95)) * side; return [dx * out - dz * w, y + rise * Math.sin(t * 2.3) * long, dz * out + dx * w]; };
      for (let k = 0; k < 3; k++) { const a0 = k / 3, b0 = (k + 1) / 3, s0 = grey(0.7 + a0 * 0.35), s1 = grey(0.7 + b0 * 0.35); m.corner(...p(a0, -1), up, s0); m.corner(...p(a0, 1), up, s0); m.corner(...p(b0, -1), up, s1); m.corner(...p(a0, 1), up, s0); m.corner(...p(b0, 1), up, s1); m.corner(...p(b0, -1), up, s1); }
    };
    m.add(new CylinderGeometry(0.014, 0.022, 0.9, 5).translate(0, 0.45, 0), at.identity(), (y) => grey(0.6 + y * 0.4));
    for (let i = 0; i < 7; i++) leaf(0.1 + i * 0.09, i * 2.5 + r() * 0.5, 0.3 - i * 0.018, 0.034, 0.75);
    for (let i = 0; i < 11; i++) { const y = 0.68 + (i / 11) * 0.3, a = i * 2.4, w = 0.05 * (1 - i / 14); m.add(new IcosahedronGeometry(0.036, 0), at.makeTranslation(Math.cos(a) * w, y, Math.sin(a) * w), () => grey(1.12)); }
  }
  if (kind === 'tree') {
    const branch = (from: Vector3, dir: Vector3, long: number, thick: number, depth: number, r: () => number): void => {
      const to = from.clone().addScaledVector(dir, long), turn = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), dir);
      m.add(new CylinderGeometry(thick * 0.6, thick, long, 5), at.compose(from.clone().lerp(to, 0.5), turn, new Vector3(1, 1, 1)), (y) => grey(0.6 + y * 0.5));
      if (depth) for (let i = 0; i < 3; i++) { const a = r() * 6.28; branch(from.clone().lerp(to, 0.55 + i * 0.22), dir.clone().add(new Vector3(Math.cos(a) * 0.85, 0.25, Math.sin(a) * 0.85)).normalize(), long * 0.52, thick * 0.55, depth - 1, r); }
    };
    branch(new Vector3(), new Vector3(0.08, 1, 0).normalize(), 0.52, 0.045, 2, dice(19));
  }
  if (kind === 'cotton') {
    m.add(new CylinderGeometry(0.02, 0.03, 0.7, 5).translate(0, 0.35, 0), at.identity(), () => new Color('#8d7a63'));
    for (const [x, y, z, s] of [[0, 0.84, 0, 0.17], [0.17, 0.62, 0.06, 0.13], [-0.13, 0.56, 0.12, 0.12], [-0.03, 0.48, -0.17, 0.11]]) m.add(new IcosahedronGeometry(s, 1), at.makeTranslation(x, y, z), (h) => grey(0.86 + h * 0.2));
  }
  if (kind === 'flower') {
    blades(m, 3, 0.1, 0.3, 0.5);
    const green = new Color('#6fae3c'), face = new Vector3(0.35, 0.94, 0).normalize(), turn = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), face), c = new Vector3(0.05, 0.9, 0);
    m.add(lathe([[0.02, 0], [0.016, 0.9]], 4), at.identity(), () => green);
    for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2, q = (r: number, w: number, y = 0) => new Vector3(Math.cos(a) * r - Math.sin(a) * w, y, Math.sin(a) * r + Math.cos(a) * w).applyQuaternion(turn).add(c), p = [q(0.04, 0), q(0.17, 0.08, 0.02), q(0.28, 0.045, 0.05), q(0.28, -0.045, 0.05), q(0.17, -0.08, 0.02)]; for (const [i1, i2] of [[1, 2], [2, 3], [3, 4]]) { m.corner(...p[0].toArray(), face, grey(0.82)); m.corner(...p[i1].toArray(), face, grey(1.02)); m.corner(...p[i2].toArray(), face, grey(1.05)); } }
    m.add(new IcosahedronGeometry(0.075, 1), at.makeTranslation(c.x, c.y + 0.03, c.z), () => new Color('#f0a020'));
  }
  if (kind === 'rock') {
    const g = new IcosahedronGeometry(0.62, 2), p = g.attributes.position, v = new Vector3();
    for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i); const k = 1 + 0.17 * Math.sin(v.x * 5.1 + 1) * Math.cos(v.z * 4.3) + 0.1 * Math.sin(v.y * 7 + v.x * 3); p.setXYZ(i, v.x * k * 1.25, Math.max(-0.1, v.y * k * 0.8 + 0.28), v.z * k); }
    g.computeVertexNormals(); m.add(g, at.identity(), (y) => grey(0.7 + y * 0.42));
  }
  if (kind === 'crystal') for (const [x, z, h, w, tx, tz] of [[0, 0, 1, 0.17, 0, 0], [0.2, 0.08, 0.66, 0.12, -0.3, 0.16], [-0.17, 0.12, 0.55, 0.11, 0.22, 0.34], [0.03, -0.2, 0.45, 0.1, -0.05, -0.5]]) {
    const g = lathe([[w * 0.75, -0.05], [w, h * 0.68], [0.001, h]], 6).toNonIndexed(); g.computeVertexNormals(); m.add(g, at.makeRotationFromQuaternion(new Quaternion().setFromAxisAngle(new Vector3(tz, 0, tx).normalize(), Math.hypot(tx, tz))).setPosition(x, 0, z), (y) => grey(0.66 + y * 0.5));
  }
  if (kind === 'drop') m.add(lathe([[0.001, 1], [0.16, 0.97], [0.31, 0.84], [0.42, 0.6], [0.5, 0.3], [0.54, 0.1], [0.5, 0], [0.001, 0]], 18), at.identity(), (y) => grey(0.78 + y * 0.32));
  if (kind === 'mushroom') { m.add(lathe([[0.13, 0], [0.09, 0.3], [0.08, 0.66]], 9), at.identity(), () => new Color('#efe4d2')); m.add(lathe([[0.001, 1], [0.2, 0.96], [0.37, 0.84], [0.46, 0.66], [0.44, 0.58], [0.25, 0.62], [0.06, 0.64]], 16), at.identity(), (y) => grey(0.62 + y * 0.5)); }
  return m.build();
}

/** Reads the colour a ray found on a textured mesh. */
class Dropper {
  private seen = new Map<Texture, Uint8ClampedArray | null>();
  read(hit: Intersection): Color {
    const m = (Array.isArray((hit.object as Mesh).material) ? ((hit.object as Mesh).material as Material[])[0] : (hit.object as Mesh).material) as MeshStandardMaterial, out = m.color.clone(), N = 128;
    if (!m.map || !hit.uv) return out;
    if (!this.seen.has(m.map)) { const c = document.createElement('canvas'); c.width = c.height = N; const g = c.getContext('2d', { willReadFrequently: true })!; try { g.drawImage(m.map.image as CanvasImageSource, 0, 0, N, N); this.seen.set(m.map, g.getImageData(0, 0, N, N).data); } catch { this.seen.set(m.map, null); } }
    const data = this.seen.get(m.map), wrap = (v: number) => Math.min(N - 1, Math.floor((((v % 1) + 1) % 1) * N));
    if (!data) return out;
    const i = (wrap(hit.uv.y) * N + wrap(hit.uv.x)) * 4;
    return out.multiply(new Color().setRGB(data[i] / 255, data[i + 1] / 255, data[i + 2] / 255, 'srgb'));
  }
}

/** Plants grass, flowers, stones or crystals on the real floor of a room, one draw call per kind. */
export function dressPlace(scene: Scene, room: Object3D, place: string): void {
  const crops = CROPS[place]; if (!crops) return;
  room.updateWorldMatrix(true, true);
  const targets: Mesh[] = []; room.traverse((o) => { if (o instanceof Mesh && !o.userData.hull && o.visible && !(o.material as Material).userData?.sky) targets.push(o); });
  const ray = new Raycaster(), down = new Vector3(0, -1, 0), dropper = new Dropper(), roll = dice(place.length * 977 + 5), up = new Vector3(0, 1, 0), hsl = { h: 0, s: 0, l: 0 };
  /** The floor below a point, or nothing where a thing stands or the ground is steep. */
  const floor = (x: number, z: number): { at: Vector3; color: Color } | null => {
    ray.set(new Vector3(x, 60, z), down); ray.far = 160;
    const hit = ray.intersectObjects(targets, false).find((h) => h.face);
    if (!hit || hit.point.y > -12 || hit.face!.normal.clone().transformDirection(hit.object.matrixWorld).y < 0.75) return null;
    return { at: hit.point, color: dropper.read(hit) };
  };
  for (const crop of crops) {
    const spots: { m: Matrix4; c: Color }[] = [], centres: Vector2[] = [];
    for (let i = 0; i < crop.groups * 3 && centres.length < crop.groups; i++) { const x = -108 - roll() ** 1.5 * 230, z = (roll() - 0.5) * (260 - x * 0.7), f = floor(x, z); if (!f) continue; f.color.getHSL(hsl); if (crop.on(hsl.h, hsl.s, hsl.l)) centres.push(new Vector2(x, z)); }
    if (!centres.length) continue;
    // Rays are dear, so members of a group stand on the height found at their centre and one neighbour.
    for (const c of centres) {
      const here = floor(c.x, c.y)!, there = floor(c.x + crop.spread * 0.7, c.y + crop.spread * 0.4) ?? here, slope = (there.at.y - here.at.y) / (crop.spread * 0.81);
      if (Math.abs(slope) > 0.5) continue;
      for (let k = Math.ceil(crop.n / centres.length); k > 0; k--) {
        const a = roll() * Math.PI * 2, r = Math.sqrt(roll()) * crop.spread, dx = Math.cos(a) * r, dz = Math.sin(a) * r, size = crop.size[0] + roll() * (crop.size[1] - crop.size[0]), y = here.at.y + slope * (dx * 0.87 + dz * 0.49) - 0.3;
        const color = crop.colors ? new Color(crop.colors[Math.floor(roll() * crop.colors.length)]) : here.color.clone().multiplyScalar((crop.tint ?? 1) * (0.92 + roll() * 0.3));
        spots.push({ m: new Matrix4().compose(new Vector3(c.x + dx, y, c.y + dz), new Quaternion().setFromAxisAngle(up, roll() * Math.PI * 2), new Vector3(size * (0.85 + roll() * 0.4), size, size * (0.85 + roll() * 0.4))), c: color });
      }
    }
    if (!spots.length) continue;
    const soft = crop.shape === 'tuft' || crop.shape === 'reed' || crop.shape === 'flower', material = new MeshLambertMaterial({ vertexColors: true, side: soft ? DoubleSide : 0 });
    if (soft) sway(material, 0.22, 'y');
    else if (crop.glow) material.onBeforeCompile = (p) => { p.fragmentShader = p.fragmentShader.replace('#include <emissivemap_fragment>', `totalEmissiveRadiance += diffuseColor.rgb * ${crop.glow!.toFixed(2)};`); };
    const mesh = new InstancedMesh(shape(crop.shape), material, spots.length);
    spots.forEach((s, i) => { mesh.setMatrixAt(i, s.m); mesh.setColorAt(i, s.c); });
    mesh.receiveShadow = true; mesh.frustumCulled = false;
    scene.add(mesh);
  }
}

/** What grows on each kind of landscape: tall and bright, as the cards call it up in the show. */
const FIELDS: Record<string, { shape: Shape; n: number; size: [number, number]; colors: string[]; glow: number; edge: boolean }[]> = {
  Corn: [{ shape: 'corn', n: 26, size: [2.7, 4.7], colors: ['#ffe936', '#f4d92a', '#fff26b'], glow: 0.42, edge: true }],
  Plains: [{ shape: 'tuft', n: 34, size: [0.7, 1.5], colors: ['#4aa8ff', '#6cc4ff', '#3d8fe6'], glow: 0.35, edge: false }],
  Swamp: [{ shape: 'tree', n: 3, size: [3.2, 5], colors: ['#5b4431', '#4a3a2c'], glow: 0.05, edge: true }, { shape: 'reed', n: 16, size: [0.9, 1.9], colors: ['#8a9a3f', '#6d8245'], glow: 0.2, edge: false }],
  Cotton: [{ shape: 'cotton', n: 13, size: [1.3, 2.4], colors: ['#ffffff', '#ffe6f2'], glow: 0.22, edge: true }],
  Sand: [{ shape: 'reed', n: 13, size: [0.8, 1.7], colors: ['#d9a552', '#c4873f'], glow: 0.15, edge: false }],
};
/** The fields on the board. They stand ready, or sprout from the ground when told to. */
export class Fields {
  private births: InstancedBufferAttribute[] = [];
  constructor(scene: Object3D, lands: Land[][]) {
    const roll = dice(4242), up = new Vector3(0, 1, 0), all = new Map<string, { spots: { m: Matrix4; c: Color; wait: number }[]; crop: (typeof FIELDS)[string][number] }>();
    lands.forEach((lanes, side) => lanes.forEach((land, lane) => (FIELDS[land] ?? []).forEach((crop, i) => {
      const key = `${land}${i}`, { spots } = all.get(key) ?? all.set(key, { spots: [], crop }).get(key)!;
      for (let made = 0, tries = 0; made < crop.n && tries < 400; tries++) {
        // Tall things keep to the borders, so they frame the creatures and never hide them.
        const x = 1 + roll() * 21.2, rim = HALF_LANE - 0.9, z = crop.edge ? (roll() < 0.5 ? -1 : 1) * (rim + 0.25 - roll() ** 1.6 * 1.3) : (roll() * 2 - 1) * rim, size = crop.size[0] + roll() * (crop.size[1] - crop.size[0]);
        if (Math.hypot((x - 6.4) * 0.8, z) < 3 || Math.hypot(x - 17.6, z) < 3.9) continue;
        made++;
        spots.push({ m: new Matrix4().compose(new Vector3((side ? -1 : 1) * x, GROUND - 0.12, LANE_Z[lane] + z), new Quaternion().setFromAxisAngle(up, roll() * 6.28), new Vector3(size, size, size)), c: new Color(crop.colors[Math.floor(roll() * crop.colors.length)]), wait: x * 0.035 + roll() * 0.35 });
      }
    })));
    for (const { spots, crop } of all.values()) {
      const leafy = crop.shape !== 'tree' && crop.shape !== 'cotton', material = new MeshLambertMaterial({ vertexColors: true, side: leafy ? DoubleSide : 0 });
      sway(material, crop.shape === 'tree' ? 0.03 : 0.16, 'y');
      const bend = material.onBeforeCompile, geometry = shape(crop.shape), born = new InstancedBufferAttribute(new Float32Array(spots.length).fill(-99), 1), wait = new InstancedBufferAttribute(Float32Array.from(spots, (s) => s.wait), 1);
      geometry.setAttribute('born', born); geometry.setAttribute('wait', wait); this.births.push(born);
      material.onBeforeCompile = (p, r) => {
        bend.call(material, p, r);
        p.vertexShader = p.vertexShader.replace('#include <common>', '#include <common>\nattribute float born, wait;').replace('#include <project_vertex>', 'float age_ = clamp((uTime - born - wait) / .6, 0., 1.), k_ = age_ - 1.; transformed *= vec3(age_, 1. + k_ * k_ * (2.7 * k_ + 1.7), age_);\n#include <project_vertex>');
        p.fragmentShader = p.fragmentShader.replace('#include <emissivemap_fragment>', `totalEmissiveRadiance += diffuseColor.rgb * ${crop.glow.toFixed(2)};`);
      };
      material.customProgramCacheKey = () => `field${crop.glow}${crop.shape === 'tree'}`;
      const mesh = new InstancedMesh(geometry, material, spots.length);
      spots.forEach((s, i) => { mesh.setMatrixAt(i, s.m); mesh.setColorAt(i, s.c); });
      mesh.castShadow = crop.shape === 'corn' || crop.shape === 'tree'; mesh.receiveShadow = true; mesh.frustumCulled = false; scene.add(mesh);
    }
  }
  /** Everything sprouts again, starting after `delay` seconds. */
  grow(delay: number): void { for (const b of this.births) { (b.array as Float32Array).fill(TIME.value + delay); b.needsUpdate = true; } }
}
