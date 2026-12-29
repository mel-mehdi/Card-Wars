import { CanvasTexture, Color, Group, LinearFilter, LinearMipmapLinearFilter, MathUtils, Mesh, MeshBasicMaterial, PerspectiveCamera, PlaneGeometry, Scene, ShaderMaterial, SRGBColorSpace, Vector2, type Texture } from 'three';
import type { CardDef, Side } from '../engine/types';
import { label, makeCanvas, roundRect, TINT, type Assets } from './assets';
import { calm, ease, easeOut } from './kit3d';
import { CARD_RATIO, type Rect } from './layout';

/** A card as BattleScreen wants it shown. */
export interface Held { uid: number; def: CardDef; rect: Rect; usable: boolean; cost: number; selected: boolean; drag: { x: number; y: number } | null }
interface Spot { x: number; y: number; z: number; rx: number; ry: number; rz: number; s: number }
interface Item { uid: number; def: CardDef; look: string; group: Group; face: ShaderMaterial; back: ShaderMaterial; shade: Mesh<PlaneGeometry, MeshBasicMaterial>; w: number; now: Spot; goal: Spot; wait: number; dim: number; dimGoal: number; order: number; rect: Rect; held: Held | null; flight: ((dt: number) => boolean) | null; still: boolean }

const PAD = 6, FOV = 28, { damp } = MathUtils;
const SHEET = new PlaneGeometry(1, 1);

/** The player's hand as solid cards in front of the table, one unit per pixel. */
export class Hand3D {
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(FOV, 1, 10, 8000);
  private items = new Map<number, Item>(); private flying = new Set<Item>();
  private W = 1; private H = 1; private hover: { x: number; y: number } | null = null; private over = -1;
  private deck = { x: 0, y: 0 }; private foeSpot = { x: 0, y: 0 };
  private backArt: Texture | null = null; private dark: Texture; private last = new Vector2(); private pull = new Vector2(); private clock = 0;

  constructor(private art: Assets) {
    const [c, g] = makeCanvas(128, 160); g.filter = 'blur(9px)'; g.fillStyle = '#000'; roundRect(g, 24, 24, 80, 112, 10); g.fill();
    this.dark = new CanvasTexture(c);
  }
  get visible(): boolean { return this.items.size > 0 || this.flying.size > 0; }
  get active(): boolean { if (this.flying.size) return true; for (const i of this.items.values()) if (!i.still) return true; return false; }
  size(w: number, h: number): void {
    this.W = w; this.H = h;
    const { camera } = this, d = h / 2 / Math.tan((FOV * Math.PI) / 360);
    camera.aspect = w / h; camera.position.set(w / 2, -h / 2, d); camera.near = d * 0.2; camera.far = d * 2.5; camera.updateProjectionMatrix(); camera.updateMatrixWorld();
  }
  /** Where cards are dealt from and where the opponent plays from, in pixels. */
  places(deck: { x: number; y: number }, foe: { x: number; y: number }): void { this.deck = deck; this.foeSpot = foe; }
  point(at: { x: number; y: number } | null): void { this.hover = at; }
  /** The card under the cursor, for the pointer shape. */
  get hovered(): number { return this.over; }

  // ---- cards ----
  private picture(draw: (g: CanvasRenderingContext2D, w: number, h: number) => void, w: number): Texture {
    const h = Math.round(w * CARD_RATIO), [c, g] = makeCanvas(w + PAD * 2, h + PAD * 2);
    g.imageSmoothingQuality = 'high'; g.translate(PAD, PAD); draw(g, w, h);
    const t = new CanvasTexture(c); t.colorSpace = SRGBColorSpace; t.anisotropy = 8; t.minFilter = LinearMipmapLinearFilter; t.magFilter = LinearFilter; t.generateMipmaps = true;
    return t;
  }
  private paper(map: Texture): ShaderMaterial {
    // Light falls from the upper left; a band of gloss slides over the card as it turns.
    return new ShaderMaterial({
      uniforms: { map: { value: map }, dim: { value: 0 }, white: { value: 0 }, alpha: { value: 1 }, tint: { value: new Color('#ffffff') } }, transparent: true, depthTest: false, depthWrite: false,
      vertexShader: 'varying vec2 vUv; varying vec3 vN; void main(){ vUv = uv; vN = normalize(mat3(modelMatrix) * normal); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
      fragmentShader: `uniform sampler2D map; uniform float dim, white, alpha; uniform vec3 tint; varying vec2 vUv; varying vec3 vN;
        void main(){ vec4 c = texture2D(map, vUv, -.8); if (c.a < .01) discard; vec3 n = normalize(vN); float light = .93 + .42 * dot(n - vec3(0., 0., 1.), normalize(vec3(-.5, .7, .4)));
          float band = (vUv.x * .8 + vUv.y * .6) - .7 - n.x * 2.6 + n.y * 1.7; float gloss = exp(-band * band * 26.) * .15 * smoothstep(.012, .09, length(n.xy)) + exp(-pow(band - .23, 2.) * 160.) * .08 * smoothstep(.012, .09, length(n.xy));
          vec3 k = c.rgb * light + gloss * vec3(1., .97, .88); k = mix(k, (dot(k, vec3(.3, .59, .11)) * .75 + k * .25) * vec3(.2, .18, .25), dim); k = mix(k, tint, white); gl_FragColor = vec4(k, c.a * alpha);
        #include <colorspace_fragment>
        }`,
    });
  }
  private make(uid: number, def: CardDef, w: number, cost: number): Item {
    this.backArt ??= this.picture((g, cw, ch) => { this.art.draw(g, 'CardBack', 0, 0, cw, ch); }, 260);
    const face = this.paper(this.front(def, w, cost)), back = this.paper(this.backArt), group = new Group(), edge = new MeshBasicMaterial({ map: this.edgeMap(), color: '#2a2036', transparent: true, depthTest: false, depthWrite: false, side: 2 });
    const shade = new Mesh(SHEET, new MeshBasicMaterial({ map: this.dark, transparent: true, opacity: 0.5, depthTest: false, depthWrite: false }));
    // Three dark sheets behind the picture give the card its thickness.
    [-0.026, -0.017, -0.008].forEach((z) => { const m = new Mesh(SHEET, edge); m.position.z = z; group.add(m); });
    const front = new Mesh(SHEET, face), rear = new Mesh(SHEET, back); rear.rotation.y = Math.PI; rear.position.z = -0.03; group.add(rear, front);
    group.scale.set(w, w * CARD_RATIO, w);
    this.scene.add(shade, group);
    const at: Spot = { x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0, s: 1 };
    return { uid, def, look: `${def.id}|${cost}|${Math.round(w)}`, group, face, back, shade, w, now: { ...at }, goal: at, wait: 0, dim: 0, dimGoal: 0, order: 0, rect: { x: 0, y: 0, w: 0, h: 0 }, held: null, flight: null, still: false };
  }
  private edge: Texture | null = null;
  private edgeMap(): Texture { return (this.edge ??= this.picture((g, w, h) => { g.fillStyle = '#fff'; roundRect(g, 0, 0, w, h, w * 0.055); g.fill(); }, 160)); }
  private front(def: CardDef, w: number, cost: number): Texture {
    const size = w * 1.45, art = this.art.card(def, size);
    return this.picture((g, cw, ch) => { g.drawImage(art, 0, 0, cw, ch); if (cost !== def.cost) { const q = cw / 338; g.beginPath(); g.arc(54 * q, 54 * q, 41 * q, 0, 7); g.fillStyle = '#2f8a3d'; g.fill(); label(g, String(cost), 54 * q, 58 * q, 60 * q); } }, art.width);
  }
  private drop(i: Item): void {
    this.scene.remove(i.group, i.shade); (i.face.uniforms.map.value as Texture).dispose(); i.face.dispose(); i.back.dispose(); i.shade.material.dispose();
    ((i.group.children[0] as Mesh).material as MeshBasicMaterial).dispose();
    this.flying.delete(i);
  }
  /** Matches the hand to the battle. New cards are dealt from the deck, face down first. */
  sync(held: Held[]): void {
    const seen = new Set(held.map((h) => h.uid)); let fresh = 0;
    for (const [uid, i] of this.items) if (!seen.has(uid)) { this.items.delete(uid); this.discard(i); }
    held.forEach((h, n) => {
      let i = this.items.get(h.uid); const look = `${h.def.id}|${h.cost}|${Math.round(h.rect.w)}`;
      if (!i) {
        i = this.make(h.uid, h.def, h.rect.w, h.cost); this.items.set(h.uid, i);
        if (!calm.matches) { Object.assign(i.now, { x: this.deck.x, y: this.deck.y, z: 90, ry: Math.PI, rz: 0.5, s: 0.45 }); i.wait = fresh++ * 0.085; }
        else Object.assign(i.now, { x: h.rect.x + h.rect.w / 2, y: h.rect.y + h.rect.h / 2 });
      } else if (i.look !== look) { (i.face.uniforms.map.value as Texture).dispose(); i.face.uniforms.map.value = this.front(h.def, h.rect.w, h.cost); i.look = look; i.w = h.rect.w; }
      const mid = n - (held.length - 1) / 2, spread = Math.min(1, 7 / Math.max(1, held.length)), fan = calm.matches ? 0 : 1;
      i.goal = { x: h.rect.x + h.rect.w / 2, y: h.rect.y + h.rect.h / 2 + fan * mid * mid * h.rect.h * 0.008 * spread, z: 0, rx: 0, ry: 0, rz: -mid * 0.032 * spread * fan, s: 1 };
      i.dimGoal = h.usable ? 0 : 0.8; i.order = n * 10;
      if (h.selected) { i.goal.y -= h.rect.h * 0.13; i.goal.rz *= 0.3; i.goal.z = 40; i.goal.s = 1.06; i.order = 500; }
      if (h.drag) { i.goal = { x: h.drag.x, y: h.drag.y - h.rect.h * 0.1, z: 110, rx: 0, ry: 0, rz: 0, s: 1.04 }; i.order = 900; }
      i.rect = h.rect; i.held = h; i.still = false;
    });
  }
  private discard(i: Item): void {
    if (calm.matches) { this.drop(i); return; }
    const from = { ...i.now }; let t = 0; this.flying.add(i);
    i.flight = (dt) => { t += dt / 0.34; const k = ease(Math.min(1, t)); Object.assign(i.now, { y: from.y + k * 120, rz: from.rz + k * 0.5, s: from.s * (1 - k * 0.3) }); this.alpha(i, 1 - k); return t < 1; };
  }
  private alpha(i: Item, a: number): void { i.face.uniforms.alpha.value = i.back.uniforms.alpha.value = a; for (const k of [0, 1, 2]) i.group.children[k].visible = a >= 1; i.shade.material.opacity = 0.5 * a; }
  private take(uid: number, def: CardDef, side: Side): Item {
    let i = this.items.get(uid) ?? (side === 0 ? [...this.items.values()].find((x) => x.def.id === def.id) : undefined);
    if (i) this.items.delete(i.uid);
    else { i = this.make(uid, def, Math.max(70, Math.min(150, this.H * 0.17)), def.cost); Object.assign(i.now, side === 1 ? { ...this.foeSpot, z: 0, ry: Math.PI, s: 0.4 } : { ...this.deck, z: 0, ry: Math.PI, s: 0.5 }); }
    i.order = 950; i.dimGoal = 0; this.flying.add(i);
    return i;
  }
  /** Flies a played card to its landscape, where it turns into the creature. Resolves on arrival. */
  deliver(uid: number, def: CardDef, side: Side, source: [number, number], target: () => [number, number]): Promise<void> {
    if (calm.matches) return Promise.resolve();
    const known = this.items.has(uid), i = this.take(uid, def, side); if (!known && side === 1) [i.now.x, i.now.y] = source;
    const from = { ...i.now }, length = side === 0 ? 0.44 : 0.62; let t = 0;
    return new Promise((done) => {
      i.flight = (dt) => {
        t += dt / length; const k = Math.min(1, t), e = ease(k), [x, y] = target(), arc = Math.sin(k * Math.PI);
        // It opens towards the player on the way, then lies down on the landscape.
        Object.assign(i.now, { x: from.x + (x - from.x) * e, y: from.y + (y - from.y) * e - arc * this.H * 0.09, z: arc * 130, rx: -1.15 * ease(Math.max(0, (k - 0.55) / 0.45)), ry: from.ry * (1 - easeOut(Math.min(1, k * 1.7))) + (side === 0 ? arc * 0.35 : 0), rz: from.rz * (1 - e) + arc * (side ? -0.12 : 0.14), s: from.s + (0.5 - from.s) * e });
        const hot = Math.max(0, (k - 0.72) / 0.28); (i.face.uniforms.tint.value as Color).set(TINT[def.faction]).lerp(new Color('#ffffff'), 0.55); i.face.uniforms.white.value = hot; if (k >= 1) { done(); return false; }
        this.alpha(i, 1 - Math.max(0, (k - 0.9) / 0.1) * 0.6); return true;
      };
    });
  }
  /** True while a cast spell is held up in front of the table. */
  casting = false;
  /** Holds a cast spell up for everyone to see, then lets it burst. */
  showSpell(def: CardDef, side: Side, burst: () => void): Promise<void> {
    const i = this.take(-1, def, side), from = { ...i.now }, big = (Math.min(230, this.W * 0.3, this.H * 0.34) / i.w), cx = this.W * (this.W > this.H ? 0.47 : 0.5), cy = this.H * 0.36; let t = 0, fired = false; this.casting = true;
    return new Promise((done) => {
      i.flight = (dt) => {
        t += dt; const k = easeOut(Math.min(1, t / 0.42)), out = Math.max(0, (t - 1.02) / 0.22);
        Object.assign(i.now, { x: from.x + (cx - from.x) * k, y: from.y + (cy - from.y) * k, z: 60 * k, rx: Math.sin(t * 3.1) * 0.09, ry: from.ry * (1 - k) + Math.sin(t * 2.4 + 0.4) * 0.26 * k, rz: from.rz * (1 - k), s: (from.s + (big - from.s) * k) * (1 + out * out * 0.5) });
        i.face.uniforms.white.value = Math.min(1, out * 1.5); (i.face.uniforms.tint.value as Color).set('#ffffff'); this.alpha(i, 1 - Math.max(0, out - 0.45) / 0.55);
        if (out > 0.3 && !fired) { fired = true; this.casting = false; burst(); }
        if (out >= 1) { done(); return false; }
        return true;
      };
    });
  }

  // ---- drawing ----
  update(dt: number): void {
    this.clock += dt;
    const { hover } = this; let over = -1;
    // The cursor lifts the top card under it.
    if (hover && !calm.matches) for (const i of this.items.values()) { const r = i.rect; if (!i.wait && hover.x >= r.x && hover.x < r.x + r.w && hover.y >= r.y - (this.over === i.uid ? r.h * 0.18 : 0) && hover.y < r.y + r.h) over = i.uid; }
    if (over !== this.over) { this.over = over; for (const i of this.items.values()) i.still = false; }
    for (const i of this.items.values()) {
      if (i.wait > 0) { i.wait = Math.max(0, i.wait - dt); i.group.visible = i.shade.visible = i.wait === 0; if (i.wait) continue; }
      if (i.still && over !== i.uid) continue;
      const { held } = i, g = { ...i.goal }; let order = i.order, speed = 13;
      if (held?.drag) {
        // A dragged card leans into its movement.
        this.pull.x = damp(this.pull.x, (g.x - this.last.x) / Math.max(dt, 0.004), 9, dt); this.pull.y = damp(this.pull.y, (g.y - this.last.y) / Math.max(dt, 0.004), 9, dt); this.last.set(g.x, g.y);
        g.ry = MathUtils.clamp(this.pull.x * 0.0006, -0.6, 0.6); g.rx = MathUtils.clamp(this.pull.y * 0.0006, -0.6, 0.6); g.rz = MathUtils.clamp(-this.pull.x * 0.00018, -0.2, 0.2); speed = 24;
      } else if (over === i.uid && hover) {
        const r = i.rect; g.ry = MathUtils.clamp((hover.x - g.x) / (r.w / 2), -1, 1) * 0.36; g.rx = MathUtils.clamp((hover.y - g.y) / (r.h / 2), -1, 1) * 0.26; g.s *= 1.22; g.y -= r.h * 0.17; g.z += 55; g.rz = 0; order = 700;
        g.y = Math.min(g.y, this.H - (r.h * g.s) / 2 - 2);
      } else if (over >= 0) { const o = this.items.get(over)!, d = i.goal.x - o.goal.x; g.x += Math.sign(d) * Math.max(0, i.w * 0.16 - Math.abs(d) * 0.05); }
      const n = i.now; let rest = 0;
      for (const k of ['x', 'y', 'z', 'rx', 'ry', 'rz', 's'] as const) { const to = g[k]; n[k] = damp(n[k], to, k === 'ry' && Math.abs(n.ry) > 1 ? 8 : speed, dt); const gap = Math.abs(n[k] - to) * (k === 'x' || k === 'y' || k === 'z' ? 1 : 90); rest = Math.max(rest, gap); if (gap < 0.05) n[k] = to; }
      i.dim = damp(i.dim, i.dimGoal * (over === i.uid ? 0.45 : 1), 10, dt);
      i.still = rest < 0.05 && Math.abs(i.dim - i.dimGoal) < 0.01 && over !== i.uid && !held?.drag;
      this.place(i, order);
    }
    for (const i of [...this.flying]) { if (!i.flight!(dt)) { this.drop(i); continue; } i.dim = damp(i.dim, 0, 10, dt); this.place(i, i.order); }
  }
  private place(i: Item, order: number): void {
    const { now: n, group, shade, w } = i, flipped = Math.cos(n.ry) * Math.cos(n.rx) < 0;
    group.position.set(n.x, -n.y, n.z); group.rotation.set(n.rx, n.ry, n.rz, 'YXZ'); group.scale.set(w * n.s, w * CARD_RATIO * n.s, w * n.s * 1.3);
    const kids = group.children as Mesh[], lay = flipped ? [2, 1, 0, 4, 3] : [0, 1, 2, 3, 4]; // painted back to front, since cards ignore depth
    lay.forEach((k, at) => { kids[k].renderOrder = order + 1 + at; }); kids[3].visible = flipped; kids[4].visible = !flipped;
    i.face.uniforms.dim.value = i.back.uniforms.dim.value = i.dim;
    const lift = 5 + n.z * 0.16 + (n.s - 1) * 60;
    shade.position.set(n.x + lift * 0.7, -n.y - lift, n.z * 0.5); shade.rotation.z = n.rz; shade.scale.set(w * n.s * 1.5 * Math.max(0.15, Math.abs(Math.cos(n.ry))), w * CARD_RATIO * n.s * 1.32 * Math.max(0.2, Math.abs(Math.cos(n.rx))), 1); shade.renderOrder = order;
  }
  dispose(): void {
    for (const i of [...this.items.values(), ...this.flying]) this.drop(i);
    this.items.clear(); this.dark.dispose(); this.backArt?.dispose(); this.edge?.dispose();
  }
}
