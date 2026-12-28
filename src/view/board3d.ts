import {
  AnimationMixer, Color, Group, LoopOnce, Mesh, MeshBasicMaterial, PerspectiveCamera, Plane, Raycaster, Scene, Vector2, Vector3, WebGLRenderer,
  type AnimationAction, type AnimationClip, type PlaneGeometry,
} from 'three';
import { foeOf, type Battle } from '../engine/battle';
import { LANES, type Card, type QuestDef, type Side } from '../engine/types';
import { dpr, INK, roundRect, type Assets } from './assets';
import { applyPose, calm, dispose, ease, easeOut, fitPose, FLAT, GROUND, HALF_LANE, LAND_X, landscape, LANE_Z, Library, mixPose, paint, piece, seatLeader, shadow, Tweens, woodTable, type Pose } from './kit3d';
import type { Rect } from './layout';

export type Mood = 'play' | 'happy' | 'sad' | 'defeated';
export type Move = 'lunge' | 'shake' | 'pop';
interface Actor { uid: number; side: Side; lane: number; slot: Group; body: Group; turn: number; mixer: AnimationMixer | null; height: number; width: number }

const CREATURE_X = 6.4, BUILDING_X = 17.6, BOARD_X = 23;
const sign = (side: Side): number => (side === 0 ? 1 : -1);

/** The duel as a 3D scene. It only shows state: rules, input and text stay in BattleScreen. */
export class Board3D {
  readonly canvas = document.createElement('canvas');
  /** Set when the graphics context is gone for good and the caller should go back to 2D. */
  onLost: (() => void) | null = null;
  private renderer: WebGLRenderer;
  private scene = new Scene();
  private camera = new PerspectiveCamera(36, 1, 2, 2400);
  private lib = new Library();
  private tweens = new Tweens();
  private actors = new Map<string, Actor>();
  private mixers = new Set<AnimationMixer>();
  private glows: Mesh<PlaneGeometry, MeshBasicMaterial>[][] = [[], []];
  private shades: Mesh[][] = [[], []];
  private foe: { mixer: AnimationMixer; clips: Map<string, AnimationClip>; current: AnimationAction | null; stuck: boolean } | null = null;
  private W = 1; private H = 1; private view: Rect = { x: 0, y: 0, w: 1, h: 1 }; private portrait = false;
  private pose: Pose = { eye: new Vector3(40, 30, 0), at: new Vector3(), shift: new Vector2() };
  private from: Pose | null = null; private goal: Pose = this.pose; private moveStart = 0; private moveLength = 1;
  private focused: { lane: number; right: boolean } | null = null;
  private last = 0;

  constructor(private art: Assets, private battle: Battle, private quest: QuestDef) {
    this.canvas.className = 'board scene';
    this.renderer = new WebGLRenderer({ canvas: this.canvas, antialias: true, powerPreference: 'low-power' });
    this.canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); if (!this.lib.dead) this.onLost?.(); });
    this.scene.background = new Color('#33223d');
    const frame = paint(256, 128, (g) => { g.lineWidth = 12; g.strokeStyle = '#fff'; roundRect(g, 8, 8, 240, 112, 16); g.stroke(); g.globalAlpha = 0.2; g.fillStyle = '#fff'; g.fill(); });
    for (const side of [0, 1] as Side[]) for (let lane = 0; lane < LANES; lane++) {
      const plane = (material: MeshBasicMaterial, y: number) => {
        const m = new Mesh(FLAT, material);
        m.position.set(sign(side) * LAND_X, y, LANE_Z[lane]); m.scale.set(23.4, 1, HALF_LANE * 2); m.visible = false;
        this.scene.add(m);
        return m;
      };
      this.glows[side].push(plane(new MeshBasicMaterial({ map: frame, transparent: true, depthWrite: false }), GROUND + 0.35));
      this.shades[side].push(plane(new MeshBasicMaterial({ color: INK, transparent: true, opacity: 0.62, depthWrite: false }), GROUND + 0.3));
    }
  }

  // ---- loading ----
  /** Resolves once the table is set. Cards that are not in play yet keep loading behind it. */
  async load(): Promise<void> {
    await this.lib.open();
    const { players } = this.battle;
    await Promise.all([this.arena(), this.opponent(), ...players.flatMap((p, side) => p.lanes.map((l, i) => landscape(this.lib, this.art, this.scene, side === 0, i, l.land)))]);
    if (this.lib.dead) return;
    this.sync(true);
    void this.preload([...players[0].hand, ...players[1].hand, ...players[0].deck, ...players[1].deck]);
  }
  /** Fetches card models a few at a time so they do not compete with each other. */
  private async preload(cards: Card[]): Promise<void> {
    const queue = [...new Set(cards.filter((c) => c.def.type !== 'spell').map((c) => c.def.id))];
    await Promise.all([0, 1, 2].map(async () => { for (let id = queue.shift(); id && !this.lib.dead; id = queue.shift()) await this.lib.model(this.lib.index?.cards[id]); }));
  }
  private async arena(): Promise<void> {
    const { lib, scene } = this, [room, table] = lib.index?.arenas[this.quest.place] ?? [];
    const done = await Promise.all([lib.place(scene, table), lib.place(scene, room), lib.place(scene, 'a_board', (o) => { o.rotation.y = Math.PI; })]);
    for (const p of done) {
      const loop = p?.model.clips.find((c) => c.name === 'loop');
      if (loop) { const mixer = new AnimationMixer(p!.object); mixer.clipAction(loop).play(); mixer.update(0); this.mixers.add(mixer); }
    }
    if (!done[0] && !lib.dead) scene.add(woodTable());
  }
  private async opponent(): Promise<void> {
    const p = await seatLeader(this.lib, this.scene, this.quest.leader, this.lib.index?.arenas[this.quest.place]?.[2]);
    if (!p) return;
    this.foe = { mixer: new AnimationMixer(p.object), clips: new Map(p.model.clips.map((c) => [c.name, c])), current: null, stuck: false };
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
    for (const [key, w] of wanted) if (!this.actors.has(key)) void this.enter(key, w.card, w.side, w.lane, quiet);
  }
  private async enter(key: string, card: Card, side: Side, lane: number, quiet: boolean): Promise<void> {
    const slot = new Group();
    slot.position.set(sign(side) * (key.endsWith('b') ? BUILDING_X : CREATURE_X), GROUND, LANE_Z[lane]);
    this.scene.add(slot);
    const actor: Actor = { uid: card.uid, side, lane, slot, body: new Group(), turn: 0, mixer: null, height: 6, width: 5 };
    this.actors.set(key, actor);
    const p = await piece(this.lib, this.art, card.def, !quiet, true), { body } = p;
    if (this.lib.dead || !slot.parent) return;
    // Models face the other side of the table; standing cards face the player so they can be read.
    actor.turn = body.rotation.y = ((p.real ? -sign(side) : 1) * Math.PI) / 2;
    actor.body = body; actor.height = p.height; actor.width = p.width; actor.mixer = p.mixer;
    if (p.mixer) this.mixers.add(p.mixer);
    slot.add(shadow(Math.max(3, p.depth * 1.5), p.width * 1.15), body);
    if (quiet || calm.matches) return;
    this.tweens.add(420, (t) => { const k = easeOut(t); body.scale.setScalar(0.2 + 0.8 * k); body.position.y = (1 - k) * 9; }, () => this.tweens.burst(this.scene, slot.position, '#fff3c4', 5));
  }
  private leave(a: Actor): void {
    const gone = () => {
      a.slot.removeFromParent();
      if (a.mixer) { a.mixer.stopAllAction(); this.mixers.delete(a.mixer); }
    };
    if (calm.matches) { gone(); return; }
    this.tweens.burst(this.scene, a.slot.position.clone().setY(GROUND + a.height * 0.5), '#ffffff', 9);
    this.tweens.add(460, (t) => { a.body.scale.setScalar(Math.max(0.01, 1 - t * t)); a.body.rotation.y = a.turn + t * 5; a.body.position.y = t * 2.5; }, gone);
  }
  /** Plays a movement for a creature. An undefended attack runs all the way to the opponent. */
  move(side: Side, lane: number, kind: Move): void {
    const a = this.actors.get(`${side}${lane}`);
    if (!a || calm.matches) return;
    const { body } = a, reach = this.actors.has(`${foeOf(side)}${lane}`) ? 7.5 : 15, rest = () => { body.position.set(0, 0, 0); };
    if (kind === 'lunge') this.tweens.add(520, (t) => { const k = t < 0.32 ? easeOut(t / 0.32) : 1 - ease((t - 0.32) / 0.68); body.position.x = -sign(side) * reach * k; body.position.y = Math.sin(Math.min(1, t / 0.32) * Math.PI) * 2.4; }, rest);
    if (kind === 'shake') { this.tweens.burst(this.scene, a.slot.position.clone().add(new Vector3(1.5, a.height * 0.55, 0)), '#ffcf33', 7); this.tweens.add(340, (t) => { body.position.z = Math.sin(t * 28) * 0.8 * (1 - t); body.position.x = sign(side) * Math.sin(t * Math.PI) * 1.4; }, rest); }
    if (kind === 'pop') this.tweens.add(620, (t) => { body.position.y = Math.sin(t * Math.PI) * 3; body.rotation.y = a.turn + ease(t) * Math.PI * 2; }, () => { body.position.y = 0; body.rotation.y = a.turn; });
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
    this.from = this.pose;
    this.goal = this.wanted(); this.moveStart = performance.now(); this.moveLength = calm.matches ? 1 : 480;
  }
  private wanted(): Pose {
    const { view, portrait } = this, points: Vector3[] = [], f = this.focused;
    const fit = (dir: Vector3, r: Rect) => { const p = fitPose(this.camera, points, dir, r, this.W, this.H); this.apply(this.pose); return p; };
    if (f) {
      for (const x of [-CREATURE_X - 3, CREATURE_X + 5]) for (const y of [GROUND - 2, 7]) for (const z of [-HALF_LANE, HALF_LANE]) points.push(new Vector3(x, y, LANE_Z[f.lane] + z));
      return fit(new Vector3(1, portrait ? 0.62 : 0.5, f.right ? -0.42 : 0.42), { x: view.x + (f.right ? 0 : view.w * 0.48), y: view.y, w: view.w * 0.52, h: view.h });
    }
    for (const z of [21.6, -21.6]) points.push(new Vector3(BOARD_X, GROUND, z), new Vector3(-BOARD_X, GROUND, z), new Vector3(-BOARD_X, 5, z));
    return fit(new Vector3(1, portrait ? 0.85 : 0.44, 0), view);
  }
  private apply(p: Pose): void { this.pose = p; applyPose(this.camera, p, this.W, this.H); }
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
  get busy(): boolean { return this.tweens.active || this.from !== null; }
  /** Draws one frame. Returns true when projected positions changed. */
  render(now: number): boolean {
    const dt = Math.min(0.1, (now - this.last) / 1000); this.last = now;
    let moved = false;
    if (this.from) {
      const t = Math.min(1, (now - this.moveStart) / this.moveLength);
      this.apply(mixPose(this.from, this.goal, ease(Math.max(0, t))));
      if (t >= 1) this.from = null;
      moved = true;
    }
    if (!calm.matches) for (const m of this.mixers) m.update(dt);
    this.tweens.run(now);
    const pulse = calm.matches ? 1 : 0.72 + 0.28 * Math.sin(now / 190);
    for (const row of this.glows) for (const g of row) if (g.visible) g.material.opacity = pulse;
    this.renderer.render(this.scene, this.camera);
    return moved;
  }
  destroy(): void {
    this.lib.dispose();
    dispose(this.scene);
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.canvas.remove();
  }
}
