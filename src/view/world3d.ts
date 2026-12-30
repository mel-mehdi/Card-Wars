import {
  AnimationMixer, BackSide, BufferAttribute, BufferGeometry, CanvasTexture, Color, DataTexture, Fog, Group, LinearFilter, LinearMipmapLinearFilter, LoopOnce, MathUtils, Mesh, MeshLambertMaterial, MeshToonMaterial, PerspectiveCamera, PlaneGeometry, PointLight, RedFormat, Scene, ShaderMaterial, SphereGeometry,
  Sprite, SpriteMaterial, SRGBColorSpace, Vector3, type AnimationClip, type Object3D,
} from 'three';
import type { CardDef } from '../engine/types';
import type { Profile } from '../meta/save';
import { CLIMB, HALF, island, meadow, N, shares, SIZE, STEP, WADE, type Island, type Spot } from '../world/land';
import { DAY, foeAt, offer, wildAt } from '../world/life';
import { fbm, noise, smooth } from '../world/noise';
import { INK, label, makeCanvas, roundRect, TINT, type Assets } from './assets';
import { Effects } from './effects';
import { aurora, cloudBank, duelTable, farShores, Garden, landmark, plainChest, stall, waystone, WISP, type Built, type Solid } from './flora';
import { calm, dispose, Library, shadow } from './kit3d';
import { ramp, rig, TIME, type Rig } from './look';
import { Hero, Walker } from './motion';
import { Pipeline } from './render';
import { sfx } from './sound';

const { damp, clamp, lerp } = MathUtils, V = (x = 0, y = 0, z = 0): Vector3 => new Vector3(x, y, z);
/** World units per unit of the original hero models. */
const SCALE = 0.0515;
const WALK = 12, RUN = 21, JUMP = 11.5, FALL = 29;
/** Distance at which people and creatures are fetched, and at which they are shown. */
const FETCH = 175, SHOW = 200;
export type TimeOfDay = 'dawn' | 'day' | 'dusk' | 'night';

// ---- ground picture ----
let picture: HTMLCanvasElement | null = null, bare: HTMLCanvasElement | null = null;
/** The island from above. It colours the ground and is also the map. */
export function groundPicture(land: Island, roads = true): HTMLCanvasElement {
  const old = roads ? picture : bare; if (old) return old;
  const [small, sg] = makeCanvas(N, N), image = sg.createImageData(N, N), rgb = (c: string): [number, number, number] => { const n = parseInt(c.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
  const looks = land.regions.map((r) => ({ low: rgb(r.low), high: rgb(r.high), rock: rgb(r.rock) })), beach = rgb('#f1dfa6'), bank = rgb('#b98457'), bed = rgb('#cfd3a4'), BLUE_LOW = rgb('#6fd0dc'), BLUE_HIGH = rgb('#5cc2d6'), out = [0, 0, 0];
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const x = i * STEP - HALF, z = j * STEP - HALF, k = j * N + i, h = land.h[k], t = smooth(-0.03, 0.03, fbm(x * 0.013 + 7, z * 0.013, 2)), blue = meadow(x, z), cliff = smooth(0.72, 0.92, land.slope(x, z)), shore = smooth(1.75, 1.15, h + noise(x * 0.09, z * 0.09) * 0.5), coast = smooth(430, 500, Math.hypot(x, z)), deep = smooth(0.2, -2.5, h);
    out.fill(0);
    for (const [r, w] of shares(x, z)) { const l = looks[r]; for (let c = 0; c < 3; c++) out[c] += lerp(lerp(l.low[c], l.high[c], t), l.rock[c], cliff) * w; }
    if (blue > 0) for (let c = 0; c < 3; c++) out[c] = lerp(out[c], lerp(lerp(BLUE_LOW[c], BLUE_HIGH[c], t), looks[0].rock[c], cliff), blue);
    for (let c = 0; c < 3; c++) image.data[k * 4 + c] = lerp(lerp(out[c], lerp(bank[c], beach[c], coast), shore), bed[c], deep);
    image.data[k * 4 + 3] = 255;
  }
  sg.putImageData(image, 0, 0);
  const P = roads || matchMedia('(pointer: coarse)').matches ? 2048 : 4096, k = P / SIZE, [c, g] = makeCanvas(P, P), at = (v: number) => (v + HALF) * k;
  g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
  // The outermost points of the ground lie on the edge of the picture, so the small one is stretched by half a point on each side.
  const px = P / (N - 1); g.drawImage(small, -px / 2, -px / 2, P + px, P + px);
  fields(g, land, k);
  if (!roads) return (bare = c);
  g.lineCap = g.lineJoin = 'round';
  for (const s of land.spots) {
    const r = { stone: 8.6, duel: 5.6, shop: 5.6, forge: 5.6 }[s.kind as string];
    if (!r) continue;
    const road = new Color(land.regions[s.region].road);
    g.globalAlpha = 1; g.fillStyle = `#${road.clone().multiplyScalar(0.42).getHexString()}`; g.beginPath(); g.arc(at(s.x), at(s.z), (r + 0.55) * k, 0, 7); g.fill();
  }
  for (const pass of [0, 1, 2]) for (const { points, width } of land.roads) for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], q = points[i + 1] ?? b, p = points[i - 2] ?? a, road = new Color(land.regions[land.at((a.x + b.x) / 2, (a.z + b.z) / 2)].road);
    g.beginPath(); g.moveTo(at(a.x), at(a.z)); g.bezierCurveTo(at(a.x + (b.x - p.x) / 6), at(a.z + (b.z - p.z) / 6), at(b.x - (q.x - a.x) / 6), at(b.z - (q.z - a.z) / 6), at(b.x), at(b.z));
    g.globalAlpha = [1, 1, 0.3][pass]; g.lineWidth = (width * 2 + [1.1, 0, -2.4][pass]) * k; g.strokeStyle = `#${(pass === 0 ? road.multiplyScalar(0.42) : pass === 2 ? road.lerp(new Color('#ffffff'), 0.3) : road).getHexString()}`; g.stroke();
  }
  for (const s of land.spots) {
    const r = { stone: 8.6, duel: 5.6, shop: 5.6, forge: 5.6 }[s.kind as string];
    if (!r) continue;
    const road = new Color(land.regions[s.region].road);
    g.globalAlpha = 1; g.fillStyle = `#${road.getHexString()}`; g.beginPath(); g.arc(at(s.x), at(s.z), r * k, 0, 7); g.fill();
  }
  g.globalAlpha = 1;
  return (picture = c);
}

/** Farmland: a quilt of plots in different golds, each with its own furrows. */
function fields(g: CanvasRenderingContext2D, land: Island, k: number): void {
  const farm = land.regions.findIndex((r) => r.place === 'Picnic'), home = land.regions[farm], at = (v: number) => (v + HALF) * k, W = 34, D = 25, tilt = 0.32, cos = Math.cos(tilt), sin = Math.sin(tilt), gold = ['#f2cf4e', '#e9bd41', '#f7dd70', '#dfae3c', '#cfd45a'];
  for (let j = -9; j < 9; j++) for (let i = -7; i < 7; i++) {
    const u = (i + 0.5 + (j % 2) * 0.28) * W, v = (j + 0.5) * D, spot = (a: number, b: number): [number, number] => [home.x + a * cos - b * sin, home.z + a * sin + b * cos], corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => spot(u + a * (W / 2 - 0.7), v + b * (D / 2 - 0.7)));
    // Only whole plots on dry, open farmland.
    if ([...corners, spot(u, v)].some(([x, z]) => land.at(x, z) !== farm || land.ground(x, z) < 2.4 || meadow(x, z) > 0.1)) continue;
    const pick = Math.abs(i * 7 + j * 13) % gold.length;
    g.beginPath(); corners.forEach(([x, z], n) => (n ? g.lineTo(at(x), at(z)) : g.moveTo(at(x), at(z)))); g.closePath(); g.fillStyle = gold[pick]; g.fill(); g.lineWidth = 0.9 * k; g.strokeStyle = '#a87f2c'; g.stroke();
    g.lineWidth = 0.42 * k; g.strokeStyle = 'rgba(150,105,30,.5)';
    const long = pick % 2 === 0, half = (long ? D : W) / 2 - 2, end = (long ? W : D) / 2 - 2.2;
    for (let q = -half; q <= half; q += 3) { const [a, b] = long ? [spot(u - end, v + q), spot(u + end, v + q)] : [spot(u + q, v - end), spot(u + q, v + end)]; g.beginPath(); g.moveTo(at(a[0]), at(a[1])); g.lineTo(at(b[0]), at(b[1])); g.stroke(); }
  }
}
/** Roads and clearings: their colour, and in the last channel how far inside their edge a point lies. The edge is worked out per pixel on screen, so it stays sharp up close. */
function roadChart(land: Island): DataTexture {
  const P = 2048, k = P / SIZE, data = new Uint8Array(P * P * 4), colors = land.regions.map((r) => { const n = parseInt(r.road.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; });
  const mark = (ax: number, az: number, bx: number, bz: number, r: number, c: number[]): void => {
    const dx = bx - ax, dz = bz - az, len = dx * dx + dz * dz || 1, m = r + 4.5, lo = (v: number) => Math.max(0, Math.floor((v - m + HALF) * k)), hi = (v: number) => Math.min(P - 1, Math.ceil((v + m + HALF) * k));
    for (let j = lo(Math.min(az, bz)); j <= hi(Math.max(az, bz)); j++) for (let i = lo(Math.min(ax, bx)); i <= hi(Math.max(ax, bx)); i++) {
      const x = (i + 0.5) / k - HALF, z = (j + 0.5) / k - HALF, t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / len)), v = clamp(128 + (r - Math.hypot(x - ax - dx * t, z - az - dz * t)) * 32, 0, 255), o = (j * P + i) * 4;
      if (v > data[o + 3]) { data[o] = c[0]; data[o + 1] = c[1]; data[o + 2] = c[2]; data[o + 3] = v; }
    }
  };
  for (const { points, width } of land.roads) for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], p = points[i - 2] ?? a, q = points[i + 1] ?? b, at = (t: number, n: 'x' | 'z') => { const u = 1 - t, c1 = a[n] + (b[n] - p[n]) / 6, c2 = b[n] - (q[n] - a[n]) / 6; return u ** 3 * a[n] + 3 * u * u * t * c1 + 3 * u * t * t * c2 + t ** 3 * b[n]; };
    for (let n = 0; n < 4; n++) mark(at(n / 4, 'x'), at(n / 4, 'z'), at((n + 1) / 4, 'x'), at((n + 1) / 4, 'z'), width, colors[land.at((a.x + b.x) / 2, (a.z + b.z) / 2)]);
  }
  for (const s of land.spots) { const r = { stone: 8.6, duel: 5.6, shop: 5.6, forge: 5.6 }[s.kind as string]; if (r) mark(s.x, s.z, s.x, s.z, r, colors[s.region]); }
  const t = new DataTexture(data, P, P); t.colorSpace = SRGBColorSpace; t.magFilter = LinearFilter; t.minFilter = LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = 8; t.needsUpdate = true;
  return t;
}
function terrain(land: Island): { group: Group; heights: DataTexture } {
  const group = new Group(), map = new CanvasTexture(groundPicture(land, false)), roads = { value: roadChart(land) }; map.flipY = false; map.colorSpace = SRGBColorSpace; map.anisotropy = 8;
  const material = new MeshToonMaterial({ map, gradientMap: ramp });
  material.onBeforeCompile = (p) => {
    p.uniforms.roads = roads;
    p.vertexShader = p.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vSpot;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvSpot = position;');
    p.fragmentShader = p.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vSpot; uniform sampler2D roads; float dot2(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }')
      .replace('#include <map_fragment>', `#include <map_fragment>
      float gap_ = length(vViewPosition); vec4 way_ = texture2D(roads, vMapUv); float in_ = (way_.a * 255. - 128.) / 32., soft_ = max(fwidth(in_), .02), road_ = smoothstep(-soft_, soft_, in_);
      // Short pen strokes in the grass near the viewer.
      if (gap_ < 70. && vSpot.y > 1.9 && in_ < -.6 && diffuseColor.g > diffuseColor.r * 1.12) { vec2 g = vSpot.xz / 4., id = floor(g), f = (fract(g) - .3 - .4 * vec2(dot2(id), dot2(id + 7.))) * 4.; if (dot2(id + 3.) > .5) { float d = 9.; for (int i = 0; i < 3; i++) { vec2 a = vec2(float(i - 1) * .17, 0.), b = vec2(float(i - 1) * .08, -.26 - .1 * dot2(id + float(i))), q = f - a; d = min(d, length(q - b * clamp(dot(q, b) / dot(b, b), 0., 1.))); } diffuseColor.rgb *= mix(.6, 1., max(smoothstep(.014, .034, d), smoothstep(35., 70., gap_))); } }
      diffuseColor.rgb = mix(diffuseColor.rgb, way_.rgb, road_);
      diffuseColor.rgb *= mix(1., .3, (1. - smoothstep(.1, .1 + soft_, abs(in_))) * (1. - smoothstep(60., 260., gap_)));`);
  };
  const P = 40, normal = V();
  for (let cj = 0; cj < (N - 1) / P; cj++) for (let ci = 0; ci < (N - 1) / P; ci++) {
    const pos = new Float32Array((P + 1) ** 2 * 3), nor = new Float32Array(pos.length), uv = new Float32Array((P + 1) ** 2 * 2), index: number[] = [];
    for (let j = 0; j <= P; j++) for (let i = 0; i <= P; i++) {
      const gi = ci * P + i, gj = cj * P + j, k = gj * N + gi, o = j * (P + 1) + i, l = land.h[gi ? k - 1 : k], r = land.h[gi < N - 1 ? k + 1 : k], u = land.h[gj ? k - N : k], d = land.h[gj < N - 1 ? k + N : k];
      pos.set([gi * STEP - HALF, land.h[k], gj * STEP - HALF], o * 3); normal.set(l - r, STEP * 2, u - d).normalize().toArray(nor, o * 3); uv.set([gi / (N - 1), gj / (N - 1)], o * 2);
      if (i < P && j < P) index.push(o, o + P + 1, o + 1, o + 1, o + P + 1, o + P + 2);
    }
    const g = new BufferGeometry(); g.setAttribute('position', new BufferAttribute(pos, 3)); g.setAttribute('normal', new BufferAttribute(nor, 3)); g.setAttribute('uv', new BufferAttribute(uv, 2)); g.setIndex(index); g.computeBoundingSphere();
    const m = new Mesh(g, material); m.receiveShadow = true; group.add(m);
  }
  const heights = new DataTexture(Uint8Array.from(land.h, (h) => clamp(((h + 10) / 12) * 255, 0, 255)), N, N, RedFormat); heights.minFilter = heights.magFilter = LinearFilter; heights.unpackAlignment = 1; heights.needsUpdate = true;
  return { group, heights };
}
/** The sea and the ponds: clear at the shore, with foam where it meets the land. */
function sea(heights: DataTexture): Mesh {
  const m = new MeshLambertMaterial({ color: '#ffffff', transparent: true, depthWrite: false });
  m.onBeforeCompile = (p) => {
    p.uniforms.uTime = TIME; p.uniforms.heights = { value: heights };
    p.vertexShader = p.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vSpot;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvSpot = (modelMatrix * vec4(position, 1.)).xyz;');
    p.fragmentShader = p.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vSpot; uniform float uTime; uniform sampler2D heights;
      float ripple(vec2 p){ vec2 q = p + 1.7 * vec2(sin(p.y * .9 + uTime * .5), sin(p.x * .8 - uTime * .4)); return abs(sin(q.x) + sin(q.y * 1.3)); }`)
      .replace('#include <map_fragment>', `
      vec2 at_ = vSpot.xz / ${SIZE.toFixed(1)} + .5; float in_ = step(0., min(min(at_.x, at_.y), min(1. - at_.x, 1. - at_.y))), deep_ = mix(10., 10. - texture2D(heights, at_).r * 12., in_), far_ = 1. - smoothstep(60., 260., length(vViewPosition));
      float shal_ = clamp(deep_ / 4.5, 0., 1.), wave_ = .35 + .3 * sin(uTime * .9 + deep_ * 2.4 + vSpot.x * .05), foam_ = smoothstep(wave_ * .55 + .14, wave_ * .55, deep_);
      float line_ = (1. - smoothstep(.05, .16, ripple(vSpot.xz * .3))) * far_;
      diffuseColor.rgb = mix(mix(vec3(.12, .46, .74), vec3(.05, .28, .58), shal_), vec3(.95), clamp(foam_ * .85 + line_ * .1, 0., 1.)); diffuseColor.a = mix(.86, .97, shal_) + foam_ * .4;`);
  };
  const w = new Mesh(new PlaneGeometry(3200, 3200).rotateX(-Math.PI / 2), m); w.receiveShadow = true; w.renderOrder = 2;
  return w;
}

// ---- sky ----
interface Hour { warm?: number; at: number; top: string; low: string; sun: string; power: number; fill: number; night: number }
/** Light through the day. `at` is the share of the day that has passed. */
const HOURS: Hour[] = [
  { at: 0, top: '#5b7fc4', low: '#ffc79c', sun: '#ffc796', power: 1.5, fill: 1.55, night: 0.25 }, { at: 0.08, top: '#52bdec', low: '#c9f0f6', sun: '#fff0d0', power: 2.3, fill: 2, night: 0 }, { at: 0.48, top: '#52bdec', low: '#c9f0f6', sun: '#fff5dc', power: 2.4, fill: 2.05, night: 0 },
  { at: 0.55, top: '#7a4fc0', low: '#ff9a86', sun: '#ffc09a', power: 2, fill: 1.75, night: 0.05, warm: 1 }, { at: 0.64, top: '#5b3aa0', low: '#ff8474', sun: '#ffae88', power: 1.8, fill: 1.6, night: 0.2, warm: 1 }, { at: 0.7, top: '#161c48', low: '#40508e', sun: '#a9b8ff', power: 0.85, fill: 1.05, night: 1 }, { at: 0.93, top: '#161c48', low: '#40508e', sun: '#a9b8ff', power: 0.85, fill: 1.05, night: 1 }, { at: 1, top: '#5b7fc4', low: '#ffc79c', sun: '#ffc796', power: 1.5, fill: 1.55, night: 0.25 },
];
export const timeOfDay = (clock: number): TimeOfDay => { const t = (clock / DAY) % 1; return t < 0.06 || t > 0.97 ? 'dawn' : t < 0.52 ? 'day' : t < 0.67 ? 'dusk' : 'night'; };
class Sky {
  readonly mesh: Mesh<SphereGeometry, ShaderMaterial>;
  readonly top = new Color(); readonly low = new Color(); readonly sun = new Color(); readonly dir = V(0, 1, 0); power = 1; fill = 1; night = 0; warm = 0;
  constructor() {
    const u = { uTime: TIME, top: { value: this.top }, low: { value: this.low }, sun: { value: this.sun }, dir: { value: this.dir }, night: { value: 0 } };
    this.mesh = new Mesh(new SphereGeometry(1420, 32, 20), new ShaderMaterial({ uniforms: u, side: BackSide, depthWrite: false, fog: false,
      vertexShader: 'varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
      fragmentShader: `uniform vec3 top, low, sun, dir; uniform float uTime, night; varying vec3 vDir;
        float h2(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); } float n2(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(h2(i), h2(i + vec2(1., 0.)), f.x), mix(h2(i + vec2(0., 1.)), h2(i + 1.), f.x), f.y); }
        void main(){ vec3 d = normalize(vDir); float up = max(d.y, 0.); vec3 c = mix(low, top, smoothstep(0., .42, up));
          float s = max(dot(d, dir), 0.); c += sun * (pow(s, 24.) * .16 + smoothstep(.9985, .9992, s) * mix(3., 1.4, night));
          if (night > 0.) { vec2 y = d.xz / (up + .35) * 60., g = floor(y); float star = step(.985, h2(g)) * smoothstep(.16, .04, length(fract(y) - .5)) * (.7 + .45 * sin(uTime * 2. + h2(g + 3.) * 40.)); c += star * night * smoothstep(.02, .3, up); }
          gl_FragColor = vec4(c, 1.); }` }));
    this.mesh.frustumCulled = false; this.mesh.renderOrder = -10;
  }
  set(clock: number): void {
    const t = (clock / DAY) % 1, i = Math.max(1, HOURS.findIndex((x) => x.at >= t)), a = HOURS[i - 1], b = HOURS[i], k = (t - a.at) / (b.at - a.at), c = new Color();
    this.top.set(a.top).lerp(c.set(b.top), k); this.low.set(a.low).lerp(c.set(b.low), k); this.sun.set(a.sun).lerp(c.set(b.sun), k);
    this.power = lerp(a.power, b.power, k); this.fill = lerp(a.fill, b.fill, k); this.night = lerp(a.night, b.night, k); this.warm = lerp(a.warm ?? 0, b.warm ?? 0, k); this.mesh.material.uniforms.night.value = this.night;
    // Sun and moon each cross the sky once; the light dips while they change places.
    const day = t < 0.66, along = day ? t / 0.66 : (t - 0.66) / 0.34, turn = -1.9 + along * 2.4, height = 0.5 + 0.55 * Math.sin(along * Math.PI);
    this.dir.set(Math.cos(turn) * Math.cos(height), Math.sin(height), Math.sin(turn + Math.PI) * Math.cos(height)).normalize();
    this.power *= smooth(0, 0.05, along) * smooth(1, 0.95, along) * 0.75 + 0.25;
  }
}

// ---- inhabitants ----
/** A creature that hops about on its own, or after someone. */
class Critter {
  readonly group = new Group(); readonly height: number;
  private mixer: AnimationMixer | null = null; private body = new Group(); private hop = 0; private goal: { x: number; z: number } | null = null; private wait = Math.random() * 3; private joy = 0;
  constructor(readonly card: CardDef, object: Object3D | null, clips: AnimationClip[], tall: number, art: Assets, private land: Island) {
    const { group, body } = this; let k = 1;
    if (object) {
      k = clamp(tall * 0.44, 1.5, 3.3) / Math.max(0.5, tall); body.scale.setScalar(k); body.add(object);
      const idle = clips.find((c) => c.name === 'idle'); if (idle) { this.mixer = new AnimationMixer(object); this.mixer.clipAction(idle).play().time = Math.random() * idle.duration; this.mixer.update(0); }
    } else { const [c, g] = makeCanvas(169, 240); g.drawImage(art.card(card, 169), 0, 0, 169, 240); const map = new CanvasTexture(c); map.colorSpace = SRGBColorSpace; const m = new Mesh(new PlaneGeometry(2, 2.84), new MeshLambertMaterial({ map, side: 2 })); m.position.y = 1.42; m.castShadow = true; body.add(m); }
    this.height = object ? tall * k : 2.84;
    const blob = shadow(2.6, 2.4); blob.position.y = 0.07; group.add(body, blob); group.rotation.order = 'YXZ';
  }
  /** Moves towards a point; returns the distance left. */
  private go(x: number, z: number, speed: number, dt: number): number {
    const p = this.group.position, dx = x - p.x, dz = z - p.z, d = Math.hypot(dx, dz);
    if (d < 0.2) return d;
    const step = Math.min(d, speed * dt), nx = p.x + (dx / d) * step, nz = p.z + (dz / d) * step;
    this.face(Math.atan2(dx, dz), dt, 9);
    if (this.land.ground(nx, nz) > 0.1) { p.x = nx; p.z = nz; this.hop += dt * (6 + speed * 0.35); } else this.goal = null;
    return d - step;
  }
  private face(to: number, dt: number, speed: number): void { const r = this.group.rotation, d = Math.atan2(Math.sin(to - r.y), Math.cos(to - r.y)); r.y += d * Math.min(1, dt * speed); }
  cheer(): void { this.joy = 1.6; }
  /** `lead` is who it follows or looks at. */
  update(dt: number, lead: Vector3, friend: boolean, home: Spot | null, still: boolean): void {
    const p = this.group.position, d = Math.hypot(lead.x - p.x, lead.z - p.z), before = this.hop;
    this.mixer?.update(dt); this.joy = Math.max(0, this.joy - dt);
    if (still || (!friend && d < 8)) this.face(Math.atan2(lead.x - p.x, lead.z - p.z), dt, 5);
    else if (friend) { if (d > 45) { p.x = lead.x - 2; p.z = lead.z - 2; } else if (d > 3.6) this.go(lead.x, lead.z, Math.min(RUN * 1.08, 2 + (d - 3) * 3.4), dt); }
    else if (home) {
      if (this.goal) { if (this.go(this.goal.x, this.goal.z, 2.6, dt) < 0.3) { this.goal = null; this.wait = 1.5 + Math.random() * 4; } }
      else if ((this.wait -= dt) < 0) { const a = Math.random() * 6.283, r = Math.random() * 9, x = home.x + Math.cos(a) * r, z = home.z + Math.sin(a) * r; if (this.land.ground(x, z) > 0.6) this.goal = { x, z }; }
    }
    const moving = this.hop !== before || this.joy > 0; if (this.joy > 0) this.hop += dt * 9;
    // Hops end on the ground, so a stopped creature never hangs in the air.
    if (!moving && this.hop % Math.PI > 0.05) this.hop = Math.min(Math.ceil(this.hop / Math.PI) * Math.PI, this.hop + dt * 8);
    const up = calm.matches ? 0 : Math.abs(Math.sin(this.hop));
    p.y = this.land.ground(p.x, p.z); this.body.position.y = up * (0.35 + (this.joy > 0 ? 0.5 : 0)); const s = this.body.scale; s.y = s.x * (0.94 + up * 0.1);
  }
}
/** A board floating over a table: the level of the next duel, and stars once it is beaten. */
function banner(art: Assets, level: number, stars: number[], beaten: boolean): Sprite {
  const [c, g] = makeCanvas(256, 128); g.lineWidth = 8;
  roundRect(g, 10, 10, 236, 84, 30); g.fillStyle = beaten ? '#fffaf0' : '#ffd23f'; g.fill(); g.strokeStyle = INK; g.stroke();
  g.beginPath(); g.moveTo(108, 92); g.lineTo(128, 118); g.lineTo(148, 92); g.fill(); g.stroke(); g.fillRect(104, 84, 48, 10);
  if (beaten) stars.forEach((n, i) => { for (let k = 0; k < 3; k++) art.fit(g, k < n ? 'UI_Star_Full' : 'UI_Star_Empty', 24 + i * 72 + k * 21, 40, 23, 23); }); else label(g, `Level ${level}`, 128, 55, 46, INK, 'center', 0);
  const map = new CanvasTexture(c); map.colorSpace = SRGBColorSpace;
  const s = new Sprite(new SpriteMaterial({ map, transparent: true, depthWrite: false, fog: false })); s.scale.set(3.6, 1.8, 1); s.renderOrder = 12;
  return s;
}

interface Resident { spot: Spot; group: Group; built?: Built; state: 'far' | 'loading' | 'here'; hero?: Hero; critter?: Critter; chest?: { mixer: AnimationMixer; clips: AnimationClip[] }; sign?: Sprite; look: string }
export interface Hooks {
  /** What stands within reach changed. */ near(s: Spot | null): void; region(i: number): void; act(): void; map(): void; jumped?(): void;
  /** Several times a second, for the small map. */ tick(): void; lost(): void;
  /** Where the thumb rests and how far it is pushed, for drawing the stick. */ stick(at: { x: number; y: number; dx: number; dy: number } | null): void;
}

/** The open world. Shows the island, moves the player and tells the page what is close by. */
export class World3D {
  readonly canvas = document.createElement('canvas');
  readonly land = island();
  readonly at = V(); turn = 0; yaw = Math.PI;
  /** While set, the player stands still, for example during a game with a creature. */
  hold = false;
  near: Spot | null = null; zone = -1;
  private pipe: Pipeline; private camera = new PerspectiveCamera(52, 1, 0.5, 1500); private scene = new Scene(); private lib = new Library(); private fx: Effects; private light: Rig; private sky = new Sky(); private clouds = cloudBank(); private lights = aurora(); private garden: Garden; private fog: Fog; private lantern = new PointLight('#ffd9a0', 0, 34, 1.3);
  private lamps: Mesh[] = []; private solids: Solid[] = []; private people: Resident[] = []; private busy = false;
  private body = new Group(); private walker: Walker | null = null; private pal: Critter | null = null; private palId = '';
  private pitch = 0.32; private zoom = 13; private room = 13; private eye = V(); private look = V(); private held = 0; private speed = 0; private up = 0; private high = 0; private steps = 0; private bank = 0; private haze = new Color();
  private keys = new Set<string>(); private push = { x: 0, y: 0 }; private frame = 0; private last = 0; private ticked = 0; private kept = 0; private W = 1; private H = 1; private dirty = true;
  private resizer = new ResizeObserver(() => this.resize());

  constructor(private art: Assets, private profile: Profile, private hooks: Hooks) {
    this.canvas.className = 'stage'; this.canvas.tabIndex = -1;
    this.pipe = new Pipeline(this.canvas, 1);
    this.pipe.onTier = () => { this.pipe.size(this.W, this.H); this.light.resize(this.pipe.shadowSize); this.garden.dense = this.pipe.tier === 2 ? 1 : 0.55; };
    this.canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); if (!this.lib.dead) this.hooks.lost(); });
    this.fx = new Effects(this.scene, this.lib);
    this.light = rig(this.scene, 'Picnic', this.pipe.shadowSize, 58, V());
    this.garden = new Garden(this.scene, this.land, this.pipe.tier === 2 ? 1 : 0.55);
    this.scene.fog = this.fog = new Fog('#cfe9f2', 220, 1250); this.lantern.position.set(0, 7.5, 2.5);
    this.listen(); this.resizer.observe(this.canvas);
  }
  async open(): Promise<void> {
    const { land, scene } = this, w = this.profile.save.world;
    await this.lib.open();
    if (this.lib.dead) return;
    this.fx.open();
    const { group, heights } = terrain(land);
    scene.add(group, sea(heights), this.sky.mesh, this.body, farShores(), this.clouds.group, this.lights.mesh); this.body.add(this.lantern);
    const [x, z, turn] = w.at ?? [land.start.x, land.start.z, Math.PI];
    this.put(land.ground(x, z) > WADE ? x : land.start.x, land.ground(x, z) > WADE ? z : land.start.z, turn);
    for (const spot of land.spots) {
      const r: Resident = { spot, group: new Group(), state: 'far', look: '' }, { place } = land.regions[spot.region]; r.group.position.set(spot.x, spot.y, spot.z); r.group.rotation.y = spot.turn;
      if (spot.kind === 'landmark') r.built = landmark(place);
      if (spot.kind === 'stone') r.built = waystone();
      if (spot.kind === 'shop') r.built = stall('#d6402f', '#fff6e2');
      if (spot.kind === 'forge') r.built = stall('#7440b8', '#ffd23f');
      if (spot.kind === 'duel') r.built = duelTable(TINT[land.regions[spot.region].land]);
      if (r.built) { r.group.add(r.built.group); if (spot.kind !== 'stone') this.lamps.push(...r.built.lamps); this.block(spot, r.built.solids); }
      r.group.visible = false; scene.add(r.group); this.people.push(r);
    }
    await this.dressUp();
    if (this.lib.dead) return;
    this.resize(); this.follow(1); this.run();
  }
  private block(s: Spot, solids: Solid[]): void { const c = Math.cos(s.turn), n = Math.sin(s.turn); for (const o of solids) this.solids.push({ x: s.x + o.x * c + o.z * n, z: s.z - o.x * n + o.z * c, r: o.r }); }
  /** The player looks like the hero of the current deck. */
  private async dressUp(): Promise<void> {
    const file = this.lib.index?.leaders[this.profile.deck.leader]?.file, frame = new Group(), p = await this.lib.place(frame, file);
    this.body.add(frame);
    if (p) { this.walker = new Walker(p.object, frame, p.file); const k = clamp(this.walker.height * SCALE, 2, 4.2) / this.walker.height; const outer = new Group(); outer.scale.setScalar(k); this.body.add(outer); outer.add(frame); return; }
    // Without models the hero is a standing picture.
    const [c, g] = makeCanvas(256, 256); this.art.fit(g, this.profile.leaderById.get(this.profile.deck.leader)!.art, 0, 0, 256, 256);
    const map = new CanvasTexture(c); map.colorSpace = SRGBColorSpace; const s = new Sprite(new SpriteMaterial({ map, transparent: true, alphaTest: 0.2 })); s.scale.setScalar(3.6); s.position.y = 1.8; frame.add(s);
  }

  // ---- places ----
  /** Puts the player somewhere, looking in a direction. */
  put(x: number, z: number, turn: number): void { this.at.set(x, this.land.ground(x, z), z); this.turn = turn; this.yaw = turn + Math.PI; this.up = this.high = this.speed = 0; this.look.copy(this.at).add(V(0, 2.7, 0)); this.garden.tend(x, z); this.follow(1); this.dirty = true; if (this.pal) this.pal.group.position.set(x - 2.5, this.at.y, z + 1); }
  /** Beside a waystone or table, facing it. */
  visit(s: Spot): void { const a = s.kind === 'duel' ? s.turn : s.turn + 0.6, d = s.kind === 'duel' ? 5.4 : 5; this.put(s.x + Math.sin(a) * d, s.z + Math.cos(a) * d, a + Math.PI); }
  /** Looks again at what the save says about everyone nearby. */
  refresh(): void { for (const r of this.people) if (r.state === 'here') this.update(r); this.dirty = true; }
  private want(r: Resident): string {
    const { spot } = r, p = this.profile, w = p.save.world;
    if (spot.kind === 'duel') { const f = foeAt(p.data, spot); return f ? `${f[0].leader} ${f.map((q) => p.stars(q)).join('')}` : ''; }
    if (spot.kind === 'wild') { const [moved, back] = w.homes[spot.id] ?? [0, 0]; return w.clock < back ? '' : wildAt(p.data, spot, moved).id; }
    if (spot.kind === 'chest') return String(w.chests.includes(spot.id));
    return spot.kind === 'stone' ? String(w.stones.includes(spot.id)) : 'here';
  }
  private async load(r: Resident): Promise<void> {
    const { spot, group } = r, { land, lib } = this, { index } = lib; r.state = 'loading';
    if (spot.kind === 'duel') {
      const foe = foeAt(this.profile.data, spot), seat = foe && index?.leaders[foe[0].leader], stool = new Group(); stool.scale.setScalar(SCALE); stool.position.z = -3.15;
      if (foe && seat) {
        const [person] = await Promise.all([lib.place(stool, seat.file, (o) => o.position.set(0, seat.y, seat.x)), seat.chair ? lib.place(stool, index!.arenas[land.regions[spot.region].place]?.[2], (o) => o.position.set(0, seat.chairY, seat.chairX)) : null]);
        if (person) r.hero = new Hero(person.object, person.model.clips, person.file);
      } else if (foe) { const [c, g] = makeCanvas(256, 256); this.art.fit(g, this.profile.leaderById.get(foe[0].leader)!.art, 0, 0, 256, 256); const map = new CanvasTexture(c); map.colorSpace = SRGBColorSpace; const s = new Sprite(new SpriteMaterial({ map, alphaTest: 0.2 })); s.scale.setScalar(3 / SCALE); s.position.y = 2.6 / SCALE; stool.add(s); }
      group.add(stool);
    }
    if (spot.kind === 'chest') {
      const p = await lib.place(group, 'p_chest');
      if (p) { const { box } = p.model, k = 1.9 / (box.max.x - box.min.x); p.object.scale.multiplyScalar(k); p.object.position.set(-((box.min.x + box.max.x) / 2) * k, -box.min.y * k, -((box.min.z + box.max.z) / 2) * k); r.chest = { mixer: new AnimationMixer(p.object), clips: p.model.clips }; } else group.add(plainChest().group);
      group.scale.setScalar(1.25); this.block(spot, [{ x: 0, z: 0, r: 0.9 }]);
    }
    if (spot.kind === 'shop' || spot.kind === 'forge') {
      const p = await lib.place(group, spot.kind === 'shop' ? 'p_gemchest' : 'p_forge');
      if (p) { const { box } = p.model, size = box.getSize(V()), k = (spot.kind === 'shop' ? 1.7 : 3) / Math.max(size.x, size.y, size.z); p.object.scale.multiplyScalar(k); p.object.position.set(-((box.min.x + box.max.x) / 2) * k, 1.82 - box.min.y * k, 1.6 - ((box.min.z + box.max.z) / 2) * k); const idle = p.model.clips.find((c) => c.name === 'idle'); if (idle) { const m = new AnimationMixer(p.object); m.clipAction(idle).play(); r.chest = { mixer: m, clips: [] }; } }
    }
    if (lib.dead) return;
    r.state = 'here'; r.look = '?'; this.update(r); this.dirty = true;
  }
  private async creature(card: CardDef): Promise<Critter> {
    const p = await this.lib.place(new Group(), this.lib.index?.cards[card.id]);
    return new Critter(card, p?.object ?? null, p?.model.clips ?? [], p ? Math.max(0.5, p.model.box.max.y) : 1, this.art, this.land);
  }
  private update(r: Resident): void {
    const want = this.want(r), p = this.profile, { spot, group } = r;
    if (want === r.look) return;
    const first = r.look === '?'; r.look = want;
    if (spot.kind === 'duel') {
      const foe = foeAt(p.data, spot); if (!foe) return;
      if (r.sign) { r.sign.removeFromParent(); r.sign.material.map?.dispose(); r.sign.material.dispose(); }
      const q = offer(p, foe); r.sign = banner(this.art, q.level, foe.map((x) => p.stars(x)), foe.every((x) => p.stars(x) > 0)); r.sign.position.set(0, 7.2, -2.4); group.add(r.sign);
    }
    if (spot.kind === 'stone') { const on = want === 'true'; for (const l of r.built!.lamps) l.visible = on; }
    if (spot.kind === 'chest' && r.chest) {
      const open = r.chest.clips.find((c) => c.name === 'open');
      if (want === 'true' && open) { r.chest.mixer.stopAllAction(); const a = r.chest.mixer.clipAction(open).setLoop(LoopOnce, 1); a.clampWhenFinished = true; a.play(); a.time = first || calm.matches ? open.duration - 0.01 : 1.4; r.chest.mixer.update(0); }
    }
    if (spot.kind === 'wild') {
      const old = r.critter; r.critter = undefined;
      if (old) { old.group.removeFromParent(); }
      if (want) void this.creature(p.cardById.get(want)!).then((c) => { if (this.lib.dead || r.look !== want) return; c.group.position.set(spot.x, spot.y, spot.z); this.scene.add(c.group); r.critter = c; });
    }
  }
  critterAt(s: Spot): Critter | undefined { return this.people.find((r) => r.spot === s)?.critter; }
  /** Sparks where something good happened. */
  celebrate(s: Spot | null, color = '#ffd23f'): void {
    const c = s && this.critterAt(s), at = c ? c.group.position.clone().add(V(0, 1.6, 0)) : s ? V(s.x, s.y + (s.kind === 'stone' ? 5 : 1.4), s.z) : this.at.clone().add(V(0, 2, 0));
    this.fx.spray(at, { pic: 'flare', n: 18, colors: [color, '#ffffff'], speed: 5, up: 8, size: 0.6, life: 0.9, fall: 12 }); this.fx.light(at, color, 2.5, 0.6); this.fx.stamp(at, 'glow', color, 2, 7, 0.6, { alpha: 0.7 });
    if (this.walker) this.walker.cheer = 1.5; c?.cheer(); this.dirty = true;
  }

  // ---- input ----
  private free = (e: KeyboardEvent): boolean => { const t = e.target as HTMLElement; return !document.querySelector('dialog[open]') && !/^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName ?? ''); };
  private down = (e: KeyboardEvent): void => {
    if (!this.free(e) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target instanceof HTMLButtonElement && (e.code === 'Space' || e.code === 'Enter')) return; // the button takes it
    if (/^(Arrow|Space)/.test(e.code)) e.preventDefault();
    if (e.repeat) return;
    this.keys.add(e.code);
    if (e.code === 'KeyE' || e.code === 'Enter' || (e.code === 'Space' && this.hold)) this.hooks.act(); else if (e.code === 'Space') this.jump();
    if (e.code === 'KeyM') this.hooks.map();
  };
  private raise = (e: KeyboardEvent): void => { this.keys.delete(e.code); };
  private drop = (): void => { this.keys.clear(); this.push.x = this.push.y = 0; };
  jump(): void { if (this.hold || this.high > 0.05) return; this.up = JUMP; this.high = 0.06; sfx('jump'); this.hooks.jumped?.(); }
  private listen(): void {
    window.addEventListener('keydown', this.down); window.addEventListener('keyup', this.raise); window.addEventListener('blur', this.drop);
    const { canvas } = this; let stick: { id: number; x: number; y: number } | null = null; const drags = new Map<number, { x: number; y: number }>();
    canvas.addEventListener('pointerdown', (e) => {
      (document.activeElement as HTMLElement | null)?.blur?.(); canvas.setPointerCapture(e.pointerId);
      const box = canvas.getBoundingClientRect(), x = e.clientX - box.x, y = e.clientY - box.y;
      if (e.pointerType !== 'mouse' && !stick && x < box.width * 0.45) { stick = { id: e.pointerId, x, y }; this.hooks.stick({ x, y, dx: 0, dy: 0 }); } else drags.set(e.pointerId, { x: e.clientX, y: e.clientY });
    });
    canvas.addEventListener('pointermove', (e) => {
      if (stick?.id === e.pointerId) {
        const box = canvas.getBoundingClientRect(); let dx = e.clientX - box.x - stick.x, dy = e.clientY - box.y - stick.y; const d = Math.hypot(dx, dy), max = 52; if (d > max) { dx *= max / d; dy *= max / d; }
        this.push.x = dx / max; this.push.y = -dy / max; this.hooks.stick({ x: stick.x, y: stick.y, dx, dy }); return;
      }
      const p = drags.get(e.pointerId); if (!p) return;
      this.swing((p.x - e.clientX) * 0.006, (e.clientY - p.y) * 0.0045); p.x = e.clientX; p.y = e.clientY;
    });
    const end = (e: PointerEvent): void => { if (stick?.id === e.pointerId) { stick = null; this.push.x = this.push.y = 0; this.hooks.stick(null); } drags.delete(e.pointerId); };
    canvas.addEventListener('pointerup', end); canvas.addEventListener('pointercancel', end);
    canvas.addEventListener('wheel', (e) => { e.preventDefault(); this.zoom = clamp(this.zoom * Math.exp(clamp(e.deltaY * (e.deltaMode ? 30 : 1), -60, 60) * 0.003), 6, 28); this.dirty = true; }, { passive: false });
  }
  /** Turns the view. */
  swing(side: number, up: number): void { this.yaw += side; this.pitch = clamp(this.pitch + up, 0.02, 1.25); this.held = 1.6; this.dirty = true; }
  private wish(): { x: number; y: number; run: boolean } {
    const k = (...c: string[]): number => (c.some((n) => this.keys.has(n)) ? 1 : 0), x = k('KeyD', 'ArrowRight') - k('KeyA', 'ArrowLeft') + this.push.x, y = k('KeyW', 'ArrowUp') - k('KeyS', 'ArrowDown') + this.push.y, d = Math.hypot(x, y);
    return { x: d > 1 ? x / d : x, y: d > 1 ? y / d : y, run: k('ShiftLeft', 'ShiftRight') > 0 || Math.hypot(this.push.x, this.push.y) > 0.92 };
  }

  // ---- moving ----
  private stand(x: number, z: number): boolean {
    const to = this.land.ground(x, z), now = this.land.ground(this.at.x, this.at.z), d = Math.hypot(x - this.at.x, z - this.at.z);
    if (Math.abs(x) > HALF - 8 || Math.abs(z) > HALF - 8 || (to < WADE && to < now)) return false;
    return (to - now) / Math.max(d, 1e-4) <= CLIMB || this.at.y >= to;
  }
  private move(dt: number): void {
    const { at, land } = this, w = this.hold ? { x: 0, y: 0, run: false } : this.wish(), want = Math.hypot(w.x, w.y), turnCam = (this.keys.has('KeyR') ? 1 : 0) - (this.keys.has('KeyQ') ? 1 : 0);
    if (turnCam) this.swing(-turnCam * dt * 2.2, 0);
    const wade = smooth(0.1, -0.8, land.ground(at.x, at.z)), top = (w.run ? RUN : WALK) * (1 - 0.45 * wade) * want; let turning = 0;
    this.speed = damp(this.speed, top, want ? 9 : 14, dt);
    if (want > 0.05) {
      const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw), dx = fx * w.y - fz * w.x, dz = fz * w.y + fx * w.x, to = Math.atan2(dx, dz), d = Math.atan2(Math.sin(to - this.turn), Math.cos(to - this.turn));
      this.turn += d * Math.min(1, dt * 11); turning = clamp(d * 1.6, -1, 1);
      // The view swings in behind by itself when nobody is turning it.
      if (this.held <= 0) this.yaw -= w.x * dt * 1.15;
    }
    this.held = Math.max(0, this.held - dt);
    if (this.speed > 0.05) {
      const step = this.speed * dt, dx = Math.sin(this.turn) * step, dz = Math.cos(this.turn) * step;
      let x = at.x, z = at.z;
      if (this.stand(x + dx, z + dz)) { x += dx; z += dz; } else if (this.stand(x + dx, z)) x += dx; else if (this.stand(x, z + dz)) z += dz; else this.speed *= 0.5;
      for (const s of [...this.solids, ...this.garden.solids(x, z)]) { const ox = x - s.x, oz = z - s.z, d = Math.hypot(ox, oz), r = s.r + 0.6; if (d < r && d > 1e-3 && at.y < land.ground(s.x, s.z) + 3.2) { x = s.x + (ox / d) * r; z = s.z + (oz / d) * r; } }
      if (this.stand(x, z)) { at.x = x; at.z = z; }
      this.garden.tend(at.x, at.z);
    }
    const floor = land.ground(at.x, at.z);
    if (this.high > 0) {
      at.y += this.up * dt; this.up -= FALL * dt; this.high = Math.max(0, at.y - floor);
      if (at.y <= floor) { at.y = floor; this.high = this.up = 0; sfx('step'); this.dust(8); }
    } else if (at.y - floor > 0.7) { this.high = at.y - floor; this.up = 0; } else at.y = damp(at.y, floor, 26, dt);
    if (!this.high && this.speed > 4) { this.steps += this.speed * dt; if (this.steps > (w.run ? 5.2 : 4)) { this.steps = 0; sfx('step'); if (w.run) this.dust(2); } }
    this.bank = damp(this.bank, turning, 8, dt);
    this.body.position.copy(at); this.body.rotation.y = this.turn;
    this.walker?.update(dt, this.speed / 3.6, this.high, this.bank);
  }
  private dust(n: number): void {
    const wet = this.at.y < 0.1, road = new Color(this.land.regions[Math.max(0, this.zone)].road);
    this.fx.spray(this.at.clone().add(V(0, 0.2, 0)), { pic: 'glow', n, color: wet ? '#d8f6ff' : `#${road.getHexString()}`, speed: 1.6, up: wet ? 3 : 1.2, size: wet ? 0.35 : 1, to: 1.7, life: 0.5, fall: wet ? 10 : 0, glow: 0, alpha: wet ? 0.5 : 0.35 });
  }
  /** Camera behind the player, above the ground. `k` 1 jumps there at once. */
  private follow(k: number): void {
    const { look, at, land } = this, head = V(at.x, at.y + 2.7, at.z); look.lerp(head, k);
    // Nothing big may stand between the player and the camera: it moves in front of it.
    const sx = Math.sin(this.yaw), sz = Math.cos(this.yaw), level = Math.cos(this.pitch); let free = this.zoom;
    for (const s of this.solids) {
      if (s.r < 1.15) continue;
      const ox = s.x - look.x, oz = s.z - look.z, along = ox * sx + oz * sz, side = Math.abs(ox * sz - oz * sx), wide = s.r + 0.5;
      if (along > 0 && side < wide && along < this.zoom * level + wide) free = Math.min(free, Math.max(4, (along - Math.sqrt(wide * wide - side * side)) / level));
    }
    this.room = k === 1 ? free : free < this.room ? lerp(this.room, free, Math.min(1, k * 1.5)) : lerp(this.room, free, k * 0.25);
    const flat = level * this.room, dir = V(sx * flat, Math.sin(this.pitch) * this.room, sz * flat); let lift = 0;
    for (const t of [0.35, 0.6, 0.8, 1]) { const x = look.x + dir.x * t, z = look.z + dir.z * t; lift = Math.max(lift, (Math.max(land.ground(x, z), 0) + 1 - (look.y + dir.y * t)) / t); }
    this.eye.copy(look).add(dir); this.eye.y += Math.max(0, lift);
    this.camera.position.copy(this.eye); this.camera.lookAt(look); this.camera.updateMatrixWorld();
  }

  // ---- every frame ----
  private resize(): void {
    const { clientWidth: w, clientHeight: h } = this.canvas; if (!w || !h) return;
    if (w !== this.W || h !== this.H) { this.W = w; this.H = h; this.pipe.size(w, h); }
    this.camera.aspect = w / h; this.camera.fov = w > h ? 52 : 64; this.camera.updateProjectionMatrix(); this.dirty = true; this.run();
  }
  private run(): void { if (!this.frame && !this.lib.dead) this.frame = requestAnimationFrame(this.tick); }
  private tick = (now: number): void => {
    this.frame = 0; if (this.lib.dead) return; this.run();
    if (!this.canvas.isConnected) return;
    const dt = Math.min(0.05, (now - this.last) / 1000);
    // Everything waits while a dialog is open.
    if (document.querySelector('dialog[open]')) { this.last = now; if (this.keys.size) this.drop(); if (!this.dirty) return; this.dirty = false; this.pipe.render(this.scene, this.camera, null, 0.16); return; }
    this.last = now; this.dirty = false; this.step(dt); this.pipe.render(this.scene, this.camera, null, 0.16);
  };
  private step(dt: number): void {
    const { at, land } = this, w = this.profile.save.world;
    w.clock += dt; if (!calm.matches) TIME.value += dt;
    this.move(dt); this.follow(calm.matches ? 1 : 1 - Math.exp(-dt * 13)); this.live(dt); this.shine(dt); this.fx.update(dt);
    if ((this.ticked += dt) < 0.12) return;
    this.ticked = 0; w.at = [Math.round(at.x * 10) / 10, Math.round(at.z * 10) / 10, Math.round(this.turn * 100) / 100];
    if ((this.kept += 0.12) > 10) { this.kept = 0; this.profile.persist(); }
    const zone = land.at(at.x, at.z); if (zone !== this.zone) { this.zone = zone; this.hooks.region(zone); }
    this.sense(); this.hooks.tick();
  }
  /** Finds the closest thing to use. */
  private sense(): void {
    let best: Spot | null = null, room = Infinity;
    for (const r of this.people) {
      if (r.state !== 'here' || r.spot.kind === 'landmark' || (r.spot.kind === 'wild' && !r.critter) || (r.spot.kind === 'chest' && r.look === 'true')) continue;
      const p = r.critter?.group.position ?? r.spot, d = Math.hypot(p.x - this.at.x, p.z - this.at.z), reach = { duel: 6.2, stone: 6, shop: 6, forge: 6, chest: 3.6, wild: 4.6, landmark: 0 }[r.spot.kind];
      if (d < reach && d < room) { room = d; best = r.spot; }
    }
    if (best !== this.near) { this.near = best; this.hooks.near(best); }
  }
  private live(dt: number): void {
    const { at } = this, w = this.profile.save.world; let next: Resident | null = null, soon = FETCH;
    for (const r of this.people) {
      const p = r.critter?.group.position ?? r.spot, d = Math.hypot(p.x - at.x, p.z - at.z), far = r.spot.kind === 'landmark' ? 1300 : r.spot.kind === 'chest' ? 120 : SHOW;
      r.group.visible = d < far; if (r.critter) r.critter.group.visible = d < 130;
      if (r.state === 'far') { if (d < soon) { soon = d; next = r; } continue; }
      if (r.state !== 'here') continue;
      if (d < SHOW && this.ticked === 0) this.update(r);
      if (calm.matches && d > 30) continue;
      if (d < 80) { r.hero?.update(dt); r.chest?.mixer.update(dt); }
      if (r.built?.spin && d < 400) r.built.spin.rotation.z += dt * 0.5;
      if (r.critter && d < 130) r.critter.update(dt, at, false, r.spot, this.hold && this.near === r.spot);
      if (r.sign) r.sign.position.y = 7.2 + (calm.matches ? 0 : Math.sin(TIME.value * 2 + r.spot.x) * 0.15);
      // Closed chests glint now and then, so a careful eye finds them.
      if (r.spot.kind === 'chest' && r.look === 'false' && d < 70 && Math.random() < dt * 0.9) this.fx.spray(V(r.spot.x, r.spot.y + 1.2, r.spot.z), { pic: 'flare', n: 2, color: '#ffe38a', speed: 1, up: 2, size: 0.7, life: 0.9, fall: 0, jitter: 0.8 });
    }
    // One at a time, nearest first, so walking stays smooth.
    if (next && !this.busy) { this.busy = true; void this.load(next).finally(() => { this.busy = false; }); }
    if ((w.pal ?? '') !== this.palId) {
      const id = (this.palId = w.pal ?? ''), card = this.profile.cardById.get(id), old = this.pal; this.pal = null; old?.group.removeFromParent();
      if (card) void this.creature(card).then((c) => { if (this.lib.dead || this.palId !== id) return; c.group.position.set(this.at.x - 2.5, this.at.y, this.at.z + 1.5); this.scene.add(c.group); this.pal = c; });
    }
    this.pal?.update(dt, at, true, null, false);
    if (calm.matches) return;
    this.clouds.drift(dt);
    // Green wisps rise from the marsh around the player.
    if (this.land.regions[Math.max(0, this.zone)].place === 'DarkForest' && Math.random() < dt * 5) {
      const a = Math.random() * 6.283, d = 12 + Math.random() * 45, x = at.x + Math.cos(a) * d, z = at.z + Math.sin(a) * d, y = this.land.ground(x, z);
      if (y < 7 && Math.abs(x) < HALF - 9 && Math.abs(z) < HALF - 9) this.fx.spray(V(x, Math.max(0, y) + 0.8, z), { pic: 'glow', n: 2, colors: WISP, speed: 0.5, up: 2.2, size: 2.4, to: 1.8, life: 2.6, fall: -0.6, glow: 0.2, alpha: 0.42, jitter: 1 });
    }
  }
  private shine(dt: number): void {
    const { sky, light, fog, at } = this, region = this.land.regions[Math.max(0, this.zone)], dark = region.place === 'DarkForest' ? 1 : 0;
    sky.set(this.profile.save.world.clock);
    // The air takes some of the colour of the place, less at night.
    const air = new Color(region.haze).multiplyScalar(1 - 0.85 * sky.night).lerp(sky.low, 0.35 + 0.6 * Math.max(sky.night, sky.warm)); if (!this.haze.r) this.haze.copy(air); else this.haze.lerp(air, 1 - Math.exp(-dt * 0.9));
    this.clouds.tint(sky.warm, sky.night); this.lights.show(clamp((sky.night - 0.5) * 2, 0, 1));
    fog.color.copy(this.haze); sky.low.copy(this.haze); if (dark) sky.top.lerp(this.haze, 0.35); fog.near = damp(fog.near, dark ? 60 : 220, 0.8, dt); fog.far = damp(fog.far, dark ? 620 : 1250, 0.8, dt);
    light.key.color.copy(sky.sun); light.key.intensity = sky.power * (dark ? 0.8 : 1); light.hemi.intensity = sky.fill; light.hemi.color.copy(sky.top).lerp(new Color('#ffffff'), 0.72); light.hemi.groundColor.set(region.low).lerp(new Color('#ffffff'), 0.45).multiplyScalar(0.72);
    // Shadows sharpen around the player; steps keep their edges from crawling.
    const x = Math.round(at.x / 4) * 4, z = Math.round(at.z / 4) * 4; light.key.target.position.set(x, at.y, z); light.key.position.set(x, at.y, z).addScaledVector(sky.dir, 130); light.key.target.updateMatrixWorld();
    for (const l of this.lamps) (l.material as MeshLambertMaterial).emissiveIntensity = 0.35 + sky.night * 1.9;
    this.pipe.shine = sky.night > 0.02 || this.fx.active;
    this.lantern.intensity = sky.night * 17; sky.mesh.position.set(this.camera.position.x, 0, this.camera.position.z);
  }
  destroy(): void {
    if (this.lib.dead) return;
    cancelAnimationFrame(this.frame); this.resizer.disconnect(); this.lib.dispose(); this.profile.persist();
    window.removeEventListener('keydown', this.down); window.removeEventListener('keyup', this.raise); window.removeEventListener('blur', this.drop);
    dispose(this.scene); this.pipe.dispose(); this.canvas.remove();
  }
}
