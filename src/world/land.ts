import type { Land as Faction } from '../engine/types';
import { dice, fbm, noise, smooth } from './noise';

/** The open world: one island with the eight campaign places on it. Pure data, so it can be tested without a browser.
 *  North is -z. The same seed always makes the same island, so saves only store positions and names. */
export const SIZE = 1280, N = 401, STEP = SIZE / (N - 1), HALF = SIZE / 2;
/** Lowest ground a walker can stand on (the sea is at 0) and the steepest climb, as height per length. */
export const WADE = -0.9, CLIMB = 1.15;
/** Smooth walking for route checks is a little stricter than what the player can really do. */
const SAFE = 0.95;

export interface Region { place: string; x: number; z: number; r: number; land: Faction; low: string; high: string; rock: string; road: string; haze: string; height(x: number, z: number): number }
export type Kind = 'duel' | 'chest' | 'stone' | 'shop' | 'forge' | 'wild' | 'landmark';
export interface Spot { id: string; kind: Kind; region: number; slot: number; x: number; z: number; y: number; /** The way it faces: 0 is south (+z). */ turn: number }
export interface Road { points: { x: number; z: number; y: number }[]; width: number }
export interface Island {
  h: Float32Array; road: Float32Array; zone: Uint8Array; reach: Uint8Array;
  regions: Region[]; spots: Spot[]; roads: Road[]; start: { x: number; z: number };
  /** Height of the ground, exactly as it is drawn. */
  ground(x: number, z: number): number;
  /** How steep it is: height per length. */
  slope(x: number, z: number): number;
  /** Number of the region a point belongs to. */
  at(x: number, z: number): number;
  /** How much of a road is under a point, 0 to 1. */
  paved(x: number, z: number): number;
}
export const DUELISTS = 5, CHESTS = 4, WILDS = 6;

const RING = 385, ring = (k: number): { x: number; z: number } => { const a = (k / 7) * Math.PI * 2 - Math.PI / 2; return { x: Math.cos(a) * RING, z: Math.sin(a) * RING }; };
const ridge = (x: number, z: number): number => 1 - Math.abs(fbm(x, z)) * 2;
const REGIONS: Region[] = [
  { place: 'TreeFort', x: 0, z: 0, r: 130, land: 'Plains', low: '#a5d860', high: '#92cc55', rock: '#8f8577', road: '#dcbf86', haze: '#cfe9f2', height: (x, z) => 8 + 9 * fbm(x * 0.011, z * 0.011) },
  { place: 'Picnic', ...ring(0), r: 150, land: 'Corn', low: '#c9d660', high: '#dccb58', rock: '#9a8a6a', road: '#e3cc94', haze: '#e6efcf', height: (x, z) => 8 + 11 * fbm(x * 0.009 + 40, z * 0.009) },
  { place: 'Candy', ...ring(1), r: 150, land: 'Cotton', low: '#fcc4dc', high: '#f8aecf', rock: '#d07aa0', road: '#fff0d8', haze: '#fbe0ee', height: (x, z) => 9 + 8 * Math.sin(x * 0.045 + 2 * noise(z * 0.01, 3)) * Math.sin(z * 0.045) + 6 * fbm(x * 0.012, z * 0.012 + 70) },
  { place: 'BeachParty', ...ring(2), r: 150, land: 'Sand', low: '#f8e6ae', high: '#f0dc9a', rock: '#cbb48c', road: '#cfae74', haze: '#d8f0f4', height: (x, z) => 3.2 + 6 * fbm(x * 0.013 + 11, z * 0.013 + 5) },
  { place: 'Cave', ...ring(3), r: 150, land: 'Swamp', low: '#a197c6', high: '#8f84b8', rock: '#4d4670', road: '#b3a9cf', haze: '#b9b2dd', height: (x, z) => 13 + 15 * ridge(x * 0.011 + 8, z * 0.011 + 31) },
  { place: 'Ice', ...ring(4), r: 150, land: 'Plains', low: '#f4f9fd', high: '#d3e6f5', rock: '#8fabc6', road: '#b4cbe0', haze: '#e4f1fb', height: (x, z) => 15 + 34 * Math.max(0, ridge(x * 0.0085 + 90, z * 0.0085 + 12)) ** 2 },
  { place: 'Sand', ...ring(5), r: 150, land: 'Sand', low: '#f6cd7f', high: '#eebb69', rock: '#b97a48', road: '#f6dfae', haze: '#f7e0bb', height: (x, z) => 9 + 5 * Math.abs(Math.sin(x * 0.03 + z * 0.018 + 3 * noise(x * 0.008, z * 0.008))) + 8 * fbm(x * 0.01 + 5, z * 0.01 + 61) },
  { place: 'DarkForest', ...ring(6), r: 150, land: 'Swamp', low: '#6d8560', high: '#59705c', rock: '#45434f', road: '#94836e', haze: '#8d8bb0', height: (x, z) => 4 + 13 * fbm(x * 0.014 + 23, z * 0.014 + 44) },
];
const PONDS = [{ x: 74, z: -66, r: 30 }, { x: -96, z: 40, r: 24 }, { x: 58, z: -420, r: 30 }, { x: 355, z: -180, r: 26 }, { x: -330, z: 330, r: 24 }, { x: -430, z: -190, r: 30 }, { x: -262, z: -300, r: 22 }, { x: -350, z: -205, r: 18 }];

/** A stream from the middle of the island to the sea. It is shallow enough to wade through everywhere. */
const RIVER = [[74, -66], [128, -44], [176, -62], [224, -34], [276, -52], [330, -84], [392, -72], [452, -108], [520, -104], [600, -136]];
export function stream(x: number, z: number): number {
  let d = Infinity;
  for (let k = 1; k < RIVER.length; k++) { const [ax, az] = RIVER[k - 1], dx = RIVER[k][0] - ax, dz = RIVER[k][1] - az, t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz))); d = Math.min(d, Math.hypot(x - ax - dx * t, z - az - dz * t)); }
  return d + 5 * noise(x * 0.04, z * 0.04);
}
/** The blue meadow along the stream, 0 to 1. */
export const meadow = (x: number, z: number): number => smooth(1.1, 0.9, Math.hypot((x - 205) / 92, (z + 40) / 78) + 0.18 * noise(x * 0.02, z * 0.02));
/** How much each region counts at a point: [number, share] with the strongest first. */
export function shares(x: number, z: number): [number, number][] {
  const wx = x + 34 * noise(x * 0.007 + 3, z * 0.007), wz = z + 34 * noise(x * 0.007, z * 0.007 + 9);
  const far = REGIONS.map((r, i) => Math.hypot(wx - r.x, wz - r.z) - (i ? 0 : 6)), near = Math.min(...far);
  const all = far.map((d, i): [number, number] => [i, Math.exp((near - d) / 20)]).filter(([, w]) => w > 0.02).sort((a, b) => b[1] - a[1]), sum = all.reduce((n, [, w]) => n + w, 0);
  return all.map(([i, w]) => [i, w / sum]);
}
function raw(x: number, z: number, mix: [number, number][]): number {
  let h = 0;
  for (const [i, w] of mix) h += REGIONS[i].height(x, z) * w;
  for (const p of PONDS) { const d = Math.hypot(x - p.x, z - p.z) / p.r; if (d < 1.6) h += (-4.5 - h) * smooth(1.6, 0.55, d); }
  const wet = stream(x, z); if (wet < 44) h += (-0.78 - h) * smooth(44, 6, wet);
  const out = Math.hypot(x, z) || 1, edge = 566 + 34 * noise((x / out) * 2.6 + 5, (z / out) * 2.6);
  return -10 + (h + 10) * smooth(edge, edge - 74, out);
}
/** The direction with the most room between the given ones. */
function gap(busy: number[]): number {
  let best = 0, room = -1;
  for (let k = 0; k < 72; k++) { const a = (k / 72) * Math.PI * 2, d = Math.min(...busy.map((b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b))))); if (d > room) { room = d; best = a; } }
  return best;
}

function make(): Island {
  const h = new Float32Array(N * N), road = new Float32Array(N * N), zone = new Uint8Array(N * N), reach = new Uint8Array(N * N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const x = i * STEP - HALF, z = j * STEP - HALF, mix = shares(x, z); zone[j * N + i] = mix[0][0]; h[j * N + i] = raw(x, z, mix); }
  const roll = dice(20261), spots: Spot[] = [], roads: Road[] = [], rawAt = (x: number, z: number) => raw(x, z, shares(x, z));
  const put = (kind: Kind, region: number, slot: number, x: number, z: number, turn = 0, y = Math.max(1.8, rawAt(x, z))): Spot => { const s = { id: `${kind}:${REGIONS[region].place}:${slot}`, kind, region, slot, x, z, y, turn }; spots.push(s); return s; };
  /** A winding way between two places that keeps to a walkable climb. */
  const lay = (a: Spot, b: Spot, width: number): void => {
    const dx = b.x - a.x, dz = b.z - a.z, len = Math.hypot(dx, dz), n = Math.max(3, Math.ceil(len / 12)), bow = (roll() - 0.5) * len * 0.2, wave = (roll() - 0.5) * len * 0.12;
    const points = Array.from({ length: n + 1 }, (_, k) => { const t = k / n, off = Math.sin(t * Math.PI) * bow + Math.sin(t * Math.PI * 3) * wave, x = a.x + dx * t - (dz / len) * off, z = a.z + dz * t + (dx / len) * off; return { x, z, y: k === 0 ? a.y : k === n ? b.y : Math.max(1.8, rawAt(x, z)) }; });
    for (let turn = 0; turn < 14; turn++) for (let k = 1; k < n; k++) points[k].y = points[k].y * 0.4 + (points[k - 1].y + points[k + 1].y) * 0.3;
    roads.push({ points, width });
  };

  const stones = REGIONS.map((r, i) => put('stone', i, 0, r.x, r.z));
  REGIONS.forEach((r, i) => {
    const next = i ? [0, (i % 7) + 1, ((i + 5) % 7) + 1] : [1, 2, 3, 4, 5, 6, 7], busy = next.map((k) => Math.atan2(REGIONS[k].z - r.z, REGIONS[k].x - r.x)), first = roll() * Math.PI * 2;
    for (let k = 0; k < DUELISTS; k++) {
      const a = first + ((k + (roll() - 0.5) * 0.3) / DUELISTS) * Math.PI * 2, d = 66 + roll() * 34, x = r.x + Math.cos(a) * d, z = r.z + Math.sin(a) * d;
      busy.push(a);
      // Duelists look back towards the waystone, so they are seen from the front on arrival.
      lay(stones[i], put('duel', i, k, x, z, Math.atan2(r.x - x, r.z - z)), 1.9);
    }
    const seat = (kind: Kind, d: number) => { const a = gap(busy); busy.push(a, a + 0.25, a - 0.25); return put(kind, i, 0, r.x + Math.cos(a) * d, r.z + Math.sin(a) * d, Math.atan2(-Math.cos(a), -Math.sin(a))); };
    seat('landmark', i ? 40 : 46);
    if (!i) { seat('shop', 25); seat('forge', 25); }
  });
  for (let k = 1; k <= 7; k++) { lay(stones[0], stones[k], 3.2); lay(stones[k], stones[(k % 7) + 1], 2.8); }

  // Roads and resting places press the ground flat, blending where several meet.
  const sum = new Float32Array(N * N), weight = new Float32Array(N * N), full = new Float32Array(N * N);
  const press = (x0: number, x1: number, z0: number, z1: number, at: (x: number, z: number) => [d: number, y: number], flat: number, soft: number, paved: number): void => {
    const lo = (v: number) => Math.max(0, Math.floor((v - soft + HALF) / STEP)), hi = (v: number) => Math.min(N - 1, Math.ceil((v + soft + HALF) / STEP));
    for (let j = lo(z0); j <= hi(z1); j++) for (let i = lo(x0); i <= hi(x1); i++) {
      const [d, y] = at(i * STEP - HALF, j * STEP - HALF), w = smooth(soft, flat, d), k = j * N + i;
      if (w <= 0) continue;
      sum[k] += y * w ** 3; weight[k] += w ** 3; full[k] = Math.max(full[k], w);
      road[k] = Math.max(road[k], smooth(paved + 1.6, paved - 0.6, d));
    }
  };
  for (const { points, width } of roads) for (let k = 1; k < points.length; k++) {
    const a = points[k - 1], b = points[k], dx = b.x - a.x, dz = b.z - a.z, len = dx * dx + dz * dz;
    press(Math.min(a.x, b.x), Math.max(a.x, b.x), Math.min(a.z, b.z), Math.max(a.z, b.z), (x, z) => { const t = Math.min(1, Math.max(0, ((x - a.x) * dx + (z - a.z) * dz) / len)); return [Math.hypot(x - a.x - dx * t, z - a.z - dz * t), a.y + (b.y - a.y) * t]; }, width + 1.5, width + 17, width);
  }
  const DISC: Partial<Record<Kind, [flat: number, paved: number]>> = { stone: [13, 9], duel: [9, 6], shop: [9, 6], forge: [9, 6], landmark: [15, 0] };
  for (const s of spots) { const [flat, paved] = DISC[s.kind]!; press(s.x, s.x, s.z, s.z, (x, z) => [Math.hypot(x - s.x, z - s.z), s.y], flat, flat + 16, paved || -9); }
  for (let k = 0; k < h.length; k++) if (weight[k]) h[k] += (sum[k] / weight[k] - h[k]) * full[k];

  const cell = (x: number, z: number): number => Math.min(N - 1, Math.max(0, Math.round((z + HALF) / STEP))) * N + Math.min(N - 1, Math.max(0, Math.round((x + HALF) / STEP)));
  const over = (grid: Float32Array, x: number, z: number): number => {
    const u = Math.min(N - 1.001, Math.max(0, (x + HALF) / STEP)), v = Math.min(N - 1.001, Math.max(0, (z + HALF) / STEP)), i = Math.floor(u), j = Math.floor(v), fx = u - i, fz = v - j, k = j * N + i;
    const a = grid[k], b = grid[k + 1], c = grid[k + N], d = grid[k + N + 1];
    return fx + fz <= 1 ? a + (b - a) * fx + (c - a) * fz : d + (c - d) * (1 - fx) + (b - d) * (1 - fz);
  };
  const ground = (x: number, z: number) => over(h, x, z);
  const slope = (x: number, z: number): number => Math.hypot(ground(x + 2, z) - ground(x - 2, z), ground(x, z + 2) - ground(x, z - 2)) / 4;
  for (const s of spots) s.y = ground(s.x, s.z);

  // Everything that can be walked to from the start; chests and creatures are only put there.
  const start = { x: 0, z: 11 }, queue = [cell(start.x, start.z)];
  reach[queue[0]] = 1;
  for (let q = 0; q < queue.length; q++) for (const d of [1, -1, N, -N]) { const k = queue[q], o = k + d; if (o < 0 || o >= h.length || reach[o] || (Math.abs(d) === 1 && Math.floor(o / N) !== Math.floor(k / N)) || h[o] < WADE + 0.4 || Math.abs(h[o] - h[k]) / STEP > SAFE) continue; reach[o] = 1; queue.push(o); }
  REGIONS.forEach((r, i) => {
    const hide = (kind: 'chest' | 'wild', count: number, near: number, room: number): void => {
      for (let slot = 0, tries = 0; slot < count && tries < 6000; tries++) {
        const a = roll() * Math.PI * 2, d = near + Math.sqrt(roll()) * (r.r + 8 - near), x = r.x + Math.cos(a) * d, z = r.z + Math.sin(a) * d, k = cell(x, z);
        // The demands relax slowly, so every region gets its full number.
        const ease = Math.max(0.35, 1 - tries / 4500);
        if (!reach[k] || zone[k] !== i || h[k] < 1.2 || over(road, x, z) > 0.02 || slope(x, z) > 0.45 || spots.some((s) => Math.hypot(s.x - x, s.z - z) < (s.kind === 'landmark' ? 26 : room * ease))) continue;
        put(kind, i, slot++, x, z, roll() * Math.PI * 2, ground(x, z));
      }
    };
    hide('chest', CHESTS, 55, 34); hide('wild', WILDS, 24, 26);
  });
  return { h, road, zone, reach, regions: REGIONS, spots, roads, start, ground, slope, at: (x, z) => zone[cell(x, z)], paved: (x, z) => over(road, x, z) };
}
let made: Island | null = null;
/** The island. Made on first use and then kept. */
export const island = (): Island => (made ??= make());
