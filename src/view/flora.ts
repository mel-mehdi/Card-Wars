import { AdditiveBlending, BufferGeometry, BoxGeometry, Color, ConeGeometry, CylinderGeometry, DoubleSide, Float32BufferAttribute, Group, IcosahedronGeometry, InstancedMesh, Matrix4, Mesh, MeshToonMaterial, Quaternion, ShaderMaterial, SphereGeometry, TorusGeometry, Vector3, type Object3D } from 'three';
import { HALF, meadow, SIZE, stream, type Island } from '../world/land';
import { dice, noise } from '../world/noise';
import { grey, Mould, shape, type Shape } from './scenery';
import { ramp, sway, TIME } from './look';

/** Plants, rocks and landmarks of the open world. Everything here is built from simple shapes in code. */
type Kind = Exclude<Shape, 'tree'> | 'bare' | 'oak' | 'pine' | 'palm' | 'cactus' | 'lolly' | 'spike' | 'bale' | 'bush' | 'cypress' | 'mesa' | 'scarecrow' | 'fin' | 'mound' | 'slab';
interface Crop {
  kind: Kind; /** How many stand in one square of the map, at most. */ n: number; size: [number, number]; colors: string[];
  /** Grows in patches: higher means fewer and denser. */ patch?: number;
  /** Radius that blocks the way, per unit of size. */ solid?: number;
}
const CELL = 64, ROWS = SIZE / CELL;
const CROPS: Record<string, Crop[]> = {
  TreeFort: [{ kind: 'oak', n: 8, size: [8, 13], colors: ['#6fc04a', '#84cc55', '#5fb144'], solid: 0.07, patch: 0 }, { kind: 'bush', n: 7, size: [1.6, 3.6], colors: ['#6fbb4c', '#5fae45'], patch: 0.05, solid: 0.42 }, { kind: 'tuft', n: 90, size: [0.6, 1.5], colors: ['#7fc24c', '#6db544'] }, { kind: 'flower', n: 26, size: [0.9, 1.5], colors: ['#ffffff', '#ffe04a', '#ffb0cf'], patch: 0.05 }, { kind: 'rock', n: 2, size: [1, 2.8], colors: ['#b9bcc0', '#a7abb2'], solid: 0.7 }],
  Picnic: [{ kind: 'corn', n: 150, size: [2.4, 3.4], colors: ['#f0cf45', '#e6bd3a', '#f7dc62'], patch: 0.2 }, { kind: 'scarecrow', n: 1.6, size: [4.4, 5.2], colors: ['#ffffff'], solid: 0.08 }, { kind: 'bale', n: 2, size: [1.8, 2.8], colors: ['#f3d469', '#ecc658'], solid: 0.75 }, { kind: 'oak', n: 1.5, size: [7, 11], colors: ['#8fc64a', '#a6cf55'], solid: 0.07 }, { kind: 'bush', n: 3, size: [1.4, 2.8], colors: ['#8cc04a'], solid: 0.42 }, { kind: 'flower', n: 26, size: [0.9, 1.4], colors: ['#ff8a5c', '#ffffff'], patch: 0.05 }],
  Candy: [{ kind: 'lolly', n: 5, size: [6, 11], colors: ['#ff6fae', '#8fe388', '#7fcfff', '#ffd84d', '#c79bff'], solid: 0.05 }, { kind: 'drop', n: 7, size: [1, 4.4], colors: ['#ff7eb6', '#ffd84d', '#8fe388', '#7fcfff', '#c79bff', '#ff9e5e'], solid: 0.52 }, { kind: 'bush', n: 6, size: [2, 4.6], colors: ['#ffb3d3', '#ffc9e0', '#ff9cc6'], solid: 0.42 }, { kind: 'cotton', n: 10, size: [2, 4], colors: ['#ffffff', '#ffe2ef'], patch: 0 }, { kind: 'tuft', n: 60, size: [0.5, 1.1], colors: ['#ff9fc6', '#f688b6'] }],
  BeachParty: [{ kind: 'palm', n: 5, size: [8, 13], colors: ['#6cc552', '#84cf58'], solid: 0.045 }, { kind: 'reed', n: 34, size: [0.9, 2], colors: ['#c9cc6a', '#a6b85a'], patch: 0 }, { kind: 'rock', n: 4, size: [0.8, 2.4], colors: ['#d9c8ab', '#c5b59c'], solid: 0.7 }],
  Cave: [{ kind: 'spike', n: 7, size: [4, 15], colors: ['#7f74b0', '#6e63a0', '#9186c0'], solid: 0.17 }, { kind: 'crystal', n: 11, size: [1.4, 5], colors: ['#7fe8ff', '#c09aff', '#ff9fdd'], patch: -0.1, solid: 0.2 }, { kind: 'mushroom', n: 9, size: [1, 3.4], colors: ['#7fe9d6', '#c39bff', '#ffa5d6'], patch: 0 }, { kind: 'rock', n: 5, size: [0.8, 3], colors: ['#9288b8', '#7d73a4'], solid: 0.7 }],
  Ice: [{ kind: 'fin', n: 7, size: [12, 32], colors: ['#ffffff'], solid: 0.2 }, { kind: 'mound', n: 4, size: [4, 11], colors: ['#ffffff', '#f1f8ff', '#e4effa'], solid: 0.8 }, { kind: 'pine', n: 6, size: [7, 14], colors: ['#e2f1fa', '#c4e0f0', '#f3fafd'], solid: 0.06, patch: -0.15 }, { kind: 'crystal', n: 4, size: [1.4, 5], colors: ['#c4edff', '#a0daff'], solid: 0.2 }, { kind: 'rock', n: 3, size: [0.9, 3.2], colors: ['#e6eff6', '#c4d7e6'], solid: 0.7 }],
  Sand: [{ kind: 'mesa', n: 2.2, size: [9, 24], colors: ['#ffffff'], solid: 0.62 }, { kind: 'cactus', n: 5, size: [3, 7], colors: ['#72b85c', '#62a850'], solid: 0.14 }, { kind: 'rock', n: 5, size: [0.9, 3.6], colors: ['#dc9f68', '#c98a56'], solid: 0.7 }, { kind: 'reed', n: 20, size: [0.8, 1.7], colors: ['#c9ad5c', '#dcc078'], patch: 0 }],
  DarkForest: [{ kind: 'bare', n: 11, size: [9, 18], colors: ['#7b6578', '#6a5669', '#86707f'], solid: 0.05 }, { kind: 'bush', n: 6, size: [1.6, 3.6], colors: ['#6b6a94', '#5e7a5c', '#777aa3'], solid: 0.42 }, { kind: 'pine', n: 3, size: [9, 15], colors: ['#5b8262', '#4d7457'], solid: 0.06, patch: 0 }, { kind: 'mushroom', n: 14, size: [0.8, 3], colors: ['#8ef0dd', '#c39bff', '#ffa5d6'], patch: 0 }, { kind: 'reed', n: 40, size: [1, 2.4], colors: ['#7f9a5c', '#6c8a58'], patch: 0.05 }],
};
/** What grows in the blue meadow beside the stream, whichever region it lies in. */
const BLUE: Crop[] = [{ kind: 'oak', n: 5, size: [8, 12], colors: ['#3fa3b8', '#4fb6c4', '#5a86d0'], solid: 0.07 }, { kind: 'cypress', n: 5, size: [7, 13], colors: ['#3c8fb0', '#4aa6bd'], solid: 0.1 }, { kind: 'bush', n: 7, size: [1.6, 3.4], colors: ['#4f9fc8', '#5f8fd6'], solid: 0.42 }, { kind: 'tuft', n: 90, size: [0.6, 1.4], colors: ['#4fb4cc', '#3f9fc0'] }, { kind: 'flower', n: 26, size: [0.9, 1.5], colors: ['#ffffff', '#c6b0ff'], patch: 0.05 }];
/** How far away each kind is still drawn. Small things fade into the ground colour long before that. */
const FAR: Record<Kind, number> = { tuft: 78, flower: 96, reed: 110, corn: 150, mushroom: 150, cotton: 170, rock: 230, crystal: 260, drop: 260, bale: 260, cactus: 300, lolly: 340, palm: 340, oak: 340, pine: 340, bare: 340, spike: 340, bush: 200, cypress: 340, mesa: 620, scarecrow: 260, fin: 620, mound: 340, slab: 110 };
const NEAR = 84;
const GLOW: Partial<Record<Kind, number>> = { crystal: 0.4, mushroom: 0.45 };
const SOFT = new Set<Kind>(['tuft', 'flower', 'reed', 'corn']);
const SWAY: Partial<Record<Kind, number>> = { tuft: 0.2, flower: 0.16, reed: 0.18, corn: 0.1, oak: 0.012, pine: 0.01, palm: 0.03, lolly: 0.008, bare: 0.008 };

const V = (x = 0, y = 0, z = 0): Vector3 => new Vector3(x, y, z), I = new Matrix4(), UP = V(0, 1, 0);
const put = (x: number, y: number, z: number, sx = 1, sy = sx, sz = sx): Matrix4 => new Matrix4().compose(V(x, y, z), new Quaternion(), V(sx, sy, sz));
const aim = (from: Vector3, to: Vector3): Matrix4 => new Matrix4().compose(from.clone().lerp(to, 0.5), new Quaternion().setFromUnitVectors(UP, to.clone().sub(from).normalize()), V(1, 1, 1));
const round = () => new SphereGeometry(1, 10, 7);
const flat = (c: string) => { const k = new Color(c); return () => k; };
/** Painted parts keep their own colour; grey parts take the colour of each plant. */
function grow(kind: Kind): BufferGeometry {
  if (kind === 'bare') return shape('tree');
  const m = new Mould(), leaf = (y: number) => grey(0.8 + y * 0.24);
  if (kind === 'oak') {
    m.add(new CylinderGeometry(0.03, 0.062, 0.5, 7).translate(0, 0.25, 0), I, (y) => new Color('#8a5f42').multiplyScalar(0.75 + y * 0.5));
    for (const [a, h] of [[0.5, 0.42], [2.7, 0.38], [4.6, 0.45]]) m.add(new CylinderGeometry(0.012, 0.022, 0.24, 5), aim(V(0, 0.32, 0), V(Math.cos(a) * 0.17, h + 0.08, Math.sin(a) * 0.17)), flat('#7d553b'));
    for (const [x, y, z, s] of [[0, 0.76, 0, 0.24], [0.19, 0.6, 0.08, 0.18], [-0.17, 0.58, 0.12, 0.19], [-0.05, 0.57, -0.2, 0.18], [0.12, 0.66, -0.13, 0.17]]) m.add(round(), put(x, y, z, s, s * 0.86, s), leaf);
  } else if (kind === 'bush') {
    for (const [x, y, z, r] of [[0, 0.36, 0, 0.5], [0.42, 0.22, 0.1, 0.34], [-0.4, 0.24, 0.14, 0.36], [0.06, 0.2, -0.36, 0.34]]) m.add(round(), put(x, y, z, r, r * 0.92, r), leaf);
  } else if (kind === 'cypress') {
    m.add(new CylinderGeometry(0.03, 0.045, 0.2, 7).translate(0, 0.1, 0), I, flat('#7d5a48')); m.add(round(), put(0, 0.56, 0, 0.17, 0.44, 0.17), leaf);
  } else if (kind === 'fin') {
    // Leaning plates of old ice, teal on one side and lilac on the other, with a rind of snow.
    for (const [x, z, h, w, lean, turn, c] of [[0, 0, 0.94, 0.3, 0.16, 0.3, '#8fdcdf'], [0.17, 0.1, 0.64, 0.24, 0.3, 0.75, '#b7b0ee'], [-0.18, 0.06, 0.5, 0.22, -0.2, -0.2, '#a6c8f2']] as const) {
      const plate = (y0: number, y1: number, color: string): void => { const g = new BoxGeometry(1, 1, 1), p = g.attributes.position; for (let i = 0; i < p.count; i++) { const y = p.getY(i) > 0 ? y1 : y0, k = 1 - (y / h) * 0.72; p.setXYZ(i, p.getX(i) * w * k + y * lean + (p.getX(i) > 0 ? 0 : (y / h) * 0.05), y, p.getZ(i) * w * 0.42 * k); } g.rotateY(turn).translate(x, -0.03, z); const f = g.toNonIndexed(); f.computeVertexNormals(); m.add(f, I, flat(color)); };
      plate(0, h * 0.84, c); plate(h * 0.84, h, '#fbfeff');
    }
  } else if (kind === 'mound') {
    m.add(new SphereGeometry(1, 18, 8, 0, Math.PI * 2, 0, Math.PI / 2), put(0, -0.06, 0, 0.9, 0.56, 0.82), leaf);
  } else if (kind === 'slab') {
    m.add(new CylinderGeometry(0.46, 0.52, 0.12, 11), put(0, 0.05, 0, 1, 1, 0.8), leaf);
  } else if (kind === 'mesa') {
    // Bands of sandstone, each a little narrower, with an uneven rim.
    const bands: [number, number, number, string][] = [[0.66, 0.56, 0.2, '#dd9550'], [0.54, 0.5, 0.17, '#f0b269'], [0.48, 0.45, 0.2, '#d98b48'], [0.43, 0.42, 0.13, '#efae64'], [0.45, 0.44, 0.09, '#f7c988']];
    bands.reduce((y, [r0, r1, h, c]) => { const g = new CylinderGeometry(r1, r0, h, 11), p = g.attributes.position; for (let i = 0; i < p.count; i++) { const a = Math.atan2(p.getZ(i), p.getX(i)), k = 1 + 0.09 * Math.sin(a * 3 + 1) + 0.06 * Math.sin(a * 5 + 2.4); p.setXYZ(i, p.getX(i) * k, p.getY(i), p.getZ(i) * k); } const e = g.toNonIndexed(); e.computeVertexNormals(); m.add(e, put(0, y + h / 2, 0), flat(c)); return y + h; }, -0.04);
  } else if (kind === 'scarecrow') {
    m.add(new CylinderGeometry(0.02, 0.025, 0.8, 6).translate(0, 0.4, 0), I, flat('#8a6347')); m.add(new CylinderGeometry(0.018, 0.018, 0.62, 6).rotateZ(Math.PI / 2), put(0, 0.62, 0), flat('#8a6347'));
    m.add(new CylinderGeometry(0.085, 0.13, 0.3, 8), put(0, 0.54, 0), flat('#4f86b5')); for (const x of [-0.19, 0.19]) m.add(new CylinderGeometry(0.05, 0.065, 0.2, 7).rotateZ(Math.PI / 2), put(x, 0.62, 0), flat('#4f86b5'));
    m.add(round(), put(0, 0.78, 0, 0.085), flat('#e9cf97')); m.add(new CylinderGeometry(0.16, 0.16, 0.02, 14), put(0, 0.85, 0), flat('#c0673f')); m.add(new CylinderGeometry(0.06, 0.09, 0.12, 10), put(0, 0.91, 0), flat('#c0673f'));
  } else if (kind === 'pine') {
    m.add(new CylinderGeometry(0.022, 0.04, 0.24, 6).translate(0, 0.12, 0), I, flat('#6b4a3a'));
    [[0.2, 0.23, 0.38], [0.42, 0.18, 0.34], [0.64, 0.125, 0.36]].forEach(([y, r, h]) => m.add(new ConeGeometry(r, h, 14, 1).translate(0, y + h / 2, 0), I, leaf));
  } else if (kind === 'palm') {
    const spine = Array.from({ length: 6 }, (_, i) => V(0.13 * (i / 5) ** 2, (i / 5) * 0.84, 0));
    for (let i = 1; i < 6; i++) m.add(new CylinderGeometry(0.02, 0.026, spine[i].distanceTo(spine[i - 1]) * 1.04, 6), aim(spine[i - 1], spine[i]), flat(i % 2 ? '#a5794e' : '#94693f'));
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * 6.283, out = V(Math.cos(a), 0, Math.sin(a)), side = V(-out.z, 0, out.x), at = (t: number, s: number) => V(0.13, 0.84, 0).addScaledVector(out, t * 0.36).addScaledVector(side, s * 0.055 * Math.sin(Math.PI * (0.12 + t * 0.86))).add(V(0, 0.1 * Math.sin(t * 2.4) - 0.17 * t * t + (s ? -0.018 : 0.012), 0));
      for (let k = 0; k < 4; k++) for (const s of [-1, 1]) { const [p, q, r, u] = [at(k / 4, 0), at((k + 1) / 4, 0), at(k / 4, s), at((k + 1) / 4, s)], g = grey(0.8 + k * 0.08); for (const c of [p, r, q, q, r, u]) m.corner(c.x, c.y, c.z, UP, g); }
    }
    for (const a of [0.4, 2.5, 4.4]) m.add(new IcosahedronGeometry(0.026, 1), put(0.13 + Math.cos(a) * 0.035, 0.81, Math.sin(a) * 0.035), flat('#7a4c30'));
  } else if (kind === 'cactus') {
    const limb = (r: number, h: number) => { const g = new CylinderGeometry(r, r, h, 9).translate(0, h / 2, 0); return g; };
    m.add(limb(0.12, 0.88), I, leaf); m.add(new SphereGeometry(0.12, 9, 5), put(0, 0.88, 0), leaf);
    for (const [s, y, h] of [[1, 0.34, 0.32], [-1, 0.46, 0.26]]) { m.add(new CylinderGeometry(0.065, 0.065, 0.2, 7), aim(V(s * 0.08, y, 0), V(s * 0.27, y + 0.02, 0)), leaf); m.add(limb(0.07, h), put(s * 0.27, y, 0), leaf); m.add(new SphereGeometry(0.07, 7, 5), put(s * 0.27, y + h, 0), leaf); }
    m.add(new IcosahedronGeometry(0.05, 1), put(0, 1, 0), flat('#ff7ab0'));
  } else if (kind === 'lolly') {
    m.add(new CylinderGeometry(0.018, 0.022, 0.72, 6).translate(0, 0.36, 0), I, flat('#fff4e6'));
    for (let ring = 0; ring < 4; ring++) for (let k = 0; k < 20; k++) {
      // A disc of sweet with its two colours wound into a spiral.
      const a = (k / 20) * 6.283, b = ((k + 1) / 20) * 6.283, r0 = (ring / 4) * 0.2, r1 = ((ring + 1) / 4) * 0.2, white = (k + ring * 3) % 10 < 5, c = white ? new Color('#fffaf4') : grey(1);
      for (const s of [1, -1]) { const bulge = (r: number) => s * 0.045 * Math.sqrt(1 - (r / 0.2) ** 2 * 0.75), p = (r: number, t: number) => V(Math.cos(t) * r, 0.78 + Math.sin(t) * r, bulge(r)), q = [p(r0, a), p(r1, a), p(r1, b), p(r0, a), p(r1, b), p(r0, b)]; for (const x of s > 0 ? q : q.reverse()) m.corner(x.x, x.y, x.z, V(0, 0.35, s * 0.94), c); }
    }
    m.add(new TorusGeometry(0.2, 0.024, 5, 20), put(0, 0.78, 0), () => grey(0.92));
  } else if (kind === 'spike') {
    for (const [x, z, h, r, t] of [[0, 0, 1, 0.15, 0.05], [0.16, 0.07, 0.6, 0.11, -0.12], [-0.13, 0.1, 0.46, 0.1, 0.16]]) { const g = new ConeGeometry(r, h, 7, 3).translate(0, h / 2, 0), p = g.attributes.position; for (let i = 0; i < p.count; i++) { const y = p.getY(i), k = 1 + 0.16 * Math.sin(y * 13 + p.getX(i) * 30); p.setXYZ(i, p.getX(i) * k + x + y * t, y, p.getZ(i) * k + z); } g.computeVertexNormals(); const f = g.toNonIndexed(); f.computeVertexNormals(); m.add(f, I, leaf); }
  } else if (kind === 'bale') {
    m.add(new CylinderGeometry(0.5, 0.5, 0.8, 16).rotateZ(Math.PI / 2).translate(0, 0.48, 0), I, (y) => grey(0.8 + y * 0.25));
    for (const x of [-0.2, 0.2]) m.add(new TorusGeometry(0.505, 0.012, 4, 20).rotateY(Math.PI / 2), put(x, 0.48, 0), flat('#a77b32'));
  } else return shape(kind);
  return m.build();
}
/** Material for shapes with painted and grey parts. */
function plant(kind: Kind): MeshToonMaterial {
  const m = new MeshToonMaterial({ gradientMap: ramp, vertexColors: true, side: SOFT.has(kind) || kind === 'palm' ? DoubleSide : 0 }), bend = SWAY[kind], glow = GLOW[kind];
  if (bend) sway(m, bend, 'y');
  const before = m.onBeforeCompile;
  m.onBeforeCompile = (p, r) => {
    if (bend) before.call(m, p, r);
    p.vertexShader = p.vertexShader.replace('#include <color_vertex>', '#include <color_vertex>\n#ifdef USE_INSTANCING_COLOR\nif (abs(color.r - color.b) > .004) vColor.rgb = color.rgb;\n#endif');
    if (glow) p.fragmentShader = p.fragmentShader.replace('#include <emissivemap_fragment>', `totalEmissiveRadiance += diffuseColor.rgb * ${glow.toFixed(2)};`);
  };
  m.customProgramCacheKey = () => `plant${bend}${glow}`;
  return m;
}

export interface Solid { x: number; z: number; r: number }
interface Bed { m: Float32Array; c: Float32Array; n: number }
interface Cell { beds: Map<Kind, Bed>; solids: Solid[] }
/** Plants the island square by square around the walker. Each kind takes at most two draw calls: near ones with shadows, far ones without. */
export class Garden {
  private cells = new Map<number, Cell>(); private meshes = new Map<Kind, [near: InstancedMesh, far: InstancedMesh | null]>(); private here = -1;
  constructor(private scene: Object3D, private land: Island, public dense = 1) {}
  private cell(i: number, j: number): Cell {
    const key = j * ROWS + i, old = this.cells.get(key);
    if (old) return old;
    const { land } = this, roll = dice(key * 7919 + 13), made = new Map<Kind, { m: number[]; c: number[] }>(), solids: Solid[] = [], m = new Matrix4(), q = new Quaternion(), color = new Color(), x0 = i * CELL - HALF, z0 = j * CELL - HALF;
    const keep = land.spots.filter((s) => s.x > x0 - 30 && s.x < x0 + CELL + 30 && s.z > z0 - 30 && s.z < z0 + CELL + 30);
    const beds: [number, Crop[]][] = [...land.regions.map((region, id): [number, Crop[]] => [id, CROPS[region.place]]), [-1, BLUE]];
    beds.forEach(([id, crops]) => {
      for (const crop of crops) {
        const low = SOFT.has(crop.kind), some = crop.n * (low ? this.dense : 1), n = Math.floor(some) + (roll() < some % 1 ? 1 : 0);
        for (let k = 0; k < n; k++) {
          const x = x0 + roll() * CELL, z = z0 + roll() * CELL, size = crop.size[0] + roll() ** 1.4 * (crop.size[1] - crop.size[0]), turn = roll() * 6.283, tone = roll(), wide = 0.86 + roll() * 0.3;
          if ((id < 0 ? meadow(x, z) < 0.6 : land.at(x, z) !== id || meadow(x, z) > 0.4) || (!low && stream(x, z) < 14) || (crop.patch !== undefined && noise(x * 0.035 + id * 9, z * 0.035 + crop.size[0]) < crop.patch)) continue;
          const y = land.ground(x, z);
          if (y < (crop.kind === 'palm' ? 0.7 : 1) || land.paved(x, z) > (low ? 0.25 : 0.01) || land.slope(x, z) > (low ? 0.9 : 0.62)) continue;
          const room = low ? 0 : 3 + size * (crop.kind === 'mesa' || crop.kind === 'mound' ? 0.75 : 0.22);
          if (/mesa|mound|fin/.test(crop.kind) && [0, 1, 2, 3, 4, 5, 6, 7].some((a) => land.paved(x + Math.cos(a * 0.785) * size * 0.8, z + Math.sin(a * 0.785) * size * 0.8) > 0.01)) continue;
          if (keep.some((s) => Math.hypot(s.x - x, s.z - z) < (s.kind === 'landmark' ? 14 : s.kind === 'chest' ? (low ? 1.2 : 4) : s.kind === 'wild' ? (low ? 0 : 5) : low ? (s.kind === 'stone' ? 9 : 6.5) : 10) + room)) continue;
          const bed = made.get(crop.kind) ?? made.set(crop.kind, { m: [], c: [] }).get(crop.kind)!;
          m.compose(V(x, y - size * (crop.solid ? 0.03 : 0.02), z), q.setFromAxisAngle(UP, turn), V(size * wide, size, size * wide)).toArray(bed.m, bed.m.length);
          color.set(crop.colors[Math.floor(tone * crop.colors.length)]).multiplyScalar(0.92 + ((tone * 37) % 1) * 0.18).toArray(bed.c, bed.c.length);
          if (crop.solid && size * crop.solid > 0.25) solids.push({ x, z, r: size * crop.solid * wide });
        }
      }
    });
    // Flat stones round every clearing.
    for (const s of keep) {
      const ringed = { stone: 10.4, duel: 7.3, shop: 7.3, forge: 7.3 }[s.kind as string]; if (!ringed) continue;
      const own = dice(Math.round(s.x * 13 + s.z * 7)), n = Math.round(ringed * 1.7);
      for (let k = 0; k < n; k++) {
        const a = (k / n) * 6.283 + own() * 0.2, d = ringed + own() * 1.1, x = s.x + Math.cos(a) * d, z = s.z + Math.sin(a) * d, size = 0.9 + own() * 0.9, tone = own();
        if (x < x0 || z < z0 || x >= x0 + CELL || z >= z0 + CELL || land.paved(x, z) > 0.4) continue;
        const bed = made.get('slab') ?? made.set('slab', { m: [], c: [] }).get('slab')!;
        m.compose(V(x, land.ground(x, z), z), q.setFromAxisAngle(UP, tone * 6.283), V(size, size, size)).toArray(bed.m, bed.m.length); color.set(tone < 0.5 ? '#d8c8a8' : '#c4b8ae').toArray(bed.c, bed.c.length);
      }
    }
    const cell: Cell = { solids, beds: new Map([...made].map(([kind, b]) => [kind, { m: new Float32Array(b.m), c: new Float32Array(b.c), n: b.m.length / 16 }])) };
    this.cells.set(key, cell);
    return cell;
  }
  /** Things that block the way near a point. */
  solids(x: number, z: number): Solid[] {
    const out: Solid[] = [], u = (x + HALF) / CELL, v = (z + HALF) / CELL;
    for (const j of new Set([Math.floor(v - 0.08), Math.floor(v + 0.08)])) for (const i of new Set([Math.floor(u - 0.08), Math.floor(u + 0.08)])) if (i >= 0 && j >= 0 && i < ROWS && j < ROWS) out.push(...this.cell(i, j).solids);
    return out;
  }
  /** Call when the walker moved; replants only after some distance. */
  tend(x: number, z: number): void {
    const step = 16, key = Math.round(x / step) * 1000 + Math.round(z / step);
    if (key === this.here) return;
    this.here = key;
    const reach = Math.max(...Object.values(FAR)), beds = new Map<Kind, { near: Bed[]; far: Bed[] }>();
    for (let j = 0; j < ROWS; j++) for (let i = 0; i < ROWS; i++) {
      const cx = Math.max(i * CELL - HALF, Math.min(x, (i + 1) * CELL - HALF)), cz = Math.max(j * CELL - HALF, Math.min(z, (j + 1) * CELL - HALF)), d = Math.hypot(cx - x, cz - z);
      if (d > reach) continue;
      for (const [kind, bed] of this.cell(i, j).beds) { if (d > FAR[kind]) continue; const b = beds.get(kind) ?? beds.set(kind, { near: [], far: [] }).get(kind)!; (d < NEAR ? b.near : b.far).push(bed); }
    }
    for (const kind of new Set([...this.meshes.keys(), ...beds.keys()])) {
      const b = beds.get(kind) ?? { near: [], far: [] }, now = this.meshes.get(kind), low = SOFT.has(kind);
      const [near, far] = now ?? [null, null], first = near ?? far, geometry = first?.geometry ?? grow(kind), material = first?.material ?? plant(kind);
      this.meshes.set(kind, [this.fill(near, b.near, geometry, material as MeshToonMaterial, !low)!, this.fill(far, b.far, geometry, material as MeshToonMaterial, false)]);
    }
  }
  private fill(mesh: InstancedMesh | null, beds: Bed[], geometry: BufferGeometry, material: MeshToonMaterial, shadow: boolean): InstancedMesh | null {
    const total = beds.reduce((n, b) => n + b.n, 0);
    if (!mesh || mesh.instanceMatrix.count < total) {
      mesh?.removeFromParent(); mesh?.dispose();
      mesh = new InstancedMesh(geometry, material, Math.ceil(total * 1.4) + 8);
      mesh.setColorAt(0, new Color()); mesh.castShadow = shadow; mesh.receiveShadow = true; mesh.frustumCulled = false; this.scene.add(mesh);
    }
    let at = 0;
    for (const b of beds) { (mesh.instanceMatrix.array as Float32Array).set(b.m, at * 16); (mesh.instanceColor!.array as Float32Array).set(b.c, at * 3); at += b.n; }
    mesh.count = total; mesh.visible = total > 0; mesh.instanceMatrix.needsUpdate = mesh.instanceColor!.needsUpdate = true;
    return mesh;
  }
}

// ---- buildings ----
/** Collects painted parts into one mesh. */
class Works {
  private m = new Mould();
  add(g: BufferGeometry, color: string, at: Matrix4 = I, fade = 0): this { const c = new Color(color); this.m.add(g, at, (y) => (fade ? c.clone().multiplyScalar(1 - fade + y * fade * 0.05) : c)); return this; }
  pole(from: Vector3, to: Vector3, r0: number, r1: number, color: string, sides = 7): this { return this.add(new CylinderGeometry(r1, r0, from.distanceTo(to), sides), color, aim(from, to)); }
  box(w: number, h: number, d: number, x: number, y: number, z: number, color: string, turn = 0): this { return this.add(new BoxGeometry(w, h, d).rotateY(turn), color, put(x, y, z)); }
  mesh(glow = 0): Mesh { const m = new Mesh(this.m.build(), new MeshToonMaterial({ gradientMap: ramp, vertexColors: true, side: DoubleSide, emissive: glow ? '#ffffff' : '#000000', emissiveIntensity: glow })); if (glow) { m.material.onBeforeCompile = (p) => { p.fragmentShader = p.fragmentShader.replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance *= diffuseColor.rgb;'); }; m.material.customProgramCacheKey = () => 'glow'; } m.castShadow = m.receiveShadow = true; return m; }
}
export interface Built { group: Group; /** Parts that shine more at night. */ lamps: Mesh[]; solids: Solid[]; spin?: Object3D }
const built = (parts: Mesh[], lamps: Mesh[], solids: Solid[], spin?: Object3D): Built => { const group = new Group(); group.add(...parts, ...lamps); for (const l of lamps) l.castShadow = false; if (spin) group.add(spin); return { group, lamps, solids, spin }; };

/** One tall sight per region that can be seen from its neighbours. */
export function landmark(place: string): Built {
  const w = new Works(), g = new Works(), r = dice(place.length * 91 + place.charCodeAt(0));
  if (place === 'TreeFort') {
    // A stone lookout with a spiral stair, a glass top and kites on long strings.
    w.add(new CylinderGeometry(3.1, 4.4, 17, 16), '#ece4d2', put(0, 8, 0)).add(new CylinderGeometry(4.9, 5.4, 1.6, 16), '#b9b2a4', put(0, 0.3, 0)).add(new CylinderGeometry(4.7, 3.3, 1.5, 16), '#c9bda6', put(0, 17, 0)).add(new CylinderGeometry(4.9, 4.9, 0.5, 16), '#a9724a', put(0, 18, 0));
    for (let k = 0; k < 26; k++) { const a = k * 0.42 + 1.2, y = 1.2 + k * 0.62, d = 4.9 - y * 0.075; w.box(1.9, 0.3, 0.95, Math.cos(a) * d, y, Math.sin(a) * d, k % 2 ? '#c98f5a' : '#b57d4b', -a); }
    for (let k = 0; k < 8; k++) { const a = (k / 8) * 6.283; w.pole(V(Math.cos(a) * 3.4, 18, Math.sin(a) * 3.4), V(Math.cos(a) * 3.4, 22, Math.sin(a) * 3.4), 0.16, 0.16, '#7d5236').pole(V(Math.cos(a) * 4.7, 18, Math.sin(a) * 4.7), V(Math.cos(a) * 4.7, 19.4, Math.sin(a) * 4.7), 0.1, 0.1, '#7d5236'); }
    w.add(new TorusGeometry(4.7, 0.12, 6, 30).rotateX(Math.PI / 2), '#7d5236', put(0, 19.4, 0)).add(new ConeGeometry(5, 3.6, 16), '#2f8fa3', put(0, 23.8, 0)).add(new SphereGeometry(0.5, 10, 8), '#ffd23f', put(0, 25.9, 0)).box(2, 3.2, 0.6, 0, 2, 4.35, '#7a5136');
    g.add(new CylinderGeometry(2.2, 2.2, 3.4, 12), '#ffe9a8', put(0, 20, 0)).box(1, 1.5, 0.4, 0, 9, 3.75, '#ffe9a8').box(1, 1.5, 0.4, 0, 13.4, 3.45, '#ffe9a8');
    const kites = new Works(); [[11, 33, 5, '#ff7a59'], [-9, 36, 8, '#ffd23f'], [3, 40, -11, '#7a6be0']].forEach(([x, y, z, c]) => { const at = V(x as number, y as number, z as number); kites.pole(V(0, 25.5, 0), at, 0.04, 0.04, '#5a4a52', 4).add(new CylinderGeometry(1.9, 1.9, 0.14, 4).scale(0.8, 1, 1.25).rotateX(1.1), c as string, put(at.x, at.y, at.z)); for (let q = 1; q < 5; q++) kites.add(new SphereGeometry(0.22, 7, 5), q % 2 ? '#fffaf0' : (c as string), put(at.x - q * 0.35, at.y - 1.6 - q * 0.8, at.z)); });
    const flying = kites.mesh(); flying.castShadow = false;
    return built([w.mesh(), flying], [g.mesh(0.5)], [{ x: 0, z: 0, r: 6 }]);
  }
  if (place === 'Picnic') {
    w.add(new CylinderGeometry(3, 4.6, 14, 8), '#fff3dc', put(0, 7, 0)).add(new ConeGeometry(3.9, 4, 8), '#c9543f', put(0, 16, 0)).add(new CylinderGeometry(4.75, 5, 1.6, 8), '#a58f7a', put(0, 0.4, 0)).box(2, 3.2, 0.6, 0, 1.8, 4.3, '#7a5136').pole(V(0, 14.4, 2), V(0, 14.4, 5), 0.4, 0.4, '#6b4a36');
    g.box(1.2, 1.4, 0.5, 0, 9.6, 3.7, '#ffd98a');
    const s = new Works(); for (let k = 0; k < 4; k++) { const a = (k / 4) * 6.283 + 0.3, d = V(Math.cos(a), Math.sin(a), 0), n = V(-d.y, d.x, 0); s.pole(V(), d.clone().multiplyScalar(9.6), 0.2, 0.14, '#6b4a36'); for (let q = 2; q < 9; q += 1) s.pole(d.clone().multiplyScalar(q), d.clone().multiplyScalar(q).addScaledVector(n, 2), 0.07, 0.07, '#8a6347'); s.add(new BoxGeometry(6.8, 1.8, 0.07).rotateZ(a), '#fff6e2', put(d.x * 5.6 + n.x, d.y * 5.6 + n.y, 0.05)); }
    s.add(new SphereGeometry(0.7, 10, 8), '#c9543f');
    const spin = new Group(); spin.add(s.mesh()); spin.position.set(0, 14.4, 5.2);
    return built([w.mesh()], [g.mesh(0.5)], [{ x: 0, z: 0, r: 5.2 }], spin);
  }
  if (place === 'Candy') {
    // Layers of cake with candles that never go out.
    [[8, 4.4, '#fff0f6', '#ff8fbd'], [5.8, 4.2, '#ffd3e4', '#fffaf4'], [3.8, 4, '#fff0f6', '#c79bff'], [2, 3.4, '#ffd3e4', '#ff8fbd']].reduce((y, [rad, h, c, ice], n) => {
      const R = rad as number, H = h as number; w.add(new CylinderGeometry(R, R * 1.03, H, 28), c as string, put(0, y + H / 2, 0)).add(new TorusGeometry(R, 0.42, 7, 30).rotateX(Math.PI / 2), ice as string, put(0, y + H, 0));
      for (let k = 0; k < 14 - n * 2; k++) { const a = (k / (14 - n * 2)) * 6.283; w.add(new SphereGeometry(0.42, 8, 6), ['#ff5f8f', '#ffd84d', '#7fcfff', '#8fe388'][k % 4], put(Math.cos(a) * R, y + H * 0.4, Math.sin(a) * R)); }
      return y + H;
    }, -0.6);
    for (let k = 0; k < 5; k++) { const a = (k / 5) * 6.283, x = Math.cos(a) * 1.3, z = Math.sin(a) * 1.3; w.pole(V(x, 15.3, z), V(x, 18, z), 0.2, 0.2, k % 2 ? '#7fcfff' : '#fffaf4'); g.add(new SphereGeometry(0.34, 7, 6), '#ffd36a', put(x, 18.5, z, 1, 1.7, 1)); }
    w.box(2.4, 3, 0.6, 0, 1, 8, '#a8557c'); g.box(1, 1.2, 0.4, -3.4, 2, 7.4, '#ffe9a8', -0.42).box(1, 1.2, 0.4, 3.4, 2, 7.4, '#ffe9a8', 0.42);
    return built([w.mesh()], [g.mesh(0.6)], [{ x: 0, z: 0, r: 8.6 }]);
  }
  if (place === 'BeachParty') {
    for (let k = 0; k < 6; k++) w.add(new CylinderGeometry(3.2 - (k + 1) * 0.24, 3.2 - k * 0.24, 3.4, 16), k % 2 ? '#fffaf0' : '#e0523f', put(0, 1.2 + k * 3.4, 0));
    w.add(new CylinderGeometry(2.9, 2.6, 0.6, 16), '#3f4a5a', put(0, 20.2, 0)).add(new ConeGeometry(2.3, 2.2, 16), '#e0523f', put(0, 24.6, 0)).add(new CylinderGeometry(5.4, 6.4, 1.8, 12), '#b9a78c', put(0, 0, 0)).box(1.8, 3, 0.6, 0, 2.2, 3.1, '#6b4a36');
    for (let k = 0; k < 8; k++) { const a = (k / 8) * 6.283; w.pole(V(Math.cos(a) * 2.6, 20.4, Math.sin(a) * 2.6), V(Math.cos(a) * 2.6, 21.6, Math.sin(a) * 2.6), 0.07, 0.07, '#3f4a5a'); }
    g.add(new CylinderGeometry(1.5, 1.5, 3, 12), '#fff0b0', put(0, 22, 0));
    return built([w.mesh()], [g.mesh(0.9)], [{ x: 0, z: 0, r: 6.2 }]);
  }
  if (place === 'Cave') {
    for (let k = 0; k < 9; k++) { const a = r() * 6.283, d = k ? 2 + r() * 5 : 0, h = k ? 6 + r() * 11 : 27, t = k ? 0.12 + r() * 0.3 : 0.03, x = Math.cos(a) * d, z = Math.sin(a) * d, s = k ? 1 + r() * 0.8 : 2.6, c = new CylinderGeometry(s, s * 0.72, h * 0.78, 6).translate(0, h * 0.39, 0), top = new ConeGeometry(s, h * 0.22, 6).translate(0, h * 0.89, 0), at = new Matrix4().compose(V(x, -1, z), new Quaternion().setFromAxisAngle(V(Math.sin(a), 0, -Math.cos(a)), -t), V(1, 1, 1)), color = ['#7fe0ff', '#b48cff', '#ff9ede'][k % 3]; for (const q of [c, top]) { const f = q.toNonIndexed(); f.computeVertexNormals(); g.add(f, color, at); } }
    for (let k = 0; k < 11; k++) { const a = (k / 11) * 6.283, s = 1.4 + r() * 1.4; w.add(new IcosahedronGeometry(1, 1), '#5b5287', put(Math.cos(a) * 7.4, 0, Math.sin(a) * 7.4, s, s * 0.8, s)); }
    return built([w.mesh()], [g.mesh(0.35)], [{ x: 0, z: 0, r: 8.4 }]);
  }
  if (place === 'Ice') {
    for (let k = 0; k < 7; k++) { const a = (k / 6) * 6.283, d = k === 6 ? 0 : 5.4, h = k === 6 ? 25 : 10 + (k % 3) * 3.4, s = k === 6 ? 3.6 : 2; w.add(new CylinderGeometry(s * 0.72, s, h, 8), k % 2 ? '#cfe8f7' : '#e8f5fc', put(Math.cos(a) * d, h / 2 - 1, Math.sin(a) * d)).add(new ConeGeometry(s, s * 2.4, 8), '#8fcbea', put(Math.cos(a) * d, h - 1 + s * 1.2, Math.sin(a) * d)); if (k < 6) g.box(0.8, 1.2, 0.3, Math.cos(a) * (d + 1.72), h * 0.6, Math.sin(a) * (d + 1.72), '#9ff0ff', Math.PI / 2 - a); }
    for (const [y, z] of [[17, 2.9], [11, 3.2]]) g.box(1, 1.6, 0.4, 0, y, z, '#9ff0ff');
    return built([w.mesh()], [g.mesh(0.7)], [{ x: 0, z: 0, r: 8 }]);
  }
  if (place === 'Sand') {
    for (let k = 0; k < 7; k++) w.box(17 - k * 2.3, 2.1, 17 - k * 2.3, 0, 0.4 + k * 2.1, 0, k % 2 ? '#e2b877' : '#d3a462', Math.PI / 4);
    w.add(new ConeGeometry(1.7, 2.6, 4), '#f0c94e', put(0, 16.2, 0)).box(3.4, 4.2, 1.4, 5.6, 2, 5.6, '#a87a45', Math.PI / 4);
    for (const s of [-1, 1]) { const x = 7.6 + s * 2.6, z = 7.6 - s * 2.6; w.pole(V(x, -1, z), V(x, 7, z), 0.8, 0.6, '#d9ac6a', 8).box(1.9, 0.6, 1.9, x, 7.2, z, '#c2914f', Math.PI / 4); g.add(new SphereGeometry(0.5, 8, 6), '#ffb84d', put(x, 8.1, z, 1, 1.4, 1)); }
    g.box(1.8, 3, 1.5, 5.75, 1.8, 5.75, '#ffcf78', Math.PI / 4);
    return built([w.mesh()], [g.mesh(0.45)], [{ x: 0, z: 0, r: 9.4 }, { x: 10.2, z: 5, r: 0.9 }, { x: 5, z: 10.2, r: 0.9 }]);
  }
  // A crooked old tree hung with lanterns.
  const branch = (from: Vector3, dir: Vector3, long: number, thick: number, depth: number): void => {
    const to = from.clone().addScaledVector(dir, long); w.pole(from, to, thick, thick * 0.62, depth % 2 ? '#51485a' : '#5b5165', 7);
    if (!depth) { if (r() < 0.6) { w.pole(to, to.clone().add(V(0, -2, 0)), 0.05, 0.05, '#2f2a36', 4); g.add(new SphereGeometry(0.62, 9, 7), r() < 0.5 ? '#ffb347' : '#9dffb0', put(to.x, to.y - 2.5, to.z)); } return; }
    for (let k = 0; k < 3; k++) { const a = r() * 6.283 + k * 2.1; branch(from.clone().lerp(to, 0.7 + k * 0.15), dir.clone().add(V(Math.cos(a) * 0.95, 0.12 + r() * 0.25, Math.sin(a) * 0.95)).normalize(), long * 0.62, thick * 0.6, depth - 1); }
  };
  branch(V(0, -1, 0), V(0.12, 1, 0.05).normalize(), 12, 2.6, 3);
  for (let k = 0; k < 6; k++) { const a = (k / 6) * 6.283 + 0.4; w.pole(V(Math.cos(a) * 1.4, 1.8, Math.sin(a) * 1.4), V(Math.cos(a) * 6, -1, Math.sin(a) * 6), 1, 0.3, '#51485a'); }
  return built([w.mesh()], [g.mesh(0.9)], [{ x: 0, z: 0, r: 3.4 }]);
}
/** A round card table on a rug, with an empty stool for the visitor on the +z side. */
export function duelTable(color: string): Built {
  const w = new Works(), g = new Works();
  w.add(new CylinderGeometry(4.6, 4.6, 0.12, 30), color, put(0, 0.05, 0)).add(new CylinderGeometry(3.9, 3.9, 0.14, 30), '#f7ebc8', put(0, 0.06, 0));
  w.add(new CylinderGeometry(1.5, 1.5, 0.22, 26), '#a9724a', put(0, 2.3, 0)).add(new CylinderGeometry(1.32, 1.32, 0.04, 26), color, put(0, 2.42, 0)).pole(V(0, 0, 0), V(0, 2.3, 0), 0.34, 0.22, '#7d5236').add(new CylinderGeometry(0.75, 0.9, 0.2, 14), '#7d5236', put(0, 0.2, 0));
  for (const s of [1, -1]) { for (let k = 0; k < 4; k++) w.box(0.3, 0.025, 0.42, (k - 1.5) * 0.4, 2.46, s * 0.42, k % 2 ? '#fffaf0' : '#e8d4a0'); w.box(0.32, 0.2, 0.44, s * 0.98, 2.54, s * 0.2, '#b8402f'); }
  w.add(new CylinderGeometry(0.62, 0.56, 0.18, 14), '#a9724a', put(0, 1.5, 2.5)); for (let k = 0; k < 3; k++) { const a = k * 2.094; w.pole(V(Math.cos(a) * 0.55, 0, 2.5 + Math.sin(a) * 0.55), V(Math.cos(a) * 0.3, 1.45, 2.5 + Math.sin(a) * 0.3), 0.08, 0.08, '#7d5236'); }
  for (const s of [1, -1]) { w.pole(V(s * 3.7, 0, -1.6), V(s * 3.7, 4.2, -1.6), 0.13, 0.1, '#6b4a36').pole(V(s * 3.7, 4.1, -1.6), V(s * 3.1, 4.3, -1.6), 0.07, 0.07, '#6b4a36'); g.add(new SphereGeometry(0.32, 9, 7), '#ffcf70', put(s * 3.1, 3.85, -1.6, 1, 1.25, 1)); }
  return built([w.mesh()], [g.mesh(0.5)], [{ x: 0, z: 0, r: 1.7 }, { x: 0, z: 2.5, r: 0.65 }, { x: 3.7, z: -1.6, r: 0.35 }, { x: -3.7, z: -1.6, r: 0.35 }, { x: 0, z: -2.6, r: 1.3 }]);
}
/** A ring of old stones around a rune that lights up once found. */
export function waystone(): Built {
  const w = new Works(), g = new Works();
  w.add(new CylinderGeometry(3.2, 3.6, 0.4, 24), '#a79f94', put(0, 0.1, 0)).add(new CylinderGeometry(2.5, 2.5, 0.3, 24), '#8b8378', put(0, 0.24, 0));
  const s = new CylinderGeometry(0.62, 0.95, 5.4, 5), p = s.attributes.position; for (let i = 0; i < p.count; i++) p.setX(i, p.getX(i) + Math.sin(p.getY(i)) * 0.09); const f = s.toNonIndexed(); f.computeVertexNormals(); w.add(f, '#958c80', put(0, 2.9, 0));
  for (let k = 0; k < 5; k++) { const a = (k / 5) * 6.283 + 0.3; w.add(new IcosahedronGeometry(1, 1), '#9a9186', put(Math.cos(a) * 3.5, 0.3, Math.sin(a) * 3.5, 0.55, 0.9, 0.5)); }
  g.add(new TorusGeometry(2.1, 0.09, 5, 40).rotateX(Math.PI / 2), '#8ff3ff', put(0, 0.42, 0)); for (const y of [2, 3.1, 4.2]) g.add(new TorusGeometry(0.98 - y * 0.05, 0.05, 4, 5).rotateX(Math.PI / 2), '#8ff3ff', put(0, y, 0)); g.add(new IcosahedronGeometry(0.42, 0), '#8ff3ff', put(0, 6.5, 0));
  return built([w.mesh()], [g.mesh(0.6)], [{ x: 0, z: 0, r: 1.2 }]);
}
/** A market stall with a striped roof. The counter faces +z. */
export function stall(a: string, b: string): Built {
  const w = new Works(), g = new Works();
  w.box(7, 0.3, 5, 0, 0.05, 0, '#b98a58').box(6.4, 1.5, 1, 0, 0.9, 1.7, '#a9724a').box(6.8, 0.2, 1.4, 0, 1.72, 1.7, '#c79a66');
  for (const x of [-3.1, 3.1]) for (const z of [-2, 2.1]) w.pole(V(x, 0, z), V(x, z > 0 ? 4.5 : 5.3, z), 0.14, 0.14, '#7d5236');
  for (let k = 0; k < 8; k++) w.add(new BoxGeometry(0.95, 0.14, 5.4).rotateX(0.19), k % 2 ? a : b, put(-3.33 + k * 0.95, 5, 0.1)).add(new CylinderGeometry(0.475, 0.475, 0.12, 10, 1, false, 0, Math.PI).rotateX(Math.PI / 2).rotateZ(-Math.PI / 2), k % 2 ? a : b, put(-3.33 + k * 0.95, 4.45, 2.76));
  g.add(new SphereGeometry(0.3, 9, 7), '#ffcf70', put(-2.5, 3.8, 2.3)).add(new SphereGeometry(0.3, 9, 7), '#ffcf70', put(2.5, 3.8, 2.3));
  return built([w.mesh()], [g.mesh(0.5)], [{ x: 0, z: 0, r: 2.6 }, { x: -2.6, z: 0.6, r: 1.6 }, { x: 2.6, z: 0.6, r: 1.6 }]);
}
/** Used when this copy of the game has no chest model. */
export function plainChest(): Built { return built([new Works().box(1.8, 1, 1.2, 0, 0.5, 0, '#a9724a').box(1.9, 0.5, 1.3, 0, 1.2, 0, '#c98f4f').box(0.4, 0.5, 0.2, 0, 1, 0.66, '#f0b429').mesh()], [], []); }

/** Heaped clouds with flat undersides that drift slowly round the island. */
export function cloudBank(): { group: Group; drift(dt: number): void; /** Colours them for sunset and night, 0 to 1 each. */ tint(warm: number, night: number): void } {
  const group = new Group(), r = dice(77), white = new MeshToonMaterial({ gradientMap: ramp, color: '#ffffff', emissive: '#dfeefa', emissiveIntensity: 0.5, fog: false });
  for (let k = 0; k < 26; k++) {
    const m = new Mould(), n = 4 + Math.floor(r() * 4), wide = 34 + r() * 40;
    for (let i = 0; i < n; i++) { const t = (i + 0.5) / n, s = wide * (0.2 + 0.26 * Math.sin(t * Math.PI)) * (0.85 + r() * 0.35); m.add(new SphereGeometry(1, 16, 9, 0, Math.PI * 2, 0, Math.PI / 2), put((t - 0.5) * wide * 1.7, 0, (r() - 0.5) * wide * 0.4, s, s * 0.9, s * 0.8), () => grey(1)); }
    m.add(new CylinderGeometry(1, 1, 0.03, 24), put(0, 0.4, 0, wide * 0.92, 60, wide * 0.24), () => grey(1));
    const cloud = new Mesh(m.build(), white), a = r() * 6.283, d = 380 + r() * 470; cloud.position.set(Math.cos(a) * d, 84 + r() * 70 + d * 0.13, Math.sin(a) * d); cloud.rotation.y = r() * 0.8; cloud.frustumCulled = true; group.add(cloud);
  }
  const lit = [new Color('#ffffff'), new Color('#ffd3b4'), new Color('#8f9be0')], own = [new Color('#dfeefa'), new Color('#ff9f8c'), new Color('#39448f')];
  return { group, tint(warm, night) { white.color.copy(lit[0]).lerp(lit[1], warm).lerp(lit[2], night); white.emissive.copy(own[0]).lerp(own[1], warm).lerp(own[2], night); }, drift(dt) { for (const c of group.children) { c.position.x += dt * 1.6; if (c.position.x > 860) c.position.x = -860; } } };
}
/** Curtains of coloured light that wave over the island at night. */
export function aurora(): { mesh: Mesh; show(k: number): void } {
  const pos: number[] = [], uv: number[] = [], add = (a: number, y: number, u: number, v: number, d: number) => { pos.push(Math.cos(a) * d, y, Math.sin(a) * d); uv.push(u, v); };
  [[2.1, 640, 210, 1.9], [3.6, 760, 260, 1.5], [0.2, 700, 230, 1.7], [5.2, 720, 240, 1.2]].forEach(([from, d, high, span], n) => { for (let k = 0; k < 60; k++) { const p = (t: number): [number, number] => [from + t * span, d + Math.sin(t * 9 + n) * 45]; const [a, r] = p(k / 60), [b, q] = p((k + 1) / 60), u = k / 60 + n, w = (k + 1) / 60 + n; const y = high - 110; add(a, y, u, 0, r); add(b, y, w, 0, q); add(a, y + 230, u, 1, r); add(b, y, w, 0, q); add(b, y + 230, w, 1, q); add(a, y + 230, u, 1, r); } });
  const g = new BufferGeometry(); g.setAttribute('position', new Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  const power = { value: 0 }, mesh = new Mesh(g, new ShaderMaterial({ uniforms: { uTime: TIME, power }, side: DoubleSide, transparent: true, depthWrite: false, blending: AdditiveBlending,
    vertexShader: 'varying vec2 vAt; void main(){ vAt = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
    fragmentShader: 'varying vec2 vAt; uniform float uTime, power; void main(){ float t = fract(vAt.x), ends = smoothstep(0., .15, t) * smoothstep(1., .85, t), fold = .6 + .4 * sin(vAt.x * 60. + uTime * .5 + sin(vAt.x * 23. - uTime * .3) * 2.); vec3 c = mix(vec3(.15, .95, .7), vec3(.65, .35, 1.), vAt.y); gl_FragColor = vec4(c * ends * fold * smoothstep(0., .12, vAt.y) * pow(1. - vAt.y, 1.6) * power * .55, 1.); }' }));
  mesh.frustumCulled = false; mesh.renderOrder = -6;
  return { mesh, show(k) { power.value = k; mesh.visible = k > 0.01; } };
}
/** Snow-capped mountains on far shores, so the horizon is never empty. */
export function farShores(): Group {
  const group = new Group(), r = dice(31), body = new Mould(), rise = (x: number, z: number, h: number, w: number, c: string, cap: string) => {
    const g = new ConeGeometry(w, h, 9, 5), p = g.attributes.position, at = V();
    for (let i = 0; i < p.count; i++) { at.fromBufferAttribute(p, i); const a = Math.atan2(at.z, at.x), k = 1 + 0.13 * Math.sin(a * 3 + x) + 0.08 * Math.sin(at.y * 0.12 + a * 2); p.setXYZ(i, at.x * k, at.y, at.z * k); }
    const f = g.toNonIndexed(); f.computeVertexNormals(); const base = new Color(c), snow = new Color(cap); body.add(f, put(x, h / 2 - 6, z), (y) => (y > h * 0.62 ? snow : base));
  };
  for (let k = 0; k < 46; k++) { const a = (k / 46) * 6.283 + r() * 0.16, d = 960 + r() * 190, h = 34 + r() ** 2 * 105; rise(Math.cos(a) * d, Math.sin(a) * d, h, h * (0.7 + r() * 0.6), ['#a58f86', '#9a93b0', '#8fa38f'][k % 3], '#fbfdff'); }
  const m = new Mesh(body.build(), new MeshToonMaterial({ gradientMap: ramp, vertexColors: true })); m.frustumCulled = false; group.add(m);
  return group;
}
/** Soft wisps of marsh gas. */
export const WISP = ['#a9f0a0', '#c4f7b0'];
