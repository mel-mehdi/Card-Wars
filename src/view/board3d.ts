import { AnimationMixer, Box3, Color, Group, Mesh, MeshBasicMaterial, PerspectiveCamera, Plane, PlaneGeometry, Raycaster, Scene, ShaderMaterial, SkinnedMesh, Vector2, Vector3, type Object3D } from 'three';
import { foeOf, type Battle } from '../engine/battle';
import { LANES, type Card, type CardDef, type Land, type QuestDef, type RingResult, type Side } from '../engine/types';
import { INK, roundRect, TINT, type Assets } from './assets';
import { air, Effects } from './effects';
import { Hand3D } from './hand3d';
import { sfx } from './sound';
import { applyPose, calm, dispose, ease, easeOut, fitPose, FLAT, GROUND, HALF_LANE, LAND_X, landscape, LANE_Z, Library, mixPose, paint, piece, seatLeader, shadow, Tweens, woodTable, type Pose } from './kit3d';
import type { Rect } from './layout';
import { rig, TIME, type Rig, type Skin } from './look';
import { Hero, Puppet, type Mood } from './motion';
import { Pipeline } from './render';
import { dressPlace, Fields } from './scenery';
import { Tabletop } from './tabletop';

export type { Mood };
/** What happened to a creature, for its reaction. */
export type React = 'hit' | 'burn' | 'block' | 'counter' | 'heal' | 'buff' | 'debuff' | 'floop';
interface Actor { uid: number; def: CardDef; side: Side; lane: number; slot: Group; puppet: Puppet | null; mixer: AnimationMixer | null; skin: Skin | null; height: number; width: number; depth: number; building: boolean; landed: boolean }

/** Light that a spell of each kind throws over the room. */
const MOOD: Record<string, string> = { Corn: '#ffb52e', Plains: '#3a8dff', Swamp: '#57b04a', Sand: '#ff7a2e', Cotton: '#ff7fc0', Universal: '#ff4a26' };
const CREATURE_X = 6.4, BUILDING_X = 17.6, BOARD_X = 23;
const sign = (side: Side): number => (side === 0 ? 1 : -1);

/** The duel as a 3D scene. It only shows state: rules, input and text stay in BattleScreen. */
export class Board3D {
  readonly canvas = document.createElement('canvas');
  readonly hand: Hand3D;
  readonly fx: Effects;
  /** Set when the graphics context is gone for good and the caller should go back to 2D. */
  onLost: (() => void) | null = null;
  private pipe: Pipeline; private light: Rig;
  private scene = new Scene();
  private top: Tabletop; private fields: Fields | null = null;
  private camera = new PerspectiveCamera(36, 1, 2, 2400);
  private lib = new Library();
  private tweens = new Tweens();
  private actors = new Map<string, Actor>(); private leaving = new Set<Actor>();
  private mixers = new Set<AnimationMixer>();
  private glows: Mesh<PlaneGeometry, MeshBasicMaterial>[][] = [[], []];
  private shades: Mesh[][] = [[], []];
  private foe: Hero | null = null; private seat: { object: Object3D; y: number; x: number; top: number } | null = null;
  private W = 1; private H = 1; private view: Rect = { x: 0, y: 0, w: 1, h: 1 }; private portrait = false;
  private pose: Pose = { eye: new Vector3(40, 30, 0), at: new Vector3(), shift: new Vector2() };
  private from: Pose | null = null; private goal: Pose = this.pose; private moveStart = 0; private moveLength = 1;
  private focused: { lane: number; right: boolean } | null = null;
  /** Camera movement on top of its place: a shake that dies away, a push towards the action, and the player's own zoom. */
  private shake = 0; private push = { now: 0, goal: 0, at: new Vector3() }; private zoom = { now: 0, goal: 0, at: new Vector3() }; private nudged = false;
  private gloom = { now: 0, goal: 0 }; private fear = { now: 0, goal: 0 }; private leans = 0; private floods = 0; private close = false; private duels = 0;
  private over = false; private freeze = 0; private lastHit: { power: number; crit: boolean } = { power: 1, crit: false };
  private last = 0;

  constructor(private art: Assets, private battle: Battle, private quest: QuestDef) {
    this.canvas.className = 'board scene';
    this.pipe = new Pipeline(this.canvas);
    this.light = rig(this.scene, quest.place, this.pipe.shadowSize);
    this.pipe.onTier = () => { this.light.resize(this.pipe.shadowSize); this.pipe.size(this.W, this.H); };
    this.canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); if (!this.lib.dead) this.onLost?.(); });
    this.scene.background = new Color('#33223d');
    this.hand = new Hand3D(art);
    this.fx = new Effects(this.scene, this.lib);
    this.top = new Tabletop(this.scene, art, this.tweens);
    const frame = paint(256, 128, (g) => { g.lineWidth = 9; g.strokeStyle = '#fff'; g.shadowColor = '#fff'; g.shadowBlur = 16; roundRect(g, 14, 14, 228, 100, 14); g.stroke(); g.stroke(); g.shadowBlur = 0; g.globalAlpha = 0.16; g.fillStyle = '#fff'; g.fill(); });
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
    this.fx.open();
    const { players } = this.battle;
    await Promise.all([this.arena(), this.opponent(), ...players.flatMap((p, side) => p.lanes.map((l, i) => landscape(this.lib, this.art, this.scene, side === 0, i, l.land)))]);
    if (this.lib.dead) return;
    if (this.lib.index) this.fields = new Fields(this.scene, players.map((p) => p.lanes.map((l) => l.land)));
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
    if (lib.dead) return;
    const plain = done[0] ? null : woodTable(); if (plain) scene.add(plain);
    this.top.settle(done[0]?.object ?? plain);
    if (!calm.matches) scene.add(air(this.quest.place));
    if (done[1]) dressPlace(scene, done[1].object, this.quest.place);
  }
  private async opponent(): Promise<void> {
    const p = await seatLeader(this.lib, this.scene, this.quest.leader, this.lib.index?.arenas[this.quest.place]?.[2]);
    if (!p) return;
    this.foe = new Hero(p.object, p.model.clips, p.file);
    this.foe.update(0.4); // the first key of some clips is a folded pose
    p.object.updateMatrixWorld(true);
    let head: Object3D | undefined; p.object.traverse((o) => { if (/^Puppet_Head$/i.test(o.name)) head = o; if (o instanceof SkinnedMesh) o.skeleton.update(); });
    const box = new Box3().setFromObject(p.object, true), neck = head ? new Vector3().setFromMatrixPosition(head.matrixWorld) : new Vector3(-60, box.max.y, 0);
    this.seat = { object: p.object, y: p.object.position.y, x: neck.x, top: Math.min(box.max.y, neck.y + 14) };
    this.lower();
    const mount = this.top.seat(p.object); if (mount) this.foe.carry(mount, new Vector3(p.object.position.x + 17, GROUND + 3.2, -10.5));
  }
  /** Very tall opponents slide down in their chair until the picture shows their face. */
  private lower(): void {
    const s = this.seat; if (!s) return;
    const now = this.pose; this.apply(this.goal);
    let down = 0; while (down < 46 && this.project(s.x, s.top - down, 0)[1] < -16) down += 0.5;
    s.object.position.y = s.y - down; this.apply(now);
  }
  /** Lets the seated opponent react. */
  mood(m: Mood): void { this.foe?.mood(m); }

  // ---- pieces ----
  /** Adds and removes pieces until the scene matches the battle. */
  sync(quiet = false): void {
    const wanted = new Map<string, { card: Card; side: Side; lane: number }>();
    this.battle.players.forEach((p, s) => p.lanes.forEach((l, lane) => {
      const side = s as Side;
      if (l.creature) { wanted.set(`${side}${lane}`, { card: l.creature, side, lane }); const a = this.actors.get(`${side}${lane}`); if (a?.puppet && a.uid === l.creature.uid) a.puppet.tired = l.creature.flooped; }
      if (l.building) wanted.set(`${side}${lane}b`, { card: l.building, side, lane });
      this.shades[side][lane].visible = l.disabled;
    }));
    for (const [key, a] of this.actors) if (wanted.get(key)?.card.uid !== a.uid) { this.actors.delete(key); this.leave(a); }
    for (const [key, w] of wanted) if (!this.actors.has(key)) void this.enter(key, w.card, w.side, w.lane, quiet);
    this.top.sync(this.battle, quiet);
  }
  private async enter(key: string, card: Card, side: Side, lane: number, quiet: boolean): Promise<void> {
    const slot = new Group(), building = key.endsWith('b'), fresh = !quiet && !calm.matches;
    slot.position.set(sign(side) * (building ? BUILDING_X : CREATURE_X), GROUND, LANE_Z[lane]);
    this.scene.add(slot);
    const actor: Actor = { uid: card.uid, def: card.def, side, lane, slot, puppet: null, mixer: null, skin: null, height: 6, width: 5, depth: 4, building, landed: !fresh };
    this.actors.set(key, actor);
    // The card travels from the hand to its landscape while the model gets ready.
    const o = this.top.origin(side), flight = fresh ? this.hand.deliver(card.uid, card.def, side, this.project(o.x, o.y + 3, o.z), () => this.project(slot.position.x, GROUND + 2.5, slot.position.z)) : Promise.resolve();
    const [p] = await Promise.all([piece(this.lib, this.art, card.def, fresh, true), flight]), { body } = p;
    if (this.lib.dead || !slot.parent || !this.actors.has(key) || this.actors.get(key) !== actor) return;
    // Models face the other side of the table; standing cards face the player so they can be read.
    const turn = ((p.real ? -sign(side) : 1) * Math.PI) / 2;
    body.rotation.y = turn;
    Object.assign(actor, { landed: true, height: p.height, width: p.width, depth: p.depth, mixer: p.mixer, skin: p.skin }); this.nudged = true;
    slot.add(body);
    if (this.pipe.tier < 2 || !p.real) slot.add(shadow(Math.max(3, p.depth * 1.5), p.width * 1.15));
    actor.puppet = new Puppet(body, p.model ?? body, card.def.id, p.height, p.width, turn, building || !p.model, p.model || side === 1 ? 1 : -1);
    const land = this.landAt(side, lane);
    actor.puppet.onBeat = (b) => this.beat(actor, b, land);
    if (!building) actor.puppet.tired = !!this.battle.creatureAt(side, lane)?.flooped;
    if (!building) this.top.wipe(side, lane);
    if (!fresh) return;
    const { skin } = p, color = TINT[card.def.faction], big = Math.min(1.35, 0.75 + Math.max(p.width, p.depth) / 16);
    this.fx.summon(slot.position, color, this.landAt(side, lane), big);
    this.thump(slot.position, 0.35, 0.05);
    if (skin) { skin.gone.value = 1; this.tweens.add(building ? 900 : 620, (t) => { skin.gone.value = t >= 1 ? 0 : 1 - easeOut(t); }); }
    if (building) this.tweens.add(720, (t) => { const k = easeOut(Math.min(1, t * 1.25)); slot.position.y = GROUND - (1 - k) * p.height * 0.8; slot.position.z = LANE_Z[lane] + Math.sin(t * 60) * 0.12 * (1 - t); }, () => { slot.position.y = GROUND; slot.position.z = LANE_Z[lane]; this.fx.ground(slot.position, this.landAt(side, lane), 1.2, 8); this.thump(slot.position, 0.5, 0); sfx('land'); });
    else { actor.puppet?.play('arrive'); sfx('land'); this.glance(LANE_Z[lane]); }
    this.lean(slot.position.clone().setY(GROUND + p.height * 0.5), 0.07 + 0.03 * big, 0.75);
  }
  private landAt(side: Side, lane: number): Land { return this.battle.players[side].lanes[lane].land; }
  private beat(a: Actor, b: 'step' | 'land' | 'swing' | 'cast', land: Land): void {
    const at = this.middle(a), big = a.puppet?.weight ?? 1;
    if (b === 'swing' && a.puppet?.build !== 'cast') this.fx.trail(() => (a.slot.parent ? this.middle(a) : null), TINT[a.def.faction], a.height * 0.3);
    if (b === 'land') { this.fx.ground(at, land, 0.7 + big * 0.45, 7); this.thump(at, 0.3 * big, 0); }
    if (b === 'step') this.fx.ground(at, land, 0.55, 3);
  }
  private leave(a: Actor): void {
    const gone = () => {
      this.leaving.delete(a); a.slot.removeFromParent();
      if (a.mixer) a.mixer.stopAllAction();
      a.slot.traverse((o) => { if (o instanceof Mesh && a.skin) (o.material as MeshBasicMaterial).dispose(); });
    };
    if (calm.matches || !a.slot.children.length) { gone(); return; }
    this.leaving.add(a);
    const { skin } = a, color = TINT[a.def.faction], where = a.slot.position.clone();
    if (a.building || !a.puppet) {
      this.fx.after(0.12, () => this.fx.vanish(where, color, a.height, true)); this.thump(where, 0.8, 0);
      this.tweens.add(700, (t) => { a.slot.position.y = GROUND - ease(t) * a.height * 0.7; a.slot.position.z = where.z + Math.sin(t * 70) * 0.3 * (1 - t); a.slot.rotation.z = t * 0.12; if (skin) skin.gone.value = Math.max(0, t * 1.6 - 0.6); }, gone);
      return;
    }
    a.puppet.play('die');
    this.tweens.add(1150, (t) => { if (skin) { skin.gone.value = ease(Math.max(0, (t - 0.42) / 0.58)); skin.flash.value = Math.max(0, 0.75 - t * 5); } }, gone);
    this.fx.after(0.62, () => this.fx.vanish(this.middle(a).setY(GROUND), color, a.height * 0.7, false));
  }
  private middle(a: Actor, k = 0.5): Vector3 { const b = a.slot.children[0]?.position; return a.slot.position.clone().add(new Vector3(b?.x ?? 0, (b?.y ?? 0) + a.height * k, b?.z ?? 0)); }

  // ---- action ----
  /** Starts an attack and returns how many milliseconds pass until it lands. */
  attack(side: Side, lane: number, hit: RingResult, guard: RingResult): number {
    const a = this.actors.get(`${side}${lane}`), target = this.actors.get(`${foeOf(side)}${lane}`);
    if (!a?.puppet || calm.matches) return 150;
    const { puppet } = a, blocked = !!target && guard !== 'miss', crit = hit === 'crit', gap = target ? CREATURE_X * 2 - (a.depth + target.depth) * 0.36 : CREATURE_X * 2 + 4.5;
    puppet.play(hit === 'miss' ? 'miss' : 'attack', Math.max(2.5, gap));
    if (this.focused || crit) this.duel(lane, puppet.contact);
    this.lastHit = { power: Math.min(2, 0.8 * puppet.weight + (crit ? 0.6 : 0.15)), crit };
    const at = new Vector3(-sign(side) * 3, GROUND + 3, LANE_Z[lane]);
    this.push.goal = crit ? 0.13 : 0.075; this.push.at.copy(at); this.glance(LANE_Z[lane]);
    if (puppet.build === 'cast' && hit !== 'miss') {
      const to = target ? this.middle(target, 0.55) : new Vector3(-sign(side) * 21, GROUND + 5, LANE_Z[lane]);
      this.fx.after(puppet.contact * 0.62, () => this.fx.bolt(this.middle(a, 0.75).add(new Vector3(-sign(side) * a.depth * 0.5, 0, 0)), to, TINT[a.def.faction], puppet.contact * 0.36));
    }
    this.fx.after(puppet.contact, () => {
      this.push.goal = 0;
      if (hit === 'miss') return;
      this.freeze = crit ? 0.11 : 0.055;
      const spot = target ? this.middle(target, 0.52).add(new Vector3(sign(side) * target.depth * 0.3, 0, 0)) : new Vector3(-sign(side) * 20, GROUND + 4.5, LANE_Z[lane]);
      if (!blocked) { this.fx.impact(spot, TINT[a.def.faction], this.lastHit.power, crit); this.thump(spot, 0.55 * this.lastHit.power + (crit ? 0.7 : 0), 0); }
      if (!target) for (const other of this.actors.values()) if (other.side !== side && !other.building) other.puppet?.look(null);
    });
    return puppet.contact * 1000;
  }
  /** A creature answers what just happened to it. */
  react(side: Side, lane: number, kind: React): void {
    const a = this.actors.get(`${side}${lane}`);
    if (!a || calm.matches) return;
    const at = this.middle(a, 0.55), { skin, puppet } = a, color = TINT[a.def.faction];
    const flash = (c: string, k = 0.85, ms = 240) => { if (!skin) return; skin.tint.value.set(c); this.tweens.add(ms, (t) => { skin.flash.value = k * (1 - t) ** 2; }); };
    if (kind === 'hit') { flash('#ffffff'); puppet?.play('hit'); }
    if (kind === 'burn') { flash('#ff9a3a', 0.9, 700); puppet?.play('hit'); this.fx.flames(at, 0.7 + a.width / 14); this.thump(at, 0.9, 0); }
    if (kind === 'block' || kind === 'counter') { flash('#8fd8ff', 0.5); puppet?.play('block'); this.fx.shield(at.add(new Vector3(-sign(side) * a.depth * 0.6, 0, 0)), kind === 'counter'); this.thump(at, kind === 'counter' ? 0.8 : 0.4, 0); }
    if (kind === 'heal') { flash('#9dff9a', 0.5, 500); this.fx.heal(at); }
    if (kind === 'buff' || kind === 'debuff') { flash(kind === 'buff' ? '#ffe98a' : '#b98aff', 0.45, 450); this.fx.power(at, kind === 'buff'); }
    if (kind === 'floop') { puppet?.play('floop'); this.fx.floop(at, color, a.height); flash('#fff3b0', 0.4, 700); this.push.at.copy(at); this.push.goal = 0.06; this.fx.after(0.8, () => { this.push.goal = 0; }); this.glance(LANE_Z[lane]); }
  }
  /** A hero loses health. */
  wound(side: Side): void {
    if (calm.matches) return;
    if (side === 1) { this.mood('sad'); this.fx.stamp(new Vector3(-52, 6, 0), 'burst', '#ff6b5e', 8, 24, 0.35, { alpha: 0.7, bright: 1.4 }); this.thump(new Vector3(), 0.6, 0); }
    else { this.mood('happy'); this.thump(new Vector3(), 1.5, 0); }
  }
  cast(card: CardDef, side: Side): void {
    if (calm.matches) return;
    const at = new Vector3(-sign(side) * -4, GROUND + 6, 0), color = TINT[card.faction];
    this.flood(MOOD[card.faction] ?? '#a86bff', 0.72, 1.9);
    this.nudged = true;
    void this.hand.showSpell(card, side, () => { this.nudged = true; this.fx.spell(at, color); this.thump(at, 0.8, 0); });
  }
  /** Fills the room with coloured light for a while. */
  private flood(color: string, power: number, seconds: number): void {
    this.pipe.hue.set(color); this.gloom.goal = power;
    const id = ++this.floods; this.fx.after(seconds, () => { if (this.floods === id) this.gloom.goal = 0; });
  }
  /** Marks the spot where a creature was destroyed. */
  scorch(side: Side, lane: number): void {
    if (this.battle.creatureAt(side, lane)) return;
    const mark = () => { this.top.splat(side, lane, CREATURE_X); if (!calm.matches) this.fx.ink(new Vector3(sign(side) * CREATURE_X, GROUND, LANE_Z[lane])); };
    if (calm.matches) mark(); else this.fx.after(0.62, mark);
  }
  /** Drops the camera to the ground beside the fighters, with the opponent towering behind them, then returns. */
  private duel(lane: number, contact: number): void {
    if (this.portrait || this.over) return;
    const z = LANE_Z[lane], s = z > 0 ? -1 : 1, id = ++this.duels;
    this.close = true;
    this.travel({ eye: new Vector3(27, GROUND + 7.6, z + s * 9.5), at: new Vector3(-9, GROUND + 5.6, z + s * 0.6), shift: new Vector2((this.view.x + this.view.w / 2 - this.W / 2) * 0.7, 0) }, 330);
    this.fx.after(contact + 0.78, () => { if (this.duels !== id || !this.close) return; this.close = false; this.travel(this.wanted(), 520); });
  }
  /** The end of the duel: creatures cheer or hang their heads, and the camera moves in on the opponent. */
  finale(won: boolean): void {
    this.focused = null; this.over = true; this.fear.goal = 0; this.mood(won ? 'defeated' : 'happy');
    if (calm.matches) return;
    for (const a of this.actors.values()) if (!a.building) a.puppet?.play((a.side === 0) === won ? 'cheer' : 'slump');
    this.fx.finale(won);
    this.close = false; this.gloom.goal = 0;
    const cheering = [...this.actors.values()].some((a) => a.side === 0 && !a.building);
    if (won && cheering && !this.portrait) { this.rays(new Vector3(62, 4, 0), -1); this.travel({ eye: new Vector3(-27, GROUND + 12.5, 0), at: new Vector3(16, GROUND + 5.5, 0), shift: this.goal.shift.clone().setY(0) }, 1500); return; }
    if (!won) this.rays(new Vector3(-118, 6, 0), 1);
    this.travel({ eye: this.goal.eye.clone().lerp(new Vector3(-20, 14, 0), 0.34), at: this.goal.at.clone().lerp(new Vector3(-50, 6, 0), 0.6), shift: this.goal.shift }, 1600);
  }
  /** Turning rainbow beams behind the winner. */
  private rays(at: Vector3, face: number): void {
    const m = new Mesh(new PlaneGeometry(1, 1), new ShaderMaterial({ uniforms: { uTime: TIME, k: { value: 0 } }, transparent: true,
      vertexShader: 'varying vec2 p; void main(){ p = uv - .5; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
      fragmentShader: `uniform float uTime, k; varying vec2 p; vec3 hue(float h){ return clamp(abs(fract(h + vec3(0., .667, .333)) * 6. - 3.) - 1., 0., 1.); }
        void main(){ float a = atan(p.y, p.x) / 6.28318 + uTime * .035, n = floor(a * 21.), r = length(p) * 2.; vec3 c = pow(mix(vec3(1.), hue(n / 7.), .86), vec3(1.7)) * .85; float a_ = smoothstep(r, r + .12, k * 1.5); if (a_ < .02) discard; gl_FragColor = vec4(c, a_); }` }));
    m.position.copy(at); m.rotation.y = (face * Math.PI) / 2; m.scale.setScalar(face > 0 ? 300 : 210); m.renderOrder = -2; this.scene.add(m);
    this.tweens.add(900, (t) => { m.material.uniforms.k.value = easeOut(t); });
  }
  /** Leans the camera towards a spot for a moment, unless a fight already has it. */
  private lean(at: Vector3, amount: number, seconds: number): void {
    if (calm.matches || this.focused || this.close || this.over) return;
    const id = ++this.leans; this.push.at.copy(at); this.push.goal = amount;
    this.fx.after(seconds, () => { if (this.leans === id && this.push.goal === amount) this.push.goal = 0; });
  }
  /** Shows whose turn begins: a short lean towards the opponent for theirs. */
  turn(side: Side): void { if (side === 1 && this.seat) this.lean(new Vector3(this.seat.x + 12, 6, 0), 0.11, 0.95); }
  /** The edges of the picture redden while the player is nearly beaten. */
  peril(on: boolean): void { this.fear.goal = on && !this.over ? 1 : 0; }
  private glance(z: number): void {
    this.foe?.look(-z);
    for (const a of this.actors.values()) a.puppet?.look((z - LANE_Z[a.lane]) * sign(a.side));
    this.fx.after(1.5, () => { this.foe?.look(null); for (const a of this.actors.values()) a.puppet?.look(null); });
  }
  private thump(_at: Vector3, power: number, freeze: number): void { if (calm.matches) return; this.shake = Math.min(1.8, Math.max(this.shake, power)); this.freeze = Math.max(this.freeze, freeze); }

  // ---- camera ----
  resize(w: number, h: number, view: Rect, portrait: boolean): void {
    this.W = w; this.H = h; this.view = view; this.portrait = portrait;
    this.pipe.size(w, h); this.hand.size(w, h);
    this.goal = this.wanted(); this.from = null;
    this.apply(this.goal);
    if (!this.focused) this.lower();
  }
  private travel(to: Pose, length: number, from = this.pose): void { this.from = from; this.goal = to; this.moveStart = performance.now(); this.moveLength = calm.matches ? 1 : length; }
  /** Opens on the opponent's face, then settles over the table. */
  intro(): void {
    if (calm.matches || !this.foe) return;
    const z = 15, start: Pose = { eye: new Vector3(-22, 13, z), at: new Vector3(-62, 5, -2), shift: this.goal.shift.clone() };
    this.travel(this.goal, 2100, start);
    this.fields?.grow(0.9);
    this.apply(start);
    this.foe.mood('happy');
  }
  /** Moves in on one lane for the battle ring; null returns to the whole table. */
  focus(lane: number | null, ringOnRight = false): void {
    if (lane === (this.focused?.lane ?? null) && !this.close) return;
    this.close = false;
    this.focused = lane === null ? null : { lane, right: ringOnRight };
    if (lane !== null) this.zoom.goal = 0;
    this.travel(this.wanted(), 620);
  }
  /** The player's own zoom, 0 to 1, towards a point on the screen. */
  zoomBy(step: number, x: number, y: number): void {
    const before = this.zoom.goal; this.zoom.goal = this.focused ? 0 : Math.max(0, Math.min(1, before + step));
    const hit = this.ground(x, y); if (hit && (before < 0.02 || step > 0)) this.zoom.at.lerp(hit.clampLength(0, 20), before < 0.02 ? 1 : 0.35);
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
  /** Puts the camera at a pose plus shake, push and zoom. */
  private apply(p: Pose): void {
    this.pose = p;
    const eye = p.eye.clone(), at = p.at.clone(), { push, zoom } = this;
    if (zoom.now > 0.001) { eye.lerp(zoom.at, zoom.now * 0.42); at.lerp(zoom.at, zoom.now * 0.75); }
    if (push.now > 0.001) { eye.lerp(push.at, push.now); at.lerp(push.at, push.now * 1.6); }
    if (this.shake > 0.01) { const t = performance.now() / 1000, s = this.shake * this.shake * 0.5; eye.add(new Vector3(Math.sin(t * 61) * s * 0.4, Math.sin(t * 73 + 1) * s, Math.sin(t * 57 + 2) * s)); at.add(new Vector3(0, Math.sin(t * 67) * s * 0.5, Math.cos(t * 71) * s * 0.5)); }
    applyPose(this.camera, { eye, at, shift: p.shift }, this.W, this.H);
  }
  private project(x: number, y: number, z: number): [number, number] {
    const p = new Vector3(x, y, z).project(this.camera);
    return [((p.x + 1) / 2) * this.W, ((1 - p.y) / 2) * this.H];
  }
  /** False while a creature's card is still on its way to the lane. */
  landed(side: Side, lane: number): boolean { return !this.over && (this.actors.get(`${side}${lane}`)?.landed ?? true); }
  /** Screen position for text at a creature's middle. */
  centre(side: Side, lane: number): [number, number] { return this.project(sign(side) * CREATURE_X, GROUND + (this.actors.get(`${side}${lane}`)?.height ?? 5) * 0.6, LANE_Z[lane]); }
  /** Screen position and width for a creature's attack and defense label: in front of ours, above theirs so it hides nothing. */
  label(side: Side, lane: number): { x: number; y: number; w: number } {
    const px = side === 0 ? CREATURE_X + 4.6 : -CREATURE_X, up = side === 0 ? 0 : (this.actors.get(`1${lane}`)?.height ?? 5) + 1.3, [x, y] = this.project(px, GROUND + up, LANE_Z[lane]);
    return { x, y, w: Math.abs(this.project(px, GROUND, LANE_Z[lane] - 1)[0] - this.project(px, GROUND, LANE_Z[lane] + 1)[0]) * 4.6 };
  }

  // ---- input ----
  private ground(x: number, y: number): Vector3 | null {
    const ray = new Raycaster(), hit = new Vector3();
    ray.setFromCamera(new Vector2((x / this.W) * 2 - 1, 1 - (y / this.H) * 2), this.camera);
    return ray.ray.intersectPlane(new Plane(new Vector3(0, 1, 0), -GROUND), hit);
  }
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
    const hit = this.ground(x, y);
    if (!hit || Math.abs(hit.x) > BOARD_X + 1) return null;
    const lane = LANE_Z.findIndex((z) => Math.abs(hit.z - z) <= HALF_LANE + 0.3);
    return lane < 0 ? null : { side: hit.x >= 0 ? 0 : 1, lane };
  }
  private lit: { mesh: Mesh<PlaneGeometry, MeshBasicMaterial>; color: Color; hot: boolean }[] = [];
  /** `over` is the lane under the pointer, which glows brighter. */
  highlight(tiles: { side: Side; lane: number; color: string }[], over: { side: Side; lane: number } | null = null): void {
    for (const row of this.glows) for (const g of row) g.visible = false;
    this.lit = tiles.map(({ side, lane, color }) => { const mesh = this.glows[side][lane]; mesh.visible = true; return { mesh, color: new Color(color), hot: over?.side === side && over.lane === lane }; });
  }

  // ---- drawing ----
  /** True while something other than idle animation is moving. */
  get busy(): boolean { return this.tweens.active || this.from !== null || this.nudged || this.fx.active || this.hand.active; }
  /** Milliseconds to leave between idle frames: every frame where the graphics chip copes, half of them on weak ones. */
  get rest(): number { return this.pipe.tier ? 12 : 31; }
  /** Draws one frame. Returns true when projected positions changed. */
  render(now: number): boolean {
    const real = Math.min(0.1, (now - this.last) / 1000); this.last = now;
    // Blows stop time for a blink, which gives them weight.
    const dt = this.freeze > 0 ? real * 0.08 : real; this.freeze = Math.max(0, this.freeze - real);
    TIME.value += calm.matches ? 0 : real;
    let moved = false;
    if (this.from) {
      const t = Math.min(1, (now - this.moveStart) / this.moveLength);
      this.pose = mixPose(this.from, this.goal, ease(Math.max(0, t)));
      if (t >= 1) this.from = null;
      moved = true;
    }
    const { push, zoom } = this, glide = (v: { now: number; goal: number }, speed: number) => { const d = v.goal - v.now; v.now = Math.abs(d) < 0.002 ? v.goal : v.now + d * (1 - Math.exp(-speed * real)); return d !== 0; };
    const nudged = [glide(push, 9), glide(zoom, 8), this.shake > 0.01].some(Boolean);
    glide(this.gloom, 5); this.pipe.mood = this.gloom.now;
    glide(this.fear, 3); this.pipe.danger = this.fear.now * (calm.matches ? 0.6 : 0.62 + 0.38 * Math.sin(now / 420));
    this.shake = this.shake > 0.01 ? this.shake * Math.exp(-6.5 * real) : 0;
    if (nudged || this.nudged) moved = true;
    this.nudged = nudged;
    if (moved) this.apply(this.pose);
    if (!calm.matches) {
      for (const m of this.mixers) m.update(dt);
      for (const a of [...this.actors.values(), ...this.leaving]) {
        a.mixer?.update(dt * (a.puppet?.tired ? 0.55 : 1)); a.puppet?.update(dt);
        if (a.skin) { const goal = a.puppet?.tired ? 0.5 : 0; a.skin.dim.value += (goal - a.skin.dim.value) * Math.min(1, real * 5); }
      }
      this.foe?.update(dt);
      this.top.update(dt);
    }
    this.tweens.run(now);
    this.fx.update(dt, real);
    const beat = calm.matches ? 1 : 0.78 + 0.22 * Math.sin(now / 210);
    for (const { mesh, color, hot } of this.lit) { mesh.material.color.copy(color).multiplyScalar(hot ? 2.3 : 1.25 + beat * 0.3); mesh.material.opacity = hot ? 1 : beat; }
    this.hand.update(real);
    this.pipe.render(this.scene, this.camera, this.hand.visible && !this.over ? this.hand : null);
    return moved;
  }
  destroy(): void {
    this.lib.dispose();
    this.hand.dispose();
    this.top.dispose();
    dispose(this.scene);
    this.pipe.dispose();
    this.canvas.remove();
  }
}
