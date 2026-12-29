import {
  AdditiveBlending, BufferAttribute, BufferGeometry, Color, CustomBlending, DoubleSide, DynamicDrawUsage, Group, InstancedBufferAttribute, InstancedBufferGeometry, LinearFilter, Mesh, MeshBasicMaterial, OneFactor, OneMinusSrcAlphaFactor,
  PlaneGeometry, PointLight, Points, ShaderMaterial, SRGBColorSpace, TextureLoader, Vector3, type Object3D, type Texture,
} from 'three';
import type { Land } from '../engine/types';
import { calm, GROUND, paint, type Library } from './kit3d';
import { HALF_HEIGHT, TIME } from './look';

/** Pictures in fx.webp, in the order tools/import_models.py packs them. */
const PIC = { smoke: 0, rays: 1, cross: 2, blob: 3, spikes: 4, burst: 5, sparks: 6, flare: 7, whirl: 8, swirl: 9, spiral: 10, ring: 11, glow: 12, bubbles: 13, flames: 14, candy: 15 };
type Pic = keyof typeof PIC;
const FOUR = new Set<Pic>(['sparks', 'bubbles', 'flames', 'candy']); // these hold four small pictures
interface Bit {
  p: Vector3; v: Vector3; life: number; age: number; from: number; to: number; tall: number; rot: number; spin: number; fall: number; drag: number;
  color: Color; fade: number; glow: number; pic: number; quarter: number; flat: number; alpha: number;
}
export interface Spray { pic?: Pic; n?: number; color?: string; colors?: string[]; speed?: number; up?: number; spread?: number; size?: number; to?: number; tall?: number; life?: number; fall?: number; drag?: number; spin?: number; glow?: number; flat?: boolean; alpha?: number; bright?: number; dir?: Vector3; jitter?: number }
const MAX = 420, rnd = (a = 1, b?: number): number => (b === undefined ? Math.random() * a : a + Math.random() * (b - a));

/** All sparks, smoke, rings and flashes of a scene in one draw call. */
export class Effects {
  readonly group = new Group();
  private bits: Bit[] = []; private later: { at: number; run: () => void }[] = []; private now = 0;
  private geo = new InstancedBufferGeometry(); private mesh: Mesh;
  private spot = new InstancedBufferAttribute(new Float32Array(MAX * 4), 4); private shape = new InstancedBufferAttribute(new Float32Array(MAX * 4), 4); private tint = new InstancedBufferAttribute(new Float32Array(MAX * 4), 4); private look = new InstancedBufferAttribute(new Float32Array(MAX * 2), 2);
  private flash = new PointLight('#ffffff', 0, 46, 1.4); private flashAge = 1; private flashPower = 0; private flashLife = 0.3;
  private ribbons: Ribbon[] = [];

  constructor(scene: Object3D, private lib: Library | null = null) {
    const quad = new PlaneGeometry(1, 1); this.geo.index = quad.index; this.geo.attributes.position = quad.attributes.position; this.geo.attributes.uv = quad.attributes.uv;
    for (const [name, a] of Object.entries({ spot: this.spot, shape: this.shape, tint: this.tint, look: this.look })) { a.setUsage(DynamicDrawUsage); this.geo.setAttribute(name, a); }
    this.geo.instanceCount = 0;
    const material = new ShaderMaterial({
      uniforms: { map: { value: null } }, transparent: true, depthWrite: false, blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor, side: DoubleSide,
      vertexShader: `attribute vec4 spot, shape, tint; attribute vec2 look; varying vec2 vUv; varying vec4 vTint; varying float vGlow;
        void main(){ vec2 q = position.xy * vec2(shape.x, shape.x * shape.y); float s = sin(shape.z), c = cos(shape.z); q = vec2(c * q.x - s * q.y, s * q.x + c * q.y);
          vec4 at = shape.w > .5 ? viewMatrix * vec4(spot.xyz + vec3(q.y, 0., q.x), 1.) : viewMatrix * vec4(spot.xyz, 1.) + vec4(q, 0., 0.);
          float cell = floor(look.x), part = fract(look.x) * 8.; vec2 u = vec2(uv.x, 1. - uv.y);
          if (part > .5) { float k = floor(part - .5); u = (u + vec2(mod(k, 2.), floor(k / 2.))) * .5; }
          vUv = (vec2(mod(cell, 4.), floor(cell / 4.)) + .016 + u * .968) * .25; vTint = tint; vGlow = spot.w; gl_Position = projectionMatrix * at; }`,
      fragmentShader: `uniform sampler2D map; varying vec2 vUv; varying vec4 vTint; varying float vGlow;
        void main(){ vec4 t = texture2D(map, vUv); float a = t.a * vTint.a; if (a < .003) discard; gl_FragColor = vec4(t.rgb * vTint.rgb * a, a * (1. - vGlow)); }`,
    });
    this.mesh = new Mesh(this.geo, material); this.mesh.frustumCulled = false; this.mesh.renderOrder = 20;
    this.group.add(this.mesh, this.flash); scene.add(this.group);
  }
  /** Loads the pictures; copies without models get plain shapes. */
  open(): void {
    const map: Texture = this.lib?.index ? new TextureLoader().load(`${import.meta.env.BASE_URL}models/fx.webp`, undefined, undefined, () => { (this.mesh.material as ShaderMaterial).uniforms.map.value = simple(); }) : simple();
    map.colorSpace = SRGBColorSpace; map.flipY = false; map.generateMipmaps = false; map.minFilter = LinearFilter; // smaller copies would blend neighbouring pictures
    (this.mesh.material as ShaderMaterial).uniforms.map.value = map;
  }
  get active(): boolean { return this.bits.length > 0 || this.later.length > 0 || this.ribbons.length > 0 || this.flashPower > 0; }
  after(seconds: number, run: () => void): void { this.later.push({ at: this.now + seconds, run }); }

  spray(at: Vector3, o: Spray): void {
    const pic = o.pic ?? 'sparks', n = calm.matches ? Math.min(1, o.n ?? 8) : (o.n ?? 8), bright = o.bright ?? 1;
    for (let i = 0; i < n && this.bits.length < MAX; i++) {
      const turn = rnd(Math.PI * 2), out = (o.speed ?? 8) * rnd(0.45, 1.1), j = o.jitter ?? 0, v = new Vector3(Math.cos(turn) * out * (o.spread ?? 1), (o.up ?? 5) * rnd(0.4, 1.15), Math.sin(turn) * out * (o.spread ?? 1));
      if (o.dir) v.addScaledVector(o.dir, rnd(0.6, 1.2));
      const size = (o.size ?? 1) * rnd(0.75, 1.25), color = new Color(o.colors ? o.colors[Math.floor(rnd(o.colors.length))] : (o.color ?? '#ffffff')).multiplyScalar(bright);
      this.bits.push({ p: at.clone().add(new Vector3(rnd(-j, j), rnd(-j, j) * 0.4, rnd(-j, j))), v, life: (o.life ?? 0.6) * rnd(0.75, 1.2), age: 0, from: size, to: size * (o.to ?? 0.3), tall: o.tall ?? 1, rot: o.flat || o.tall ? 0 : rnd(Math.PI * 2), spin: rnd(-1, 1) * (o.spin ?? 3), fall: o.fall ?? 16, drag: o.drag ?? 1.5,
        color, fade: 0, glow: o.glow ?? 1, pic: PIC[pic], quarter: FOUR.has(pic) ? 1 + Math.floor(rnd(4)) : 0, flat: o.flat ? 1 : 0, alpha: o.alpha ?? 1 });
    }
  }
  /** One picture that stays in place and grows or shrinks. */
  stamp(at: Vector3, pic: Pic, color: string, from: number, to: number, life: number, o: Partial<Spray> = {}): void { this.spray(at, { pic, n: 1, color, speed: 0, up: 0, fall: 0, spin: 0, size: from, to: to / from, life, ...o }); }
  light(at: Vector3, color: string, power: number, life = 0.3): void { if (calm.matches) return; this.flash.position.copy(at); this.flash.color.set(color); this.flashPower = power * 60; this.flashLife = life; this.flashAge = 0; }

  // ---- what happens in a duel ----
  /** A creature or building comes into play: light rises from the landscape and its own ground is thrown up. */
  summon(at: Vector3, color: string, land: Land | null, big: number): void {
    const g = at.clone().setY(GROUND + 0.4), mid = at.clone().setY(GROUND + 3);
    this.stamp(g, 'ring', color, 1.5, 13 * big, 0.55, { flat: true, bright: 2 }); this.stamp(g, 'spiral', color, 7 * big, 9 * big, 0.7, { flat: true, spin: 5, alpha: 0.8 });
    this.stamp(at.clone().setY(GROUND + 7), 'glow', color, 7 * big, 2, 0.5, { tall: 3.2, bright: 1.7 }); this.stamp(mid, 'rays', '#ffffff', 3, 11 * big, 0.3, { bright: 1.5 });
    this.spray(g, { pic: 'sparks', n: 12, color, speed: 6, up: 13, size: 1.3, life: 0.8, bright: 2, jitter: 2 }); this.light(mid, color, 2.4, 0.5);
    this.ground(g, land, 1.1 * big, 9);
  }
  /** Dust, water, cotton or sand, whatever the landscape is made of. */
  ground(at: Vector3, land: Land | null, size = 1, n = 6): void {
    const puff = (color: string, k = 1) => this.spray(at, { pic: 'smoke', n, color, speed: 9 * size, up: 2.4, size: 1.8 * size * k, to: 1.9, life: 0.62, fall: 0, drag: 4.5, glow: 0, alpha: 0.72, spin: 1.5 });
    if (land === 'Plains') { puff('#a9d4ee', 0.7); this.spray(at, { pic: 'bubbles', n, colors: ['#8fe0ff', '#d9f6ff'], speed: 6, up: 9, size: 0.9 * size, fall: 20, life: 0.7, glow: 0.3 }); }
    else if (land === 'Corn') { puff('#e9dc8a', 0.75); this.spray(at, { pic: 'blob', n: n + 4, colors: ['#ffd83d', '#c9e052', '#fff3a0'], speed: 7, up: 11, size: 0.42 * size, fall: 26, life: 0.8, glow: 0, spin: 9 }); }
    else if (land === 'Swamp') { puff('#6f8f6c', 0.8); this.spray(at, { pic: 'bubbles', n, colors: ['#9be36a', '#5fbf7a'], speed: 3.4, up: 6, size: 1.05 * size, fall: -2, drag: 2, life: 1, glow: 0.2 }); }
    else if (land === 'Cotton') { puff('#ffe9f3', 0.95); this.spray(at, { pic: 'blob', n: n + 2, colors: ['#ffffff', '#ffd3e6'], speed: 6, up: 7, size: 0.7 * size, fall: 5, drag: 3, life: 1, glow: 0, spin: 4 }); }
    else if (land === 'Sand') { puff('#eac493', 1.15); this.spray(at, { pic: 'blob', n: n + 5, colors: ['#e2a86a', '#f4d6a5'], speed: 9, up: 8, size: 0.28 * size, fall: 24, life: 0.6, glow: 0 }); }
    else puff('#e8dfd2');
  }
  /** A blow lands. `power` runs from 0.6 to 2. */
  impact(at: Vector3, color: string, power: number, crit: boolean): void {
    this.stamp(at, 'spikes', crit ? '#ffcf33' : '#ffffff', 2.4 * power, 6.4 * power, 0.17, { glow: 0, spin: 2 }); this.stamp(at, 'burst', color, 2 * power, 8.5 * power, 0.26, { bright: 1.5, alpha: 0.75, spin: 1 });
    this.stamp(at, 'whirl', '#ffffff', 3 * power, 11 * power, 0.32, { alpha: 0.55, spin: 5 }); this.stamp(at.clone().setY(GROUND + 0.45), 'ring', color, 3, 12 * power, 0.36, { flat: true, bright: 1.6 });
    this.spray(at, { pic: 'cross', n: Math.round(7 * power), colors: [color, '#fff6c9'], speed: 17 * power, up: 9, size: 1.15, to: 0.15, life: 0.42, fall: 20, bright: 1.9 }); this.spray(at, { pic: 'smoke', n: 4, color: '#f2ead9', speed: 8 * power, up: 3, size: 1.5 * power, to: 2, life: 0.5, fall: -1, drag: 4, glow: 0, alpha: 0.6 });
    if (crit) { this.stamp(at, 'rays', '#ffe27a', 5, 19 * power, 0.42, { bright: 2.2, spin: 2 }); this.stamp(at, 'flare', '#ffffff', 5, 15, 0.36, { bright: 2 }); }
    this.light(at, color, crit ? 2 : 1.3, crit ? 0.4 : 0.26);
  }
  shield(at: Vector3, counter: boolean): void {
    const color = counter ? '#ffcf33' : '#62c4ff';
    this.stamp(at, 'swirl', '#9fe0ff', 4.5, 8, 0.45, { bright: 1.8, spin: 7 }); this.stamp(at, 'ring', color, 4, 10, 0.36, { bright: 2.2 }); this.spray(at, { pic: 'sparks', n: 9, color, speed: 12, up: 6, size: 1.2, life: 0.5, bright: 2 }); this.light(at, color, 2.4);
  }
  floop(at: Vector3, color: string, height: number): void {
    const g = at.clone().setY(GROUND + 0.45), mid = at.clone().setY(GROUND + height * 0.6);
    this.stamp(g, 'swirl', color, 5, 12, 0.85, { flat: true, spin: 6, bright: 2 }); this.stamp(at.clone().setY(GROUND + 9), 'glow', color, 8, 3, 0.75, { tall: 3, bright: 1.5 });
    for (let i = 0; i < 3; i++) this.after(i * 0.13, () => this.stamp(at.clone().setY(GROUND + 1 + i * 2.2), 'ring', color, 9, 4, 0.5, { flat: true, bright: 1.9 }));
    this.after(0.3, () => { this.stamp(mid, 'rays', '#fff3b0', 4, 14, 0.45, { bright: 1.8, spin: 1 }); this.spray(mid, { pic: 'sparks', n: 14, colors: [color, '#fff3b0'], speed: 11, up: 10, size: 1.4, life: 0.8, bright: 2 }); });
    this.light(mid, color, 3, 0.8);
  }
  heal(at: Vector3): void { this.stamp(at, 'glow', '#7dff8c', 5, 9, 0.6, { alpha: 0.6 }); this.spray(at.clone().setY(GROUND + 1), { pic: 'cross', n: 10, colors: ['#8df07f', '#e9ffd9'], speed: 3, up: 10, size: 1.1, life: 0.9, fall: -3, bright: 1.7, jitter: 2 }); this.light(at, '#7dff8c', 1.3, 0.6); }
  power(at: Vector3, up: boolean): void { const color = up ? '#ffe34d' : '#c48bff'; this.stamp(at.clone().setY(GROUND + (up ? 1 : 7)), 'ring', color, 7, 5, 0.6, { flat: true, up: up ? 14 : -11, drag: 0, bright: 1.8 }); this.spray(at.clone().setY(GROUND + (up ? 0.6 : 7)), { pic: 'sparks', n: 9, color, speed: 3, up: up ? 12 : -8, size: 1, life: 0.7, fall: 0, bright: 1.7, jitter: 1.6 }); }
  /** Tongues of fire around a creature. */
  flames(at: Vector3, big: number): void {
    const g = at.clone().setY(GROUND + 0.6);
    for (let i = 0; i < 6; i++) this.after(i * 0.07, () => { this.spray(g, { pic: 'flames', n: 5, colors: ['#ffffff', '#ffd27a'], speed: 2.4, up: 9, size: 2.6 * big, to: 0.4, tall: 1.5, life: 0.62, fall: -9, drag: 2, glow: 0.7, jitter: 2.6, spin: 0.4, bright: 1.7 }); this.spray(g, { pic: 'sparks', n: 2, colors: ['#ff8a2a', '#ffd23f'], speed: 5, up: 13, size: 0.9, life: 0.9, fall: -2, bright: 2.2, jitter: 2 }); });
    this.stamp(g, 'glow', '#ff5a1f', 6 * big, 11 * big, 0.7, { flat: true, bright: 1.8 }); this.light(at, '#ff7a30', 3, 0.8);
  }
  /** Ink thrown up where a creature is destroyed. */
  ink(at: Vector3): void { this.spray(at.clone().setY(GROUND + 1), { pic: 'blob', n: 12, colors: ['#0d0a12', '#1c1626'], speed: 11, up: 8, size: 1.1, to: 0.4, life: 0.55, fall: 26, drag: 1, glow: 0, spin: 6 }); }
  /** A creature leaves the table. */
  vanish(at: Vector3, color: string, height: number, building: boolean): void {
    const mid = at.clone().setY(GROUND + height * 0.45);
    this.spray(mid, { pic: 'smoke', n: building ? 16 : 11, colors: ['#ffffff', '#e4dcef', '#cfc3df'], speed: building ? 9 : 6.5, up: 5, size: building ? 3.4 : 2.7, to: 1.7, life: 0.85, fall: -3, drag: 3.2, glow: 0, alpha: 0.85, spin: 1.2, jitter: 1.4 });
    this.spray(mid, { pic: 'sparks', n: 12, color, speed: 7, up: 11, size: 1.3, life: 1.05, fall: -4, drag: 1.2, bright: 2.1, jitter: 1.8 }); this.stamp(mid, 'ring', color, 2, 10, 0.4, { bright: 1.6 }); this.light(mid, color, 2, 0.4);
  }
  /** An orb flies from a caster to its target. */
  bolt(from: Vector3, to: Vector3, color: string, seconds: number): void {
    const p = from.clone(), arc = Math.min(5, from.distanceTo(to) * 0.18), steps = Math.max(4, Math.round(seconds / 0.022));
    this.stamp(from, 'rays', color, 3, 7, 0.25, { bright: 2 });
    for (let i = 0; i <= steps; i++) this.after((i / steps) * seconds, () => {
      const t = i / steps; p.lerpVectors(from, to, t).y += Math.sin(t * Math.PI) * arc;
      this.stamp(p, 'glow', color, 4.2, 1, 0.2, { bright: 2.4 }); this.stamp(p, 'cross', '#ffffff', 2.4, 0.5, 0.14, { bright: 2, spin: 9 }); if (i % 2) this.spray(p, { pic: 'sparks', n: 1, color, speed: 2.5, up: 2, size: 1, life: 0.45, fall: 4, bright: 1.8 });
    });
  }
  spell(at: Vector3, color: string): void {
    this.stamp(at, 'spiral', color, 8, 26, 0.8, { spin: 4, bright: 1.5 }); this.stamp(at, 'rays', '#ffffff', 6, 24, 0.5, { bright: 1.6, spin: 1 }); this.spray(at, { pic: 'sparks', n: 26, colors: [color, '#ffffff', '#ffe27a'], speed: 22, up: 9, size: 1.6, life: 1, fall: 5, bright: 2 }); this.light(at, color, 4, 0.7);
  }
  /** Sweets, stars and light rain for the winner; ash and gloom for the loser. */
  finale(won: boolean): void {
    if (won) { for (let i = 0; i < 9; i++) this.after(i * 0.16, () => { const at = new Vector3(rnd(-14, 16), GROUND + rnd(12, 17), rnd(-20, 20)); this.spray(at, { pic: i % 3 ? 'candy' : 'cross', n: 9, colors: i % 3 ? ['#ffffff'] : ['#ffe27a', '#ff8fd0', '#8fe8ff'], speed: 8, up: 8, size: i % 3 ? 1.5 : 1.9, to: 0.9, life: 1.9, fall: 13, drag: 0.8, glow: i % 3 ? 0 : 1, spin: 5, bright: i % 3 ? 1 : 1.8 }); this.stamp(at, 'rays', '#fff0b0', 4, 13, 0.4, { bright: 1.5 }); }); this.light(new Vector3(10, 10, 0), '#ffe6a0', 4, 1.6); }
    else for (let i = 0; i < 8; i++) this.after(i * 0.17, () => this.spray(new Vector3(rnd(4, 20), GROUND + rnd(1, 9), rnd(-18, 18)), { pic: 'smoke', n: 4, colors: ['#5a4d70', '#3d3450', '#77698e'], speed: 4, up: 2, size: 3.4, to: 2, life: 1.8, fall: -1.4, drag: 2, glow: 0, alpha: 0.6, spin: 0.7 }));
  }
  /** A streak of light behind something that moves fast. */
  trail(follow: () => Vector3 | null, color: string, width: number): void { if (!calm.matches) { const r = new Ribbon(follow, color, width); this.ribbons.push(r); this.group.add(r.mesh); } }

  update(dt: number, clock = dt): void {
    this.now += clock;
    if (this.later.length) { const due = this.later.filter((l) => l.at <= this.now); this.later = this.later.filter((l) => l.at > this.now); due.forEach((l) => l.run()); }
    let n = 0;
    this.bits = this.bits.filter((b) => (b.age += dt) < b.life);
    for (const b of this.bits) {
      const t = b.age / b.life, slow = Math.exp(-b.drag * dt);
      b.v.multiplyScalar(slow); b.v.y -= b.fall * dt; b.p.addScaledVector(b.v, dt); if (b.p.y < GROUND + 0.25 && b.fall > 0) { b.p.y = GROUND + 0.25; b.v.y *= -0.35; } b.rot += b.spin * dt;
      const size = b.from + (b.to - b.from) * (1 - (1 - t) ** 3), alpha = b.alpha * Math.min(1, t * 12) * (t > 0.45 ? 1 - (t - 0.45) / 0.55 : 1);
      this.spot.setXYZW(n, b.p.x, b.p.y, b.p.z, b.glow); this.shape.setXYZW(n, size, b.tall, b.rot, b.flat); this.tint.setXYZW(n, b.color.r, b.color.g, b.color.b, alpha); this.look.setXY(n, b.pic + b.quarter / 8 + (b.quarter ? 0.01 : 0), 0); n++;
    }
    this.geo.instanceCount = n; this.mesh.visible = n > 0;
    for (const a of [this.spot, this.shape, this.tint, this.look]) { a.clearUpdateRanges(); a.addUpdateRange(0, n * a.itemSize); a.needsUpdate = n > 0; }
    this.ribbons = this.ribbons.filter((r) => { if (r.update(dt)) return true; r.mesh.removeFromParent(); r.dispose(); return false; });
    if (this.flashPower) { this.flashAge += dt; const t = this.flashAge / this.flashLife; if (t >= 1) this.flashPower = 0; this.flash.intensity = this.flashPower * (1 - t) ** 2; }
  }
}

class Ribbon {
  readonly mesh: Mesh; private points: { p: Vector3; age: number }[] = []; private age = 0; private g = new BufferGeometry(); private static N = 26;
  constructor(private follow: () => Vector3 | null, color: string, private width: number) {
    const N = Ribbon.N, index: number[] = []; for (let i = 0; i < N - 1; i++) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    this.g.setAttribute('position', new BufferAttribute(new Float32Array(N * 6), 3)); this.g.setAttribute('color', new BufferAttribute(new Float32Array(N * 8), 4)); this.g.setIndex(index);
    this.mesh = new Mesh(this.g, new MeshBasicMaterial({ color: new Color(color).multiplyScalar(1.7), vertexColors: true, transparent: true, depthWrite: false, side: DoubleSide, blending: AdditiveBlending })); this.mesh.frustumCulled = false; this.mesh.renderOrder = 19;
  }
  update(dt: number): boolean {
    this.age += dt; for (const p of this.points) p.age += dt;
    const at = this.age < 0.6 ? this.follow() : null; if (at && (!this.points.length || at.distanceTo(this.points[0].p) > 0.25)) this.points.unshift({ p: at.clone(), age: 0 });
    this.points = this.points.filter((p) => p.age < 0.2).slice(0, Ribbon.N);
    const pos = this.g.attributes.position as BufferAttribute, col = this.g.attributes.color as BufferAttribute, last = this.points.at(-1);
    for (let i = 0; i < Ribbon.N; i++) { const p = this.points[i] ?? last, k = this.points[i] ? (1 - p!.age / 0.2) ** 1.5 : 0, w = this.width * (0.35 + 0.65 * k); if (!p) { pos.setXYZ(i * 2, 0, -99, 0); pos.setXYZ(i * 2 + 1, 0, -99, 0); continue; } pos.setXYZ(i * 2, p.p.x, p.p.y + w, p.p.z); pos.setXYZ(i * 2 + 1, p.p.x, p.p.y - w, p.p.z); col.setXYZW(i * 2, 1, 1, 1, k * 0.7); col.setXYZW(i * 2 + 1, 1, 1, 1, k * 0.12); }
    pos.needsUpdate = col.needsUpdate = true;
    return this.age < 0.85;
  }
  dispose(): void { this.g.dispose(); (this.mesh.material as MeshBasicMaterial).dispose(); }
}
/** Plain shapes for copies of the site without the game's effect pictures. */
function simple(): Texture {
  const t = paint(512, 512, (g) => { for (let i = 0; i < 16; i++) { g.save(); g.translate((i % 4) * 128 + 64, Math.floor(i / 4) * 128 + 64); const r = g.createRadialGradient(0, 0, 0, 0, 0, 56), hollow = i === 8 || i === 9 || i === 11; r.addColorStop(0, hollow ? 'rgba(255,255,255,0)' : '#fff'); r.addColorStop(0.8, hollow ? '#fff' : 'rgba(255,255,255,.35)'); r.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = r; g.beginPath(); if (i === 1 || i === 2 || i === 4 || i === 5 || i === 6) for (let k = 0; k < 16; k++) { const a = (k / 16) * Math.PI * 2, q = k % 2 ? 18 : 58; g.lineTo(Math.cos(a) * q, Math.sin(a) * q); } else g.arc(0, 0, 58, 0, 7); g.fill(); g.restore(); } });
  t.flipY = false;
  return t;
}

// ---- the air of a place ----
interface Air { n: number; color: string; size: number; box: [number, number, number]; drift: [number, number, number]; wander: number; blink: number; glow: number; leaf?: boolean }
const AIRS: Record<string, Air[]> = {
  TreeFort: [{ n: 90, color: '#fff0b8', size: 0.5, box: [120, 46, 110], drift: [0.6, 0.25, 0.3], wander: 2, blink: 0.4, glow: 1.1 }],
  Picnic: [{ n: 60, color: '#ffffff', size: 0.75, box: [150, 50, 130], drift: [2.2, 0.2, 1.6], wander: 4, blink: 0, glow: 0.95 }, { n: 16, color: '#ffb3cf', size: 1.9, box: [150, 50, 130], drift: [3, -2.6, 2], wander: 5, blink: 0, glow: 0.95, leaf: true }],
  Candy: [{ n: 70, color: '#ff9fd2', size: 0.7, box: [140, 48, 120], drift: [0.8, -1, 0.6], wander: 3, blink: 0.6, glow: 1.2 }],
  BeachParty: [{ n: 50, color: '#fffbe0', size: 0.5, box: [150, 40, 130], drift: [3.4, 0.3, 1.4], wander: 2, blink: 0.5, glow: 1.1 }],
  Cave: [{ n: 60, color: '#b9f3ff', size: 0.75, box: [130, 50, 110], drift: [0.3, 0.5, 0.2], wander: 3, blink: 0.9, glow: 1.8 }],
  Ice: [{ n: 190, color: '#ffffff', size: 0.85, box: [150, 62, 130], drift: [3.5, -7, 2.2], wander: 3, blink: 0, glow: 1 }],
  Sand: [{ n: 90, color: '#ffe3b0', size: 0.55, box: [150, 32, 130], drift: [11, 0.3, 4], wander: 1.5, blink: 0, glow: 0.9 }],
  DarkForest: [{ n: 46, color: '#d6ff6b', size: 1.15, box: [130, 34, 120], drift: [0.4, 0.2, 0.5], wander: 6, blink: 1, glow: 2.6 }],
};
/** Dust in the sun, petals, snow, blown sand or fireflies. Moved entirely by the graphics chip. */
export function air(place: string): Group {
  const group = new Group();
  for (const a of AIRS[place] ?? AIRS.TreeFort) {
    const g = new BufferGeometry(), seed = new Float32Array(a.n * 4); for (let i = 0; i < seed.length; i++) seed[i] = Math.random();
    g.setAttribute('position', new BufferAttribute(new Float32Array(a.n * 3), 3)); g.setAttribute('seed', new BufferAttribute(seed, 4));
    const map = paint(64, 64, (c) => { if (a.leaf) { c.fillStyle = '#fff'; c.beginPath(); c.moveTo(32, 6); c.bezierCurveTo(56, 20, 50, 46, 32, 58); c.bezierCurveTo(14, 46, 8, 20, 32, 6); c.fill(); return; } const r = c.createRadialGradient(32, 32, 0, 32, 32, 30); r.addColorStop(0, '#fff'); r.addColorStop(0.35, 'rgba(255,255,255,.75)'); r.addColorStop(1, 'rgba(255,255,255,0)'); c.fillStyle = r; c.fillRect(0, 0, 64, 64); });
    const m = new ShaderMaterial({
      uniforms: { uTime: TIME, tall: HALF_HEIGHT, map: { value: map }, color: { value: new Color(a.color).multiplyScalar(a.glow) }, box: { value: new Vector3(...a.box) }, drift: { value: new Vector3(...a.drift) }, k: { value: new Vector3(a.size, a.wander, a.blink) } }, transparent: true, depthWrite: false,
      vertexShader: `attribute vec4 seed; uniform float uTime; uniform float tall; uniform vec3 box, drift, k; varying float vA, vR; void main(){ float t = uTime; vec3 p = mod(seed.xyz * box + drift * t * (.6 + seed.w * .8), box); p += vec3(sin(t * .6 + seed.w * 40.), sin(t * .45 + seed.x * 40.), cos(t * .5 + seed.y * 40.)) * k.y; vec3 edge = min(p, box - p); vA = smoothstep(0., 7., min(edge.x, min(edge.y, edge.z))) * mix(1., pow(.5 + .5 * sin(t * (1. + seed.z * 2.) + seed.w * 50.), 3.), k.z); p += vec3(-box.x * .62, ${(GROUND - 1).toFixed(1)}, -box.z * .5); vec4 v = viewMatrix * vec4(p, 1.); vA *= smoothstep(14., 34., -v.z); vR = seed.w * 6.28 + t * (seed.x - .5) * 3.; gl_PointSize = k.x * (.6 + seed.z * .8) * projectionMatrix[1][1] * tall / -v.z; gl_Position = projectionMatrix * v; }`,
      fragmentShader: 'uniform sampler2D map; uniform vec3 color; varying float vA, vR; void main(){ vec2 q = gl_PointCoord - .5; q = mat2(cos(vR), -sin(vR), sin(vR), cos(vR)) * q + .5; float a = texture2D(map, q).a * vA; if (a < .01) discard; gl_FragColor = vec4(color, a * .85); }',
    });
    const p = new Points(g, m); p.frustumCulled = false; p.renderOrder = 15; group.add(p);
  }
  return group;
}
