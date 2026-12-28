import { BufferAttribute, BufferGeometry, CircleGeometry, Group, Mesh, MeshBasicMaterial, Vector3, type Material, type Object3D } from 'three';
import { makeCanvas } from './assets';
import { calm, FLAT } from './kit3d';

/** The campaign map as a pop-up book. The original map is a flat picture made of cut-outs that all lie on the ground;
 *  here the trees, buildings, mountains and signs stand up, the plateau gets real cliffs, and only true ground cover stays flat. */
export interface MapLand {
  group: Group;
  /** Free space around a spot: distance to the nearest scenery and to the area hidden behind it, or 0 near the cliffs. */
  clear(x: number, z: number): number;
}
/** Drawings that belong on the ground (stones, sand, water, sweets, bones), by atlas and centre of their picture. */
const FLOOR: Record<string, [number, number][]> = {
  '01': [[0.493, 0.203], [0.947, 0.468]],
  '02': [[0.186, 0.235], [0.066, 0.423], [0.189, 0.236], [0.265, 0.47], [0.265, 0.619], [0.362, 0.322], [0.676, 0.827], [0.753, 0.852]],
  '03': [[0.847, 0.952]],
  '04': [[0.403, 0.075], [0.404, 0.684], [0.692, 0.668], [0.72, 0.397], [0.782, 0.797], [0.88, 0.54], [0.936, 0.559], [0.929, 0.477], [0.98, 0.379], [0.977, 0.552], [0.982, 0.458], [0.983, 0.454], [0.986, 0.488]],
};
const FIRS: [number, number] = [0.141, 0.549];
const DEPTH = 13;
/** Colour of the far distance, for the fog and the background. */
export const HAZE = '#a9d6d2';
interface Bit { pos: number[]; uv: number[]; x0: number; x1: number; z0: number; z1: number; y: number; u: number; v: number }

class Sheet {
  pos: number[] = []; uv: number[] = []; tint: number[] = [];
  add(x: number, y: number, z: number, u: number, v: number, shade = 1): void { this.pos.push(x, y, z); this.uv.push(u, v); this.tint.push(shade, shade, shade); }
  mesh(material: Material, order: number): Mesh {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array(this.uv), 2));
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.tint), 3));
    const m = new Mesh(g, material); m.renderOrder = order;
    return m;
  }
}
/** Triangles of a mesh in world space, nine numbers for positions and six for the picture each. */
function triangles(m: Mesh): { pos: number[]; uv: number[] }[] {
  const { position, uv } = m.geometry.attributes, index = m.geometry.index, p = new Vector3(), out: { pos: number[]; uv: number[] }[] = [];
  const count = index ? index.count : position.count;
  for (let i = 0; i < count; i += 3) {
    const t = { pos: [] as number[], uv: [] as number[] };
    for (let k = 0; k < 3; k++) { const a = index ? index.getX(i + k) : i + k; p.fromBufferAttribute(position, a).applyMatrix4(m.matrixWorld); t.pos.push(p.x, p.y, p.z); t.uv.push(uv.getX(a), uv.getY(a)); }
    out.push(t);
  }
  return out;
}
/** Splits a merged illustration back into its separate drawings. */
function pieces(m: Mesh): Bit[] {
  const tris = triangles(m), parent = tris.map((_, i) => i), seen = new Map<string, number>();
  const find = (i: number): number => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  tris.forEach((t, i) => { for (let k = 0; k < 3; k++) {
    const key = `${t.pos[k * 3].toFixed(2)},${t.pos[k * 3 + 1].toFixed(2)},${t.pos[k * 3 + 2].toFixed(2)},${t.uv[k * 2].toFixed(3)},${t.uv[k * 2 + 1].toFixed(3)}`, other = seen.get(key);
    if (other === undefined) seen.set(key, i); else parent[find(i)] = find(other);
  } });
  const bits = new Map<number, Bit>();
  tris.forEach((t, i) => { const r = find(i), b = bits.get(r) ?? { pos: [], uv: [], x0: 0, x1: 0, z0: 0, z1: 0, y: 0, u: 0, v: 0 }; bits.set(r, b); b.pos.push(...t.pos); b.uv.push(...t.uv); });
  for (const b of bits.values()) {
    const range = (a: number[], step: number, at: number): [number, number] => { let lo = Infinity, hi = -Infinity; for (let i = at; i < a.length; i += step) { lo = Math.min(lo, a[i]); hi = Math.max(hi, a[i]); } return [lo, hi]; };
    [b.x0, b.x1] = range(b.pos, 3, 0); [b.z0, b.z1] = range(b.pos, 3, 2); b.y = range(b.pos, 3, 1)[1];
    const u = range(b.uv, 2, 0), v = range(b.uv, 2, 1); b.u = (u[0] + u[1]) / 2; b.v = (v[0] + v[1]) / 2;
  }
  return [...bits.values()];
}
const isAt = (b: Bit, [u, v]: [number, number]): boolean => Math.abs(b.u - u) < 0.006 && Math.abs(b.v - v) < 0.006;

/** Stands one drawing up at its lower edge, with a cardboard thickness behind it and a shadow on the ground. */
function stand(b: Bit, sheet: Sheet, shade: Sheet, dx = 0, y = 0, dz = 0): void {
  const base = b.z0 + dz - b.y * 0.12, n = b.pos.length / 3; // drawings painted on top of others stand a little in front
  for (const back of [0.27, 0.18, 0.09, 0]) for (let i = 0; i < n; i++) sheet.add(b.pos[i * 3] + dx, y + b.pos[i * 3 + 2] - b.z0 - 0.05, base + back, b.uv[i * 2], b.uv[i * 2 + 1], back ? 0.2 : 1);
  const lift = y + 0.2 + (shade.pos.length / 3) * 0.000012;
  for (let i = 0; i < n; i++) { const h = b.pos[i * 3 + 2] - b.z0; shade.add(b.pos[i * 3] + dx - h * 0.42, lift, base + 0.3 + h * 0.36, b.uv[i * 2], b.uv[i * 2 + 1]); }
}

/** The ground picture with the green lowland around it pushed down, so the painted edge becomes a cliff. */
function terrain(m: Mesh): { mesh: Mesh; low: string; lowland: [number, number][]; high(x: number, z: number): boolean } {
  const map = (m.material as MeshBasicMaterial).map!, img = map.image as ImageBitmap, [, g] = makeCanvas(img.width, img.height);
  g.drawImage(img, 0, 0);
  const px = g.getImageData(0, 0, img.width, img.height).data, tris = triangles(m), CELL = 2;
  const isLow = (u: number, v: number): number => {
    const o = (Math.min(img.height - 1, Math.max(0, Math.floor(v * img.height))) * img.width + Math.min(img.width - 1, Math.max(0, Math.floor(u * img.width)))) * 4;
    return px[o + 1] > px[o] && px[o + 1] > px[o + 2] ? 1 : 0;
  };
  let edge = 0;
  for (const { pos: p } of tris) edge = Math.max(edge, Math.hypot(p[0] - p[3], p[2] - p[5]), Math.hypot(p[3] - p[6], p[5] - p[8]), Math.hypot(p[0] - p[6], p[2] - p[8]));
  const n = Math.min(12, Math.ceil(edge / 2)), pts: { x: number; z: number; u: number; v: number }[] = [], cells = new Map<string, [number, number]>();
  const cell = (x: number, z: number) => `${Math.floor(x / CELL)},${Math.floor(z / CELL)}`;
  for (const { pos: p, uv: t } of tris) {
    const at = (i: number, j: number) => {
      const a = i / n, b = j / n, c = 1 - a - b, w = { x: p[0] * c + p[3] * a + p[6] * b, z: p[2] * c + p[5] * a + p[8] * b, u: t[0] * c + t[2] * a + t[4] * b, v: t[1] * c + t[3] * a + t[5] * b };
      pts.push(w);
      const k = cell(w.x, w.z), s = cells.get(k) ?? [0, 0]; s[0] += isLow(w.u, w.v); s[1]++; cells.set(k, s);
    };
    for (let i = 0; i < n; i++) for (let j = 0; j < n - i; j++) { at(i, j); at(i + 1, j); at(i, j + 1); if (i + j < n - 1) { at(i + 1, j); at(i + 1, j + 1); at(i, j + 1); } }
  }
  const smooth = new Map<string, number>();
  const depth = (cx: number, cz: number): number => {
    const k = `${cx},${cz}`; let d = smooth.get(k);
    if (d === undefined) {
      let sum = 0, count = 0;
      for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) { const s = cells.get(`${cx + i},${cz + j}`); if (s) { sum += s[0] / s[1]; count++; } }
      const t = Math.max(0, Math.min(1, ((count ? sum / count : 1) - 0.52) / 0.44)); d = -DEPTH * t * t * (3 - 2 * t);
      smooth.set(k, d);
    }
    return d;
  };
  const sheet = new Sheet();
  for (const w of pts) {
    const fx = w.x / CELL - 0.5, fz = w.z / CELL - 0.5, x = Math.floor(fx), z = Math.floor(fz), a = fx - x, b = fz - z;
    const y = (depth(x, z) * (1 - a) + depth(x + 1, z) * a) * (1 - b) + (depth(x, z + 1) * (1 - a) + depth(x + 1, z + 1) * a) * b;
    sheet.add(w.x, y, w.z, w.u, w.v);
  }
  const o = (Math.floor(img.height * 0.46) * img.width + 40) * 4;
  const lowland = [...smooth].filter(([, d]) => d < -DEPTH + 0.05).map(([k]) => k.split(',').map((c) => (Number(c) + 0.5) * CELL) as [number, number]);
  const high = (x: number, z: number): boolean => [[0, 0], [5, 0], [-5, 0], [0, 5], [0, -5]].every(([a, b]) => (smooth.get(`${Math.floor((x + a) / CELL)},${Math.floor((z + b) / CELL)}`) ?? -1) === 0);
  return { mesh: sheet.mesh(new MeshBasicMaterial({ map }), 0), low: `rgb(${px[o]},${px[o + 1]},${px[o + 2]})`, lowland, high };
}

export function mapLand(model: Object3D): MapLand {
  const group = new Group(), solid: Bit[] = [];
  let low = '#46703f', lowland: [number, number][] = [], high = (_x: number, _z: number): boolean => true, firs: { bit: Bit; sheet: Sheet; shade: Sheet } | null = null;
  const finish: (() => void)[] = [];
  model.updateMatrixWorld(true);
  const meshes: Mesh[] = [];
  model.traverse((o) => { if (o instanceof Mesh) meshes.push(o); });
  const atlases = new Map<string, Mesh[]>();
  for (const m of meshes) {
    const { map } = m.material as MeshBasicMaterial, name = m.name + (m.material as Material).name;
    if (map) map.anisotropy = 8;
    if (/Ground/.test(name)) { const t = terrain(m); group.add(t.mesh); ({ low, lowland, high } = t); }
    else if (/Road/.test(name)) {
      const road = new Sheet();
      for (const t of triangles(m)) for (let k = 0; k < 3; k++) road.add(t.pos[k * 3], 0.08, t.pos[k * 3 + 2], t.uv[k * 2], t.uv[k * 2 + 1]);
      group.add(road.mesh(new MeshBasicMaterial({ map, transparent: true, depthWrite: false }), 1));
    } else { const id = /Atlas(\d\d)/.exec(name)?.[1] ?? ''; atlases.set(id, [...(atlases.get(id) ?? []), m]); }
  }
  for (const [id, list] of atlases) {
    const { map } = list[0].material as MeshBasicMaterial, floor = new Sheet(), up = new Sheet(), shade = new Sheet();
    for (const b of list.flatMap(pieces).sort((a, c) => a.y - c.y)) {
      if (FLOOR[id]?.some((f) => isAt(b, f))) { for (let i = 0; i < b.pos.length / 3; i++) floor.add(b.pos[i * 3], 0.12, b.pos[i * 3 + 2], b.uv[i * 2], b.uv[i * 2 + 1]); continue; }
      stand(b, up, shade);
      solid.push(b);
      if (id === '01' && isAt(b, FIRS)) firs = { bit: b, sheet: up, shade };
    }
    finish.push(() => group.add(
      floor.mesh(new MeshBasicMaterial({ map, transparent: true, depthWrite: false }), 2),
      shade.mesh(new MeshBasicMaterial({ map, color: '#000000', transparent: true, opacity: 0.2, alphaTest: 0.08 }), 3),
      up.mesh(new MeshBasicMaterial({ map, vertexColors: true, alphaTest: 0.5, alphaToCoverage: true }), 0)));
  }
  // Woods on the lowland, always in the same spots.
  if (firs) {
    const { bit, sheet, shade } = firs;
    let seed = 7; const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647, put: [number, number][] = [];
    for (let i = 0; i < 500 && put.length < 60 && lowland.length; i++) {
      const [x, z] = lowland[Math.floor(random() * lowland.length)];
      if (put.some(([a, b]) => Math.hypot(a - x, b - z) < 11)) continue;
      put.push([x, z]);
      stand(bit, sheet, shade, x - (bit.x0 + bit.x1) / 2, -DEPTH, z - bit.z0);
    }
  }
  for (const f of finish) f();
  const plain = new Mesh(new CircleGeometry(1400, 48).rotateX(-Math.PI / 2), new MeshBasicMaterial({ color: low }));
  plain.position.set(-20, -DEPTH - 0.15, 60);
  group.add(plain);
  return { group, clear: (x, z) => (high(x, z) ? Math.min(...solid.map((b) => Math.hypot(Math.max(b.x0 - x, 0, x - b.x1), Math.max(b.z0 - z, 0, z - b.z1)))) : 0) };
}

/** Soft shadows of clouds drifting over the land. */
export function clouds(map: MeshBasicMaterial['map']): { group: Group; drift(now: number): void } {
  const group = new Group();
  for (let i = 0; i < 7; i++) {
    const c = new Mesh(FLAT, new MeshBasicMaterial({ map, transparent: true, opacity: 0.3, depthWrite: false }));
    c.renderOrder = 4; c.scale.set(46 + (i % 3) * 14, 1, 26 + (i % 2) * 10); c.position.y = 0.3;
    group.add(c);
  }
  return { group, drift: (now) => group.children.forEach((c, i) => c.position.set(((i * 83 + (calm.matches ? 0 : now / 700)) % 300) - 150, 0.3, -20 + ((i * 53) % 230))) };
}
