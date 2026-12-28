import {
  AdditiveBlending, AnimationMixer, Box3, BoxGeometry, CanvasTexture, Color, Group, LoopOnce, Mesh, MeshBasicMaterial, PerspectiveCamera,
  Plane, PlaneGeometry, Quaternion, Raycaster, Scene, Sprite, SpriteMaterial, SRGBColorSpace, Texture, Vector2, Vector3, WebGLRenderer,
  type AnimationAction, type AnimationClip, type Material, type Object3D,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { foeOf, type Battle } from '../engine/battle';
import { LANES, type Card, type QuestDef, type Side } from '../engine/types';
import { dpr, INK, makeCanvas, roundRect, type Assets } from './assets';
import type { Rect } from './layout';

/** Written by tools/import_models.py. Absent when a copy of the site ships without models. */
interface ModelIndex {
  cards: Record<string, string>; arenas: Record<string, string[]>; lands: Record<string, string[]>;
  leaders: Record<string, { file: string; chair: boolean; x: number; y: number; chairX: number; chairY: number }>;
}
interface Model { scene: Object3D; clips: AnimationClip[]; box: Box3 }
export type Mood = 'play' | 'happy' | 'sad' | 'defeated';
export type Move = 'lunge' | 'shake' | 'pop';
interface Tween { start: number; length: number; step(t: number): void; end?(): void }
interface Actor { uid: number; side: Side; lane: number; slot: Group; body: Group; mixer: AnimationMixer | null; height: number; width: number }
interface Pose { eye: Vector3; at: Vector3; shift: Vector2 }

// World units and positions are the original game's, mirrored to a right-handed scene.
// The player sits at +x looking towards -x; lane 0 is on the left, at +z.
const GROUND = -2.2, LANE_Z = [16.3, 5.95, -5.85, -16.3], CREATURE_X = 6.4, BUILDING_X = 17.6, HALF_LANE = 5.4, BOARD_X = 23;
const sign = (side: Side): number => (side === 0 ? 1 : -1);
const ease = (t: number): number => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
const easeOut = (t: number): number => 1 - (1 - t) ** 3;
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const BASE = `${import.meta.env.BASE_URL}models/`;

/** The duel as a 3D scene. It only shows state: rules, input and text stay in BattleScreen. */
export class Board3D {
  readonly canvas = document.createElement('canvas');
  /** Set when the graphics context is gone for good and the caller should go back to 2D. */
  onLost: (() => void) | null = null;
  private renderer: WebGLRenderer;
  private scene = new Scene();
  private camera = new PerspectiveCamera(36, 1, 2, 2400);
  private loader = new GLTFLoader();
  private models = new Map<string, Promise<Model | null>>();
  private index: ModelIndex | null = null;
  private actors = new Map<string, Actor>();
  private mixers = new Set<AnimationMixer>();
  private tweens: Tween[] = [];
  private glows: Mesh<PlaneGeometry, MeshBasicMaterial>[][] = [[], []];
  private shades: Mesh[][] = [[], []];
  private foe: { mixer: AnimationMixer; clips: Map<string, AnimationClip>; current: AnimationAction | null; stuck: boolean } | null = null;
  private W = 1; private H = 1; private view: Rect = { x: 0, y: 0, w: 1, h: 1 }; private portrait = false;
  private pose: Pose = { eye: new Vector3(40, 30, 0), at: new Vector3(), shift: new Vector2() };
  private from: Pose | null = null; private goal: Pose = this.pose; private moveStart = 0; private moveLength = 1;
  private focused: { lane: number; right: boolean } | null = null;
  private last = 0;
  private dead = false;
  private shadow: Texture; private frame: Texture; private spark: Texture;
  private flat = new PlaneGeometry(1, 1).rotateX(-Math.PI / 2);

  constructor(private art: Assets, private battle: Battle, private quest: QuestDef) {
    this.canvas.className = 'board scene';
    this.renderer = new WebGLRenderer({ canvas: this.canvas, antialias: true, powerPreference: 'low-power' });
    this.canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); if (!this.dead) this.onLost?.(); });
    this.scene.background = new Color('#33223d');
    this.shadow = this.paint(64, 64, (g) => { const r = g.createRadialGradient(32, 32, 4, 32, 32, 32); r.addColorStop(0, 'rgba(20,12,28,.62)'); r.addColorStop(1, 'rgba(20,12,28,0)'); g.fillStyle = r; g.fillRect(0, 0, 64, 64); });
    this.frame = this.paint(256, 128, (g) => { g.lineWidth = 12; g.strokeStyle = '#fff'; roundRect(g, 8, 8, 240, 112, 16); g.stroke(); g.globalAlpha = 0.2; g.fillStyle = '#fff'; g.fill(); });
    this.spark = this.paint(64, 64, (g) => { g.translate(32, 32); g.fillStyle = '#fff'; g.beginPath(); for (let i = 0; i < 10; i++) { const a = (i / 10) * Math.PI * 2, r = i % 2 ? 13 : 30; g.lineTo(Math.cos(a) * r, Math.sin(a) * r); } g.closePath(); g.fill(); });
    for (const side of [0, 1] as Side[]) for (let lane = 0; lane < LANES; lane++) {
      const plane = (material: MeshBasicMaterial, y: number) => {
        const m = new Mesh(this.flat, material);
        m.position.set(sign(side) * 11.54, y, LANE_Z[lane]); m.scale.set(23.4, 1, HALF_LANE * 2); m.visible = false;
        this.scene.add(m);
        return m;
      };
      this.glows[side].push(plane(new MeshBasicMaterial({ map: this.frame, transparent: true, depthWrite: false }), GROUND + 0.35));
      this.shades[side].push(plane(new MeshBasicMaterial({ color: INK, transparent: true, opacity: 0.62, depthWrite: false }), GROUND + 0.3));
    }
  }
  private paint(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): Texture {
    const [c, g] = makeCanvas(w, h);
    draw(g);
    const t = new CanvasTexture(c); t.colorSpace = SRGBColorSpace;
    return t;
  }

  // ---- loading ----
  /** Resolves once the table is set. Cards that are not in play yet keep loading behind it. */
  async load(): Promise<void> {
    try {
      const res = await fetch(`${BASE}index.json`);
      if (res.ok && res.headers.get('content-type')?.includes('json')) this.index = (await res.json()) as ModelIndex;
    } catch { /* no models: standing cards are used instead */ }
    const { players } = this.battle;
    await Promise.all([this.arena(), this.opponent(), ...players.flatMap((p, side) => p.lanes.map((l, i) => this.land(side as Side, i, l.land)))]);
    if (this.dead) return;
    this.sync(true);
    void this.preload([...players[0].hand, ...players[1].hand, ...players[0].deck, ...players[1].deck]);
  }
  /** Fetches card models a few at a time so they do not compete with each other. */
  private async preload(cards: Card[]): Promise<void> {
    const queue = [...new Set(cards.filter((c) => c.def.type !== 'spell').map((c) => c.def.id))];
    await Promise.all([0, 1, 2].map(async () => { for (let id = queue.shift(); id && !this.dead; id = queue.shift()) await this.model(this.index?.cards[id]); }));
  }
  private model(file: string | undefined): Promise<Model | null> {
    if (!file) return Promise.resolve(null);
    let m = this.models.get(file);
    if (!m) {
      m = this.loader.loadAsync(`${BASE}${file}.glb`).then(({ scene, animations }) => {
        scene.traverse((o) => {
          if (!(o instanceof Mesh)) return;
          o.frustumCulled = false; // animated bounds differ from the resting ones
          const mat = o.material as MeshBasicMaterial;
          if (mat.userData.additive) mat.blending = AdditiveBlending;
          if (mat.userData.solid) { mat.depthWrite = true; mat.alphaTest = 0.05; }
          if (mat.map) mat.map.anisotropy = 4;
        });
        const idle = animations.find((a) => a.name === 'idle');
        if (idle) { const mixer = new AnimationMixer(scene); mixer.clipAction(idle).play(); mixer.update(0); }
        scene.updateMatrixWorld(true);
        return { scene, clips: animations, box: new Box3().setFromObject(scene, true) };
      }).catch(() => null);
      this.models.set(file, m);
    }
    return m;
  }
  private async place(file: string | undefined, put: (o: Object3D) => void): Promise<boolean> {
    const m = await this.model(file);
    if (!m || this.dead) return false;
    const o = clone(m.scene);
    put(o);
    this.scene.add(o);
    const loop = m.clips.find((c) => c.name === 'loop');
    if (loop) { const mixer = new AnimationMixer(o); mixer.clipAction(loop).play(); mixer.update(0); this.mixers.add(mixer); }
    return true;
  }
  private async arena(): Promise<void> {
    const [room, table] = this.index?.arenas[this.quest.place] ?? [];
    const done = await Promise.all([this.place(room, () => {}), this.place(table, () => {}), this.place(this.index ? 'a_board' : undefined, (o) => { o.rotation.y = Math.PI; })]);
    if (done[1] || this.dead) return;
    // No table model: paint a simple one.
    const wood = this.paint(512, 512, (g) => {
      const c = g.createLinearGradient(0, 0, 512, 0); c.addColorStop(0, '#5a3a5e'); c.addColorStop(0.5, '#8a5648'); c.addColorStop(1, '#4a3052');
      g.fillStyle = c; g.fillRect(0, 0, 512, 512); g.strokeStyle = 'rgba(26,20,32,.35)'; g.lineWidth = 3;
      for (let x = 0; x < 512; x += 42) { g.beginPath(); g.moveTo(x, 0); g.bezierCurveTo(x + 6, 170, x - 6, 340, x + 2, 512); g.stroke(); }
    });
    const top = new Mesh(new BoxGeometry(66, 3, 60), [INK, INK, '', INK, INK, INK].map((color) => new MeshBasicMaterial(color ? { color: '#3a2433' } : { map: wood })));
    top.position.y = GROUND - 2.2;
    this.scene.add(top);
  }
  private async land(side: Side, lane: number, land: string): Promise<void> {
    // The opponent's lanes count from their own left, so their pieces run the other way.
    const file = this.index?.lands[land]?.[side === 0 ? lane : LANES - 1 - lane];
    const ok = await this.place(file, (o) => {
      o.position.set(sign(side) * 11.54, -2.5, LANE_Z[lane]);
      o.quaternion.copy(side === 0 ? new Quaternion(-Math.SQRT1_2, 0, 0, Math.SQRT1_2) : new Quaternion(0, Math.SQRT1_2, Math.SQRT1_2, 0));
      o.scale.set(0.99, 0.78, 1);
    });
    if (ok || this.dead) return;
    const map = this.paint(512, 236, (g) => { g.translate(0, 236); g.rotate(-Math.PI / 2); this.art.cover(g, `Landscape_${land}1`, 0, 0, 236, 512); });
    const tile = new Mesh(new BoxGeometry(22.8, 1, HALF_LANE * 2 - 0.5), [0, 1, 2, 3, 4, 5].map((i) => new MeshBasicMaterial(i === 2 ? { map } : { color: INK })));
    tile.position.set(sign(side) * 11.54, GROUND - 0.5, LANE_Z[lane]);
    this.scene.add(tile);
  }
  private async opponent(): Promise<void> {
    const seat = this.index?.leaders[this.quest.leader];
    if (!seat) return;
    const sit = (o: Object3D, x: number, y: number) => { o.position.set(-(67 - x), -51 + y, 0); o.rotation.y = Math.PI / 2; };
    if (seat.chair) void this.place(this.index!.arenas[this.quest.place]?.[2], (o) => sit(o, seat.chairX, seat.chairY));
    const m = await this.model(seat.file);
    if (!m || this.dead) return;
    const o = clone(m.scene);
    sit(o, seat.x, seat.y);
    this.scene.add(o);
    this.foe = { mixer: new AnimationMixer(o), clips: new Map(m.clips.map((c) => [c.name, c])), current: null, stuck: false };
    this.mixers.add(this.foe.mixer);
    this.foe.mixer.addEventListener('finished', () => { if (!this.foe!.stuck) this.act('idle'); });
    this.act('idle');
    this.foe.mixer.update(0);
  }
  private act(name: string): void {
    const f = this.foe, clip = f?.clips.get(name);
    if (!f || !clip) return;
    const next = f.mixer.clipAction(clip);
    if (next === f.current) return;
    next.reset();
    if (name !== 'idle') { next.setLoop(LoopOnce, 1); next.clampWhenFinished = true; }
    next.play();
    if (f.current) next.crossFadeFrom(f.current, 0.25, false);
    f.current = next;
  }
  /** Lets the seated opponent react. */
  mood(m: Mood): void {
    if (!this.foe || this.foe.stuck || calm.matches) return;
    this.act(m);
    if (m === 'defeated') this.foe.stuck = true;
  }

  // ---- pieces ----
  /** Adds and removes pieces until the scene matches the battle. */
  sync(quiet = false): void {
    const wanted = new Map<string, { card: Card; side: Side; lane: number }>();
    this.battle.players.forEach((p, s) => p.lanes.forEach((l, lane) => {
      const side = s as Side;
      if (l.creature) wanted.set(`${side}${lane}`, { card: l.creature, side, lane });
      if (l.building) wanted.set(`${side}${lane}b`, { card: l.building, side, lane });
      this.shades[side][lane].visible = l.disabled;
    }));
    for (const [key, a] of this.actors) if (wanted.get(key)?.card.uid !== a.uid) { this.actors.delete(key); this.leave(a); }
    for (const [key, w] of wanted) if (!this.actors.has(key)) this.enter(key, w.card, w.side, w.lane, quiet);
  }
  private enter(key: string, card: Card, side: Side, lane: number, quiet: boolean): void {
    const building = key.endsWith('b'), slot = new Group(), body = new Group();
    slot.position.set(sign(side) * (building ? BUILDING_X : CREATURE_X), GROUND, LANE_Z[lane]);
    const blob = new Mesh(this.flat, new MeshBasicMaterial({ map: this.shadow, transparent: true, depthWrite: false }));
    blob.position.y = 0.25;
    slot.add(blob, body);
    this.scene.add(slot);
    const actor: Actor = { uid: card.uid, side, lane, slot, body, mixer: null, height: 6, width: 5 };
    this.actors.set(key, actor);
    const file = this.index?.cards[card.def.id];
    void this.model(file).then((m) => {
      if (this.dead || !slot.parent) return;
      if (m) {
        const o = clone(m.scene), size = m.box.getSize(new Vector3());
        // Creatures share one scale; only extreme sizes are adjusted.
        const k = building ? Math.min(1.25, 9 / Math.max(size.x, size.z)) : Math.min(1.75, 9.5 / size.x, 8.5 / size.y) * (size.y < 2.4 ? 1.25 : 1);
        o.scale.multiplyScalar(k);
        body.rotation.y = (-sign(side) * Math.PI) / 2;
        body.add(o);
        actor.height = m.box.max.y * k; actor.width = Math.max(3, size.x * k);
        blob.scale.set(Math.max(3, size.z * k * 1.5), 1, actor.width * 1.15);
        const idle = m.clips.find((c) => c.name === 'idle'), intro = m.clips.find((c) => c.name === 'intro');
        if (idle) {
          const mixer = new AnimationMixer(o), wait = mixer.clipAction(idle);
          if (intro && !quiet && !calm.matches) {
            const start = mixer.clipAction(intro).setLoop(LoopOnce, 1);
            start.clampWhenFinished = true; start.play();
            mixer.addEventListener('finished', () => wait.reset().play().crossFadeFrom(start, 0.2, false));
          } else { wait.play(); wait.time = Math.random() * idle.duration; }
          mixer.update(0);
          actor.mixer = mixer; this.mixers.add(mixer);
        }
      } else {
        const w = building ? 4.6 : 5.6, h = (w * 479) / 338, face = new CanvasTexture(this.art.card(card.def, 190, !building));
        face.colorSpace = SRGBColorSpace; face.anisotropy = 4;
        const edge = new MeshBasicMaterial({ color: INK }), front = new MeshBasicMaterial({ map: face });
        const board = new Mesh(new BoxGeometry(0.3, h, w), [front, edge, edge, edge, edge, edge]);
        board.position.y = h / 2; board.rotation.z = 0.22; // leans back a little, facing the player
        body.add(board);
        actor.height = h; actor.width = w;
        blob.scale.set(3.4, 1, w * 1.2);
      }
      if (quiet || calm.matches) return;
      this.tween(420, (t) => { const k = easeOut(t); body.scale.setScalar(0.2 + 0.8 * k); body.position.y = (1 - k) * 9; }, () => this.burst(slot.position, '#fff3c4', 5));
    });
  }
  private leave(a: Actor): void {
    const gone = () => {
      a.slot.removeFromParent();
      if (a.mixer) { a.mixer.stopAllAction(); this.mixers.delete(a.mixer); }
    };
    if (calm.matches) { gone(); return; }
    this.burst(a.slot.position.clone().setY(GROUND + a.height * 0.5), '#ffffff', 9);
    const turn = a.body.rotation.y;
    this.tween(460, (t) => { a.body.scale.setScalar(Math.max(0.01, 1 - t * t)); a.body.rotation.y = turn + t * 5; a.body.position.y = t * 2.5; }, gone);
  }
  private tween(length: number, step: (t: number) => void, end?: () => void): void {
    this.tweens.push({ start: performance.now(), length, step, end });
    step(0);
  }
  private burst(at: Vector3, color: string, count: number): void {
    const parts = Array.from({ length: count }, (_, i) => {
      const s = new Sprite(new SpriteMaterial({ map: this.spark, color, transparent: true, depthWrite: false })), a = (i / count) * Math.PI * 2;
      s.position.copy(at); this.scene.add(s);
      return { s, dir: new Vector3(1.2, 2 + Math.sin(a) * 4, Math.cos(a) * 5) };
    });
    this.tween(430, (t) => parts.forEach(({ s, dir }) => { s.position.copy(at).addScaledVector(dir, easeOut(t)); s.scale.setScalar(1.6 * (1 - t) + 0.01); s.material.opacity = 1 - t; }),
      () => parts.forEach(({ s }) => { s.removeFromParent(); s.material.dispose(); }));
  }
  /** Plays a movement for a creature. An undefended attack runs all the way to the opponent. */
  move(side: Side, lane: number, kind: Move): void {
    const a = this.actors.get(`${side}${lane}`);
    if (!a || calm.matches) return;
    const { body } = a, reach = this.actors.has(`${foeOf(side)}${lane}`) ? 7.5 : 15;
    if (kind === 'lunge') this.tween(520, (t) => { const k = t < 0.32 ? easeOut(t / 0.32) : 1 - ease((t - 0.32) / 0.68); body.position.x = -sign(side) * reach * k; body.position.y = Math.sin(Math.min(1, t / 0.32) * Math.PI) * 2.4; }, () => body.position.set(0, 0, 0));
    if (kind === 'shake') { this.burst(a.slot.position.clone().add(new Vector3(1.5, a.height * 0.55, 0)), '#ffcf33', 7); this.tween(340, (t) => { body.position.z = Math.sin(t * 28) * 0.8 * (1 - t); body.position.x = sign(side) * Math.sin(t * Math.PI) * 1.4; }, () => body.position.set(0, 0, 0)); }
    if (kind === 'pop') { const turn = (-sign(side) * Math.PI) / 2, model = body.rotation.y !== 0; this.tween(620, (t) => { body.position.y = Math.sin(t * Math.PI) * 3; if (model) body.rotation.y = turn + ease(t) * Math.PI * 2; }, () => { body.position.y = 0; if (model) body.rotation.y = turn; }); }
  }

  // ---- camera ----
  resize(w: number, h: number, view: Rect, portrait: boolean): void {
    this.W = w; this.H = h; this.view = view; this.portrait = portrait;
    this.renderer.setPixelRatio(dpr());
    this.renderer.setSize(w, h, false);
    this.goal = this.wanted(); this.from = null;
    this.apply(this.goal);
  }
  /** Moves in on one lane for the battle ring; null returns to the whole table. */
  focus(lane: number | null, ringOnRight = false): void {
    if (lane === (this.focused?.lane ?? null)) return;
    this.focused = lane === null ? null : { lane, right: ringOnRight };
    this.from = { eye: this.pose.eye.clone(), at: this.pose.at.clone(), shift: this.pose.shift.clone() };
    this.goal = this.wanted(); this.moveStart = performance.now(); this.moveLength = calm.matches ? 1 : 480;
  }
  private wanted(): Pose {
    const { view, portrait } = this, points: Vector3[] = [], f = this.focused;
    const box = (x: number, y0: number, y1: number, z: number) => { for (const s of [1, -1]) for (const y of [y0, y1]) points.push(new Vector3(x, y, z * s)); };
    if (f) {
      for (const x of [-CREATURE_X - 3, CREATURE_X + 5]) for (const y of [GROUND - 2, 7]) for (const z of [-HALF_LANE, HALF_LANE]) points.push(new Vector3(x, y, LANE_Z[f.lane] + z));
      const half = { x: view.x + (f.right ? 0 : view.w * 0.48), y: view.y, w: view.w * 0.52, h: view.h };
      return this.fit(points, new Vector3(1, portrait ? 0.62 : 0.5, f.right ? -0.42 : 0.42), half);
    }
    box(BOARD_X, GROUND, GROUND, 21.6); box(-BOARD_X, GROUND, 5, 21.6);
    return this.fit(points, new Vector3(1, portrait ? 0.85 : 0.44, 0), view);
  }
  /** Finds the closest camera along a direction that shows all points inside a part of the screen. */
  private fit(points: Vector3[], dir: Vector3, r: Rect): Pose {
    dir.normalize();
    const at = new Box3().setFromPoints(points).getCenter(new Vector3()), eye = new Vector3(), p = new Vector3(), cam = this.camera;
    cam.clearViewOffset(); cam.aspect = this.W / this.H; cam.updateProjectionMatrix();
    const measure = (d: number) => {
      cam.position.copy(eye.copy(at).addScaledVector(dir, d)); cam.lookAt(at); cam.updateMatrixWorld();
      const b = [Infinity, Infinity, -Infinity, -Infinity];
      for (const q of points) { p.copy(q).project(cam); const x = ((p.x + 1) / 2) * this.W, y = ((1 - p.y) / 2) * this.H; b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y); }
      return b;
    };
    let near = 26, far = 900;
    for (let i = 0; i < 24; i++) { const mid = (near + far) / 2, b = measure(mid); if (b[2] - b[0] > r.w * 0.97 || b[3] - b[1] > r.h * 0.97) near = mid; else far = mid; }
    const b = measure(far);
    this.apply(this.pose);
    return { eye, at, shift: new Vector2(r.x + r.w / 2 - (b[0] + b[2]) / 2, r.y + r.h / 2 - (b[1] + b[3]) / 2) };
  }
  private apply(p: Pose): void {
    this.pose = p;
    this.camera.aspect = this.W / this.H;
    this.camera.position.copy(p.eye); this.camera.lookAt(p.at);
    this.camera.setViewOffset(this.W, this.H, -p.shift.x, -p.shift.y, this.W, this.H);
    this.camera.updateMatrixWorld();
  }
  private project(x: number, y: number, z: number): [number, number] {
    const p = new Vector3(x, y, z).project(this.camera);
    return [((p.x + 1) / 2) * this.W, ((1 - p.y) / 2) * this.H];
  }
  /** Screen position for text at a creature's middle. */
  centre(side: Side, lane: number): [number, number] { return this.project(sign(side) * CREATURE_X, GROUND + (this.actors.get(`${side}${lane}`)?.height ?? 5) * 0.6, LANE_Z[lane]); }
  /** Screen position and width for a creature's attack and defense label: in front of ours, above theirs so it hides nothing. */
  label(side: Side, lane: number): { x: number; y: number; w: number } {
    const px = side === 0 ? CREATURE_X + 4.6 : -CREATURE_X, up = side === 0 ? 0 : (this.actors.get(`1${lane}`)?.height ?? 5) + 1.3, [x, y] = this.project(px, GROUND + up, LANE_Z[lane]);
    return { x, y, w: Math.abs(this.project(px, GROUND, LANE_Z[lane] - 1)[0] - this.project(px, GROUND, LANE_Z[lane] + 1)[0]) * 4.6 };
  }

  // ---- input ----
  /** Lane under a point. `ground` ignores standing pieces, for dropping cards. */
  pick(x: number, y: number, ground = false): { side: Side; lane: number } | null {
    if (!ground) {
      let best: Actor | null = null;
      for (const a of this.actors.values()) {
        const { x: ax, z } = a.slot.position, foot = this.project(ax, GROUND, z), head = this.project(ax, GROUND + a.height, z), half = Math.abs(this.project(ax, GROUND, z - a.width / 2)[0] - foot[0]);
        if (Math.abs(x - foot[0]) <= half && y <= foot[1] && y >= head[1] && (!best || ax > best.slot.position.x)) best = a;
      }
      if (best) return { side: best.side, lane: best.lane };
    }
    const ray = new Raycaster(), hit = new Vector3();
    ray.setFromCamera(new Vector2((x / this.W) * 2 - 1, 1 - (y / this.H) * 2), this.camera);
    if (!ray.ray.intersectPlane(new Plane(new Vector3(0, 1, 0), -GROUND), hit) || Math.abs(hit.x) > BOARD_X + 1) return null;
    const lane = LANE_Z.findIndex((z) => Math.abs(hit.z - z) <= HALF_LANE + 0.3);
    return lane < 0 ? null : { side: hit.x >= 0 ? 0 : 1, lane };
  }
  highlight(tiles: { side: Side; lane: number; color: string }[]): void {
    for (const row of this.glows) for (const g of row) g.visible = false;
    for (const { side, lane, color } of tiles) { const g = this.glows[side][lane]; g.visible = true; g.material.color.set(color); }
  }

  // ---- drawing ----
  /** True while something other than idle animation is moving. */
  get busy(): boolean { return this.tweens.length > 0 || this.from !== null; }
  /** Draws one frame. Returns true when projected positions changed. */
  render(now: number): boolean {
    const dt = Math.min(0.1, (now - this.last) / 1000); this.last = now;
    let moved = false;
    if (this.from) {
      const t = Math.min(1, (now - this.moveStart) / this.moveLength), k = ease(Math.max(0, t)), a = this.from, b = this.goal;
      this.apply({ eye: a.eye.clone().lerp(b.eye, k), at: a.at.clone().lerp(b.at, k), shift: a.shift.clone().lerp(b.shift, k) });
      if (t >= 1) this.from = null;
      moved = true;
    }
    if (!calm.matches) for (const m of this.mixers) m.update(dt);
    const live = this.tweens; this.tweens = [];
    for (const t of live) {
      const k = (now - t.start) / t.length;
      if (k >= 1) { t.step(1); t.end?.(); } else { t.step(Math.max(0, k)); this.tweens.push(t); }
    }
    const pulse = calm.matches ? 1 : 0.72 + 0.28 * Math.sin(now / 190);
    for (const row of this.glows) for (const g of row) if (g.visible) g.material.opacity = pulse;
    this.renderer.render(this.scene, this.camera);
    return moved;
  }
  destroy(): void {
    this.dead = true;
    const drop = (root: Object3D) => root.traverse((o) => {
      if (!(o instanceof Mesh || o instanceof Sprite)) return;
      o.geometry.dispose();
      for (const m of [o.material].flat() as (Material & { map?: Texture | null })[]) { m.map?.dispose(); m.dispose(); }
    });
    drop(this.scene);
    for (const m of this.models.values()) void m.then((x) => x && drop(x.scene));
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.canvas.remove();
  }
}
