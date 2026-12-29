import {
  AnimationMixer, CircleGeometry, Color, CylinderGeometry, Fog, Group, LoopOnce, Mesh, MeshBasicMaterial, PerspectiveCamera, Plane, PlaneGeometry, Raycaster, RingGeometry, Scene, ShadowMaterial, Vector2, Vector3, WebGLRenderer,
  type AnimationClip, type Object3D,
} from 'three';
import type { CardDef, Land } from '../engine/types';
import { dpr, INK, label, roundRect, TINT, type Assets } from './assets';
import { clouds, HAZE, mapLand, type MapLand } from './map3d';
import { air, Effects } from './effects';
import { rig, solid, TIME, type Rig } from './look';
import { Hero, Puppet } from './motion';
import { Pipeline } from './render';
import { applyPose, basic, calm, cardMesh, dispose, ease, easeOut, fitPose, GROUND, LAND_X, landscape, LANE_Z, Library, mixPose, paint, piece, seatLeader, shadow, Tweens, woodTable, type Pose } from './kit3d';

export interface Pin { id: number; art: string; open: boolean; next: boolean; stars: number; place: string; button: HTMLElement }
export type View =
  | { page: 'map'; pins: Pin[] }
  | { page: 'deck'; leader: string; lands: Land[]; cast: (CardDef | null)[] }
  | { page: 'shop' }
  | { page: 'forge'; card: CardDef | null; parts: CardDef[] }
  | { page: 'settings'; leader: string }
  | { page: 'online'; leader: string; rival: string | null };
type Page = View['page'];
interface Token { pin: Pin; group: Group; coin: Group; look: string; at: Vector3; stand: Object3D; size: number }
/** Anything that moves by itself. */
interface Mover { update(dt: number): unknown }
interface Diorama { scene: Scene; fx: Effects; light: Rig; mixers: Mover[]; points: Vector3[]; dir: Vector3; low: number; leader?: string; ready: Promise<void> }
interface Chest { object: Object3D; mixer: AnimationMixer; clips: AnimationClip[] }
export type ChestKind = 'Normal' | 'Premium';

const v = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z);
/** Table top without the game board on it. */
const TABLE = -3.4;
const COIN = 2.5, NEAR = 40, FAR = 135;
/** Creatures that live along the road, by campaign place. */
const LOCALS: Record<string, string[]> = {
  TreeFort: ['nicetree', 'lovebird', 'axey'], Picnic: ['cow', 'pig', 'farmertom'], Candy: ['snownice', 'sugarimp', 'wallofchocolate'], BeachParty: ['sandcastle', 'sandshark', 'peachdjini'],
  Cave: ['ghostlytree', 'ghostbull', 'mausoleum'], Ice: ['igloo', 'iceicebaby', 'snowball'], Sand: ['sandpyramid', 'cactusthug', 'sandsphinx'], DarkForest: ['treeevil', 'vampbaldman', 'treeofugliness'],
};

/** A creature on show: its clip, its own movements, and now and then a little performance. */
function performer(puppet: Puppet, mixer: AnimationMixer | null): Mover {
  let wait = 2 + Math.random() * 9;
  return { update(dt) { mixer?.update(dt); if ((wait -= dt) < 0) { wait = 6 + Math.random() * 10; puppet.play(Math.random() < 0.5 ? 'floop' : 'cheer'); } puppet.update(dt); } };
}
/** Which way a page's camera looks and how much of it gets real shadows. */
const LIGHTS: Record<Page, { turn: number; reach: number; at: Vector3 }> = {
  map: { turn: Math.PI / 2, reach: 60, at: v(0, 0, 0) }, deck: { turn: 0, reach: 46, at: v(-14, 0, 0) }, shop: { turn: 0, reach: 34, at: v(0, 0, 0) }, forge: { turn: 0, reach: 32, at: v(0, 0, 0) }, settings: { turn: Math.PI / 2, reach: 96, at: v(0, -10, 0) }, online: { turn: Math.PI / 2, reach: 96, at: v(0, -10, 0) },
};

/** One 3D scene behind the menu pages. Pages describe what to show; text and controls stay in HTML above it. */
export class Stage3D {
  readonly canvas = document.createElement('canvas');
  onLost: (() => void) | null = null;
  /** Called when the campaign place in the middle of the map changes. */
  onPlace: ((place: string) => void) | null = null;
  private pipe: Pipeline;
  private camera = new PerspectiveCamera(36, 1, 2, 2400);
  private lib = new Library();
  private tweens = new Tweens();
  private sets = new Map<Page, Diorama>();
  private page: Page | null = null;
  private slot: HTMLElement | null = null;
  private W = 1; private H = 1;
  private pose: Pose = { eye: v(40, 30, 0), at: v(0, 0, 0), shift: new Vector2() };
  private from: Pose | null = null; private soft = true; private goal: Pose = this.pose; private moveStart = 0; private moveLength = 1;
  private frame = 0; private last = 0; private dirty = true;
  private resizer = new ResizeObserver(() => this.resize());
  /** How far the visitor has turned the scene. */
  private turn = 0;
  // Map
  private tokens = new Map<number, Token>(); private mapAt = v(0, 0, 0); private zoom = 66; private land: MapLand | null = null; private sky: ReturnType<typeof clouds> | null = null; private place = ''; private livened = new Set<string>(); private dwellers: Vector3[] = [];
  // Deck and forge
  private lands = new Map<number, { land: string; object: Object3D | null }>(); private cast = new Map<string, { id: string; group: Group; mixer: Mover | null }>(); private leader = ''; private seated: { object: Object3D; mixer: Mover } | null = null;
  private chests: Partial<Record<ChestKind, Chest>> = {};

  constructor(private art: Assets) {
    this.canvas.className = 'stage';
    this.canvas.setAttribute('aria-hidden', 'true');
    this.pipe = new Pipeline(this.canvas);
    this.pipe.onTier = () => { this.pipe.size(this.W, this.H); for (const s of this.sets.values()) s.light.resize(this.pipe.shadowSize); };
    this.canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); if (!this.lib.dead) this.onLost?.(); });
    this.resizer.observe(this.canvas);
  }
  open(): Promise<void> { return this.lib.open(); }

  // ---- pages ----
  /** Shows a page. `slot` is the part of the layout the scene should fill; it also takes drags and pinches. */
  async show(view: View, slot: HTMLElement): Promise<void> {
    const changed = view.page !== this.page;
    this.page = view.page;
    if (slot !== this.slot) { this.slot = slot; this.listen(slot); }
    let set = this.sets.get(view.page);
    const seats = view.page === 'settings' ? view.leader : view.page === 'online' ? `${view.leader} ${view.rival}` : undefined;
    if (set && set.leader !== seats) { dispose(set.scene); this.sets.delete(view.page); set = undefined; }
    if (!set) {
      const scene = new Scene();
      scene.background = new Color('#33223d');
      const { turn, reach, at } = LIGHTS[view.page], fx = new Effects(scene, this.lib);
      fx.open();
      set = { scene, fx, light: rig(scene, view.page === 'online' ? 'Cave' : view.page === 'map' ? 'Picnic' : 'TreeFort', this.pipe.shadowSize, reach, at, turn), mixers: [], points: [], dir: v(1, 0.4, 0), low: 0.35, ready: Promise.resolve() };
      this.sets.set(view.page, set);
      set.leader = seats;
      set.ready = this.build(view, set);
    }
    if (changed) { this.turn = 0; this.resize(true); }
    await set.ready;
    if (this.lib.dead || this.page !== view.page) return;
    if (view.page === 'map') this.pins(view.pins, set);
    if (view.page === 'deck') await this.deck(view.leader, view.lands, view.cast, set);
    if (view.page === 'forge') await this.recipe(view.card, view.parts, set);
    this.dirty = true;
    this.run();
  }
  private async build(view: View, set: Diorama): Promise<void> {
    const { scene } = set, room = this.lib.index?.arenas[view.page === 'online' ? 'Cave' : 'TreeFort'] ?? [];
    if (view.page === 'map') { await this.map(set, view.pins); return; }
    const [table] = await Promise.all([this.lib.place(scene, room[1]), this.lib.place(scene, room[0])]);
    if (!table) scene.add(woodTable());
    if (!calm.matches) scene.add(air(view.page === 'online' ? 'Cave' : 'TreeFort'));
    if (view.page === 'deck') {
      await this.lib.place(scene, 'a_board', (o) => { o.rotation.y = Math.PI; });
      set.points = [v(3, GROUND, 21), v(3, GROUND, -21), v(-23, GROUND, 21), v(-23, GROUND, -21), v(-60, 17, 0)];
      set.dir = v(1, 0.36, 0); set.low = 0.9;
    }
    if (view.page === 'shop') {
      set.points = [v(12, TABLE - 1, 21), v(12, TABLE - 1, -21), v(-6, 16, 21), v(-6, 16, -21)];
      set.dir = v(1, 0.34, 0);
      await Promise.all([this.chest('Normal', 'p_chest', 11, set), this.chest('Premium', 'p_gemchest', -11, set), this.prop('p_gems', v(-14, TABLE, 0), 8, set)]);
    }
    if (view.page === 'forge') {
      set.points = [v(14, TABLE - 1, 17), v(14, TABLE - 1, -17), v(-10, 21, 12), v(-10, 21, -12)];
      set.dir = v(1, 0.42, 0);
      await this.prop('p_forge', v(6, TABLE, 0), 19, set);
    }
    if (view.page === 'online') {
      // Our hero waits at the table; the other chair stays empty until there is a rival.
      set.points = [v(80, -26, 0), v(-80, -26, 0), v(80, 26, 0), v(-80, 26, 0)];
      set.dir = v(0.25, 0.32, -1);
      const people = await Promise.all([
        seatLeader(this.lib, scene, view.leader, room[2], true),
        view.rival ? seatLeader(this.lib, scene, view.rival, room[2]) : this.lib.place(scene, room[2], (o) => { o.position.set(-67, -55, 0); o.rotation.y = Math.PI / 2; }).then(() => null),
        this.lib.place(scene, 'a_board', (o) => { o.rotation.y = Math.PI; }),
      ]);
      for (const p of people.slice(0, 2)) if (p) set.mixers.push(new Hero(p.object, p.model.clips, p.file));
    }
    if (view.page === 'settings') {
      set.points = [v(86, -26, 0), v(-86, -26, 0), v(86, 24, 0), v(-86, 24, 0)];
      set.dir = v(0, 0.3, -1);
      const foe = view.leader === 'Leader_JakeGhost' ? 'Leader_Finn' : 'Leader_SuperJake';
      const people = await Promise.all([seatLeader(this.lib, scene, view.leader, room[2], true), seatLeader(this.lib, scene, foe, room[2])]);
      people.forEach((p) => p && set.mixers.push(new Hero(p.object, p.model.clips, p.file)));
      // BMO skates a loop about 180 units wide; centre it behind the table.
      const bmo = await this.lib.place(scene, 'p_bmo', (o) => { o.position.set(-80, -36.5, 92); });
      if (bmo) this.idle(bmo.object, bmo.model.clips, set);
    }
  }
  private idle(o: Object3D, clips: AnimationClip[], set: Diorama): AnimationMixer {
    const mixer = new AnimationMixer(o), idle = clips.find((c) => c.name === 'idle');
    if (idle) { mixer.clipAction(idle).play(); mixer.update(0); }
    set.mixers.push(mixer);
    return mixer;
  }
  /** Puts a menu object on the table, sized and centred by its resting shape and facing the camera. */
  private async prop(file: string, at: Vector3, size: number, set: Diorama, turn = Math.PI / 2): Promise<Chest | null> {
    const p = await this.lib.place(set.scene, file);
    if (!p) return null;
    const { box } = p.model, span = box.getSize(v(0, 0, 0)), mid = box.getCenter(v(0, 0, 0)), k = size / Math.max(span.x, span.y, span.z);
    const holder = new Group(), body = new Group(), inner = new Group(), alive = file.startsWith('c_');
    inner.position.set(-mid.x, -box.min.y, -mid.z);
    inner.add(p.object); body.add(inner); holder.add(body);
    holder.scale.setScalar(k); holder.position.copy(at); holder.rotation.y = turn;
    set.scene.add(holder);
    const mixer = this.idle(p.object, p.model.clips, set);
    if (alive) { set.mixers.pop(); set.mixers.push(performer(new Puppet(body, p.object, file, span.y, span.x, 0), mixer)); }
    return { object: holder, mixer, clips: p.model.clips };
  }

  // ---- map ----
  private async map(set: Diorama, pins: Pin[]): Promise<void> {
    const { scene } = set;
    scene.background = new Color(HAZE); scene.fog = new Fog(HAZE, 90, 260);
    const model = await this.lib.model('m_map');
    if (this.lib.dead) return;
    if (model) { this.land = mapLand(model.scene); scene.add(this.land.group); }
    pins.forEach((pin, i) => {
      const node = model?.scene.getObjectByName(`Q${String(pin.id).padStart(4, '0')}`), at = v(0, 0, 0);
      if (node) node.getWorldPosition(at).setY(0);
      else { const row = Math.floor(i / 5), step = i % 5; at.set((row % 2 ? 2 - step : step - 2) * 11 * -1, 0, -row * 12); } // no map model: a winding road
      const group = new Group(), coin = new Group();
      group.position.copy(at); group.add(coin); scene.add(group);
      this.tokens.set(pin.id, { pin, group, coin, look: '', at, stand: coin, size: COIN });
    });
    if (!this.land) this.road(scene);
    // The painted land takes no light, so a clear sheet above it catches the shadows of what stands there.
    const catcher = new Mesh(new PlaneGeometry(420, 420).rotateX(-Math.PI / 2), new ShadowMaterial({ color: '#141030', opacity: 0.34, depthWrite: false }));
    catcher.receiveShadow = true; catcher.position.y = 0.12; catcher.renderOrder = 4; catcher.name = 'catcher'; scene.add(catcher);
    this.sky = clouds(paint(64, 64, (g) => { const c = g.createRadialGradient(32, 32, 6, 32, 32, 32); c.addColorStop(0, 'rgba(40,40,70,.6)'); c.addColorStop(1, 'rgba(40,40,70,0)'); g.fillStyle = c; g.fillRect(0, 0, 64, 64); }));
    scene.add(this.sky.group);
    const next = pins.find((p) => p.next) ?? pins.at(-1)!;
    this.mapAt.copy(this.tokens.get(next.id)!.at);
  }
  /** Simple ground and path for copies without the map model. */
  private road(scene: Scene): void {
    const ground = new Mesh(new PlaneGeometry(400, 500).rotateX(-Math.PI / 2), basic('#7fb857'));
    ground.position.set(0, -1, -130); scene.add(ground);
    const all = [...this.tokens.values()];
    all.slice(1).forEach((t, i) => {
      const a = all[i].at, d = t.at.clone().sub(a), path = new Mesh(new PlaneGeometry(4, d.length() + 3).rotateX(-Math.PI / 2), basic('#e8d4a0'));
      path.position.copy(a).addScaledVector(d, 0.5).setY(-0.8); path.rotation.y = Math.atan2(d.x, d.z); scene.add(path);
    });
  }
  private pins(pins: Pin[], set: Diorama): void {
    for (const pin of pins) {
      const t = this.tokens.get(pin.id)!, look = `${pin.open}${pin.next}${pin.stars}`;
      t.pin = pin;
      if (look === t.look) continue;
      t.look = look;
      dispose(t.coin); t.coin.clear();
      // A duel still to come is a numbered stone in the road; the others are coins standing on a base.
      const k = pin.next ? 1.45 : 1, name = (g: CanvasRenderingContext2D, y: number, size: number, color: string) => label(g, String(pin.id), 96, y, size, color, 'center', 0);
      if (!pin.open) {
        const top = paint(192, 192, (g) => { g.fillStyle = '#8d8478'; g.fillRect(0, 0, 192, 192); g.beginPath(); g.arc(96, 96, 78, 0, 7); g.lineWidth = 8; g.strokeStyle = '#6a6259'; g.stroke(); name(g, 99, 84, '#fff'); });
        const lid = new Mesh(new CircleGeometry(1.9, 32), new MeshBasicMaterial({ map: top }));
        lid.rotation.set(-Math.PI / 2, 0, Math.PI); lid.position.y = 0.72;
        const stone = new Mesh(new CylinderGeometry(1.9, 2.15, 0.7, 32), solid('#7d746a')); stone.position.y = 0.36;
        t.coin.add(shadow(5, 4.6), stone, lid);
        t.stand = lid; t.size = 2.1;
        continue;
      }
      const face = paint(256, 256, (g) => {
        g.fillStyle = INK; g.fillRect(0, 0, 256, 256);
        g.save(); g.beginPath(); g.arc(128, 128, 112, 0, 7); g.clip();
        this.art.cover(g, pin.art, 12, 12, 232, 232);
        g.restore();
        g.beginPath(); g.arc(128, 128, 115, 0, 7); g.lineWidth = 18; g.strokeStyle = pin.next ? '#ffd23f' : '#fffaf0'; g.stroke();
        roundRect(g, 82, 4, 92, 58, 20); g.fillStyle = INK; g.fill();
        g.save(); g.translate(32, 0); name(g, 35, 48, '#fff'); g.restore();
      });
      const stand = new Group(), rim = new Mesh(new CylinderGeometry(COIN, COIN, 0.7, 48).rotateX(Math.PI / 2), solid(pin.next ? '#ffb928' : '#8a6a50', 0.4)), front = new Mesh(new CircleGeometry(COIN, 48), new MeshBasicMaterial({ map: face }));
      front.position.z = 0.36;
      stand.add(rim, front);
      if (!pin.next) for (let i = 0; i < 3; i++) {
        const star = new Mesh(new PlaneGeometry(1.75, 1.75), new MeshBasicMaterial({ map: paint(64, 64, (g) => this.art.fit(g, i < pin.stars ? 'UI_Star_Full' : 'UI_Star_Empty', 2, 2, 60, 60)), transparent: true, alphaTest: 0.3 }));
        star.position.set((i - 1) * 1.7, -COIN * (i === 1 ? 0.95 : 0.8), 0.6); stand.add(star);
      }
      stand.rotation.set(-0.3, Math.PI, 0, 'YXZ'); stand.position.y = COIN * k + 0.9; stand.scale.setScalar(k);
      const base = new Mesh(new CylinderGeometry(1.7 * k, 2 * k, 0.8, 40), [solid(pin.next ? '#d98e14' : '#7d6350', 0.5), solid(pin.next ? '#ffd23f' : '#d9c8a8', 0.5), basic(INK)]); base.position.y = 0.42;
      t.coin.add(shadow(COIN * 2.1 * k, COIN * 1.7 * k), base, stand); for (const m of [base, rim]) m.castShadow = m.receiveShadow = true;
      if (pin.next) { const glow = new Mesh(new RingGeometry(3.4, 4.1, 48).rotateX(-Math.PI / 2), new MeshBasicMaterial({ color: '#fff3b0', transparent: true, depthWrite: false })); glow.position.y = 0.3; glow.name = 'glow'; t.coin.add(glow); }
      t.stand = stand; t.size = COIN * k;
    }
    this.liven(set);
  }
  /** Adds creatures beside the road once their part of the map comes near. */
  private liven(set: Diorama): void {
    for (const [place, files] of Object.entries(LOCALS)) {
      const road = [...this.tokens.values()].filter((t) => t.pin.place === place);
      if (this.livened.has(place) || !road.some((t) => t.at.distanceTo(this.mapAt) < 48)) continue;
      this.livened.add(place);
      files.forEach(async (name, i) => {
        // Near its part of the road, in the most open spot that hides neither a coin nor the scenery.
        const here = road[Math.floor(((i + 0.5) / files.length) * road.length)].at, all = [...[...this.tokens.values()].map((t) => t.at), ...this.dwellers];
        let spot = here, best = 0;
        for (const r of [7, 10, 13, 16, 20]) for (let a = 0; a < 12; a++) {
          const p = v(here.x + Math.cos((a * Math.PI) / 6) * r, 0, here.z + Math.sin((a * Math.PI) / 6) * r);
          // Standing things hide about as much ground behind them as they are tall.
          const room = Math.min(...all.map((o) => Math.hypot(o.x - p.x, Math.max(0, Math.abs(o.z - p.z) - 5))), (this.land?.clear(p.x, p.z) ?? 9) * 2) - r * 0.08;
          if (room > best) { best = room; spot = p; }
        }
        if (best < 4) return;
        this.dwellers.push(spot);
        const p = await this.prop(`c_${name}`, spot, Math.min(7.5, best * 1.3), set, Math.PI);
        if (!p) return;
        this.dirty = true;
      });
    }
  }
  /** Moves the map to a duel. */
  travel(id: number): void {
    const t = this.tokens.get(id);
    if (!t) return;
    this.mapAt.copy(t.at); this.glide(520);
  }

  // ---- deck, forge, shop ----
  private async deck(leader: string, lands: Land[], cast: (CardDef | null)[], set: Diorama): Promise<void> {
    if (leader !== this.leader) {
      this.leader = leader;
      const old = this.seated; this.seated = null;
      if (old) { old.object.removeFromParent(); set.mixers = set.mixers.filter((m) => m !== old.mixer); }
      const p = await seatLeader(this.lib, set.scene, leader, undefined);
      if (p && this.leader === leader) { const hero = new Hero(p.object, p.model.clips, p.file); set.mixers.push(hero); this.seated = { object: p.object, mixer: hero }; } else p?.object.removeFromParent();
    }
    await Promise.all(lands.map(async (land, lane) => {
      const old = this.lands.get(lane);
      if (old?.land === land) return;
      const mine = { land: land as string, object: null as Object3D | null };
      this.lands.set(lane, mine);
      const object = await landscape(this.lib, this.art, set.scene, false, lane, land);
      if (this.lands.get(lane) !== mine) { object?.removeFromParent(); return; }
      old?.object?.removeFromParent(); mine.object = object;
      if (old && object && !calm.matches) set.fx.summon(v(-LAND_X, 0, LANE_Z[lane]), TINT[land], land, 1.1);
    }));
    await Promise.all(cast.map((c, lane) => this.actor(`d${lane}`, c, v(-7, GROUND, LANE_Z[lane]), 1.25, set)));
  }
  private async recipe(card: CardDef | null, parts: CardDef[], set: Diorama): Promise<void> {
    const spots = [v(10, TABLE, 12), v(10, TABLE, -12), v(-3, TABLE, 15), v(-3, TABLE, -15)];
    await Promise.all([this.actor('result', card, v(-11, TABLE + 9.6, 0), 1.7, set, true), ...spots.map((at, i) => this.actor(`p${i}`, parts[i] ?? null, at, 1.15, set))]);
  }
  /** Places one card's piece in a named spot, replacing what stood there. */
  private async actor(key: string, card: CardDef | null, at: Vector3, scale: number, set: Diorama, raised = false): Promise<void> {
    const old = this.cast.get(key);
    if ((old?.id ?? '') === (card?.id ?? '')) return;
    const mine = { id: card?.id ?? '', group: new Group(), mixer: null as Mover | null };
    this.cast.set(key, mine);
    const drop = () => { if (!old) return; old.group.removeFromParent(); set.mixers = set.mixers.filter((m) => m !== old.mixer); };
    if (!card) { drop(); this.dirty = true; return; }
    const p = card.type === 'spell' ? null : await piece(this.lib, this.art, card, true);
    drop();
    if (this.lib.dead || this.cast.get(key) !== mine) return;
    const { group } = mine;
    group.position.copy(at); group.rotation.y = Math.PI / 2;
    if (p) {
      group.add(p.body);
      mine.mixer = p.model ? performer(new Puppet(p.body, p.model, card.id, p.height, p.width, 0, card.type === 'building'), p.mixer) : p.mixer;
      if (mine.mixer) set.mixers.push(mine.mixer);
      const { skin } = p; if (skin && !calm.matches) { skin.gone.value = 1; this.tweens.add(560, (t) => { skin.gone.value = t >= 1 ? 0 : 1 - easeOut(t); }); }
    }
    else { const c = cardMesh(this.art, card, 4.6); c.position.y = 3.4; c.rotation.x = -0.2; group.add(c); }
    if (raised) { const base = new Mesh(new CylinderGeometry(4.2, 4.8, 6, 40), [solid('#7a5288'), solid(TINT[card.faction]), basic(INK)]); base.position.y = -3; base.castShadow = base.receiveShadow = true; group.add(base); }
    if (!calm.matches) set.fx.summon(at, TINT[card.faction], null, 0.8);
    set.scene.add(group);
    this.dirty = true;
    if (calm.matches) group.scale.setScalar(scale);
    else this.tweens.add(380, (t) => { group.scale.setScalar(scale * (0.3 + 0.7 * easeOut(t))); });
    this.run();
  }
  /** Sparks and a jump for a finished recipe. */
  forged(): void {
    const set = this.sets.get('forge'), a = this.cast.get('result');
    if (!set || !a || calm.matches) return;
    set.fx.spell(a.group.position.clone().add(v(1, 5, 0)), '#ffd23f');
    const y = a.group.position.y;
    this.tweens.add(800, (t) => { a.group.position.y = y + Math.sin(t * Math.PI) * 4; a.group.rotation.y = Math.PI / 2 + ease(t) * Math.PI * 4; }, () => { a.group.position.y = y; a.group.rotation.y = Math.PI / 2; });
    this.run();
  }
  private async chest(kind: ChestKind, file: string, z: number, set: Diorama): Promise<void> {
    const c = await this.prop(file, v(0, TABLE, z), 17, set);
    if (c) { this.chests[kind] = c; return; }
    if (this.lib.dead) return;
    const sign = new Mesh(new PlaneGeometry(13, 13), new MeshBasicMaterial({ map: paint(256, 256, (g) => this.art.fit(g, kind === 'Normal' ? 'Prize_Chest_Gold' : 'Prize_Chest_Gems', 0, 0, 256, 256)), transparent: true }));
    sign.position.set(0, TABLE + 6.5, z); sign.rotation.y = Math.PI / 2; set.scene.add(sign);
  }
  /** Plays the opening of a chest, moves in on it, and resolves when the card should appear. */
  async openChest(kind: ChestKind): Promise<void> {
    const set = this.sets.get('shop'), c = this.chests[kind], clip = c?.clips.find((x) => x.name === 'open'), z = kind === 'Normal' ? 11 : -11;
    if (!set || calm.matches || this.page !== 'shop') return;
    this.glide(420, fitPose(this.camera, [v(2, TABLE, z + 9), v(2, TABLE, z - 9), v(-4, 13, z)], v(1, 0.4, 0), this.area(), this.W, this.H));
    // Skip the long wobble before the lid moves (it opens at 2.4 and 3.9 seconds), and show the card just after.
    let length = 500;
    if (c && clip) {
      c.mixer.stopAllAction();
      const a = c.mixer.clipAction(clip).setLoop(LoopOnce, 1);
      a.clampWhenFinished = true; a.reset().play(); a.time = kind === 'Normal' ? 1.2 : 2.7;
      length = 1400;
    }
    await new Promise((r) => setTimeout(r, length));
    set.fx.spell(v(2, 6, z), kind === 'Normal' ? '#ffd23f' : '#8fe8ff');
    this.run();
    await new Promise((r) => setTimeout(r, 260));
  }
  /** Closes the chests again and steps back. */
  closeChests(): void {
    for (const c of Object.values(this.chests)) { c.mixer.stopAllAction(); const idle = c.clips.find((x) => x.name === 'idle'); if (idle) c.mixer.clipAction(idle).reset().play(); }
    if (this.page === 'shop') this.glide(420);
  }

  // ---- camera ----
  private area(): { x: number; y: number; w: number; h: number } {
    const a = this.slot?.getBoundingClientRect(), c = this.canvas.getBoundingClientRect();
    return a?.width ? { x: a.x - c.x, y: a.y - c.y, w: a.width, h: a.height } : { x: 0, y: 0, w: this.W, h: this.H };
  }
  private wanted(): Pose {
    const r = this.area();
    if (this.page === 'map') {
      // Close up the camera looks across the land; further out it rises for an overview.
      const k = (this.zoom - NEAR) / (FAR - NEAR), pitch = 0.62 + 0.3 * k, d = this.zoom * Math.max(1, (0.75 * r.h) / r.w);
      return { eye: this.mapAt.clone().add(v(0, Math.sin(pitch) * d, -Math.cos(pitch) * d)), at: this.mapAt.clone(), shift: new Vector2(r.x + r.w / 2 - this.W / 2, r.y + r.h * 0.54 - this.H / 2) };
    }
    const set = this.sets.get(this.page!)!, dir = set.dir.clone().applyAxisAngle(v(0, 1, 0), this.turn);
    if (!set.points.length) return this.pose;
    const p = fitPose(this.camera, set.points, dir, r, this.W, this.H, set.low);
    applyPose(this.camera, this.pose, this.W, this.H);
    return p;
  }
  private glide(length: number, to: Pose = this.wanted(), soft = true): void {
    this.soft = soft;
    applyPose(this.camera, this.pose, this.W, this.H);
    if (calm.matches || !length) { this.pose = to; this.from = null; applyPose(this.camera, to, this.W, this.H); }
    else { this.from = this.pose; this.goal = to; this.moveStart = performance.now(); this.moveLength = length; }
    this.dirty = true;
    this.run();
  }
  private resize(enter = false): void {
    const { clientWidth: w, clientHeight: h } = this.canvas;
    if (!w || !h || !this.page) return;
    if (w !== this.W || h !== this.H) {
      this.W = w; this.H = h;
      this.pipe.size(w, h);
    }
    const set = this.sets.get(this.page), settle = () => {
      if (this.lib.dead) return;
      const to = this.wanted();
      // A new page starts a step further back and moves in.
      if (enter) this.pose = { eye: to.eye.clone().addScaledVector(to.eye.clone().sub(to.at), 0.16), at: to.at, shift: to.shift };
      this.glide(enter ? 700 : 0, to);
    };
    if (enter) { const page = this.page; void set?.ready.then(() => { if (this.page === page) settle(); }); } else settle();
  }

  // ---- input ----
  private listen(el: HTMLElement): void {
    const down = new Map<number, { x: number; y: number }>();
    let moved = 0, gap = 0, speed = v(0, 0, 0), stamp = 0;
    el.addEventListener('pointerdown', (e) => { if (e.button) return; down.set(e.pointerId, { x: e.clientX, y: e.clientY }); if (down.size === 1) { moved = 0; speed.set(0, 0, 0); } gap = 0; });
    el.addEventListener('pointermove', (e) => {
      const p = down.get(e.pointerId);
      if (!p) return;
      const dx = e.clientX - p.x, dy = e.clientY - p.y;
      moved += Math.abs(dx) + Math.abs(dy);
      if (moved < 8) { p.x = e.clientX; p.y = e.clientY; return; }
      if (!el.hasPointerCapture(e.pointerId)) el.setPointerCapture(e.pointerId);
      if (down.size === 2) {
        p.x = e.clientX; p.y = e.clientY;
        const [a, b] = [...down.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
        if (gap) this.scale(gap / d, 0);
        gap = d;
        return;
      }
      if (this.page === 'map') { const a = this.ground(p.x, p.y), b = this.ground(e.clientX, e.clientY); if (a && b) { const now = performance.now(), dt = Math.max(1, now - stamp); stamp = now; speed.lerp(v((a.x - b.x) / dt, 0, (a.z - b.z) / dt), 0.5); this.pan(a.x - b.x, a.z - b.z); } }
      else { this.turn = Math.max(-0.6, Math.min(0.6, this.turn - dx * 0.004)); this.glide(0); }
      p.x = e.clientX; p.y = e.clientY;
    });
    const up = (e: PointerEvent) => {
      if (!down.delete(e.pointerId)) return;
      // A flick keeps the map gliding for a moment.
      if (this.page === 'map' && !down.size && !gap && moved >= 8 && performance.now() - stamp < 60 && !calm.matches) { speed.multiplyScalar(140).clampLength(0, this.zoom * 0.22); this.pan(speed.x, speed.z, 450); }
      gap = 0;
    };
    el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    el.addEventListener('click', (e) => { if (moved >= 8 && e.detail) { e.preventDefault(); e.stopPropagation(); } }, true); // a drag is not a tap; keyboard clicks have no detail
    if (this.page === 'map') el.addEventListener('wheel', (e) => { e.preventDefault(); this.scale(Math.exp(Math.max(-60, Math.min(60, e.deltaY * (e.deltaMode ? 30 : 1))) * (e.ctrlKey ? 0.01 : 0.0028)), 140); }, { passive: false });
  }
  private ground(x: number, y: number): Vector3 | null {
    const c = this.canvas.getBoundingClientRect(), ray = new Raycaster(), hit = v(0, 0, 0);
    ray.setFromCamera(new Vector2(((x - c.x) / this.W) * 2 - 1, 1 - ((y - c.y) / this.H) * 2), this.camera);
    return ray.ray.intersectPlane(new Plane(v(0, 1, 0), 0), hit);
  }
  private pan(x: number, z: number, length = 0): void {
    const all = [...this.tokens.values()].map((t) => t.at);
    if (!all.length) return;
    this.mapAt.x = Math.max(Math.min(...all.map((p) => p.x)), Math.min(Math.max(...all.map((p) => p.x)), this.mapAt.x + x));
    this.mapAt.z = Math.max(Math.min(...all.map((p) => p.z)), Math.min(Math.max(...all.map((p) => p.z)), this.mapAt.z + z));
    this.glide(length, undefined, false);
  }
  /** Zooms the map; more than 1 shows more of it. */
  scale(k: number, length = 220): void { this.zoom = Math.max(NEAR, Math.min(FAR, this.zoom * k)); if (this.page === 'map') this.glide(length, undefined, false); }

  // ---- drawing ----
  private run(): void { if (!this.frame && !this.lib.dead) this.frame = requestAnimationFrame(this.tick); }
  /** Idle animation runs at 30 frames per second, camera moves at full speed, and nothing runs under a dialog. */
  private tick = (now: number): void => {
    this.frame = 0;
    if (this.lib.dead || !this.canvas.isConnected || !this.page) return;
    const busy = this.from !== null || this.tweens.active || this.dirty || (this.sets.get(this.page)?.fx.active ?? false);
    if (!calm.matches || busy) this.run();
    if (!busy && (now - this.last < 31 || document.querySelector('dialog[open]'))) return;
    const dt = Math.min(0.1, (now - this.last) / 1000), set = this.sets.get(this.page)!;
    this.last = now; this.dirty = false;
    if (this.from) {
      const t = Math.min(1, (now - this.moveStart) / this.moveLength);
      this.pose = mixPose(this.from, this.goal, (this.soft ? ease : easeOut)(Math.max(0, t)));
      if (t >= 1) this.from = null;
    }
    applyPose(this.camera, this.pose, this.W, this.H);
    if (!calm.matches) { TIME.value += dt; for (const m of set.mixers) m.update(dt); }
    this.tweens.run(now); set.fx.update(dt);
    if (this.page === 'map') this.follow(now, set);
    this.pipe.render(set.scene, this.camera, null, this.page === 'map' ? 0.16 : 0.3);
  };
  /** Keeps the HTML buttons on top of their coins. */
  private follow(now: number, set: Diorama): void {
    const p = v(0, 0, 0), r = this.area(), dist = this.camera.position.distanceTo(this.pose.at), reach = dist * 2.4, fog = set.scene.fog as Fog;
    fog.near = dist * 1.35; fog.far = dist * 3.6;
    this.sky?.drift(now);
    // The sun travels with the visitor, so shadows stay sharp wherever they look.
    const { key } = set.light, catcher = set.scene.getObjectByName('catcher'), step = v(Math.round(this.mapAt.x / 4) * 4, 0, Math.round(this.mapAt.z / 4) * 4).sub(key.target.position);
    if (step.lengthSq() > 0.01) { key.target.position.add(step); key.position.add(step); catcher?.position.add(step); }
    let near: Token | null = null, best = Infinity;
    for (const t of this.tokens.values()) {
      if (t.pin.next && !calm.matches) {
        const beat = Math.abs(Math.sin(now / 420)), glow = t.coin.getObjectByName('glow') as Mesh<RingGeometry, MeshBasicMaterial> | undefined;
        t.stand.position.y = t.size + 0.9 + beat * 1.2;
        if (glow) { glow.scale.setScalar(1.15 - beat * 0.15); glow.material.opacity = 0.9 - beat * 0.5; }
      }
      const d = t.at.distanceToSquared(this.mapAt);
      if (d < best) { best = d; near = t; }
      p.copy(t.at).setY(t.stand.position.y); t.group.visible = d < reach ** 2; p.project(this.camera);
      const x = p.z < 1 ? ((p.x + 1) / 2) * this.W - r.x : -9999, y = ((1 - p.y) / 2) * this.H - r.y;
      const w = (this.H / Math.tan((this.camera.fov * Math.PI) / 360) / this.camera.position.distanceTo(t.at)) * t.size;
      const { style } = t.pin.button;
      style.visibility = 'visible';
      style.width = style.height = `${w}px`; style.transform = `translate(${x - w / 2}px, ${y - w / 2}px)`;
    }
    if (near && near.pin.place !== this.place) { this.place = near.pin.place; this.onPlace?.(this.place); }
    this.liven(set);
  }
  destroy(): void {
    cancelAnimationFrame(this.frame);
    this.resizer.disconnect();
    this.lib.dispose();
    for (const s of this.sets.values()) dispose(s.scene);
    this.pipe.dispose();
    this.canvas.remove();
  }
}

/** A single hero or card on a turntable, for dialogs. Drag to turn it. */
export class Turntable {
  readonly canvas = document.createElement('canvas');
  private renderer: WebGLRenderer; private scene = new Scene(); private camera = new PerspectiveCamera(30, 1, 1, 800);
  private lib = new Library(); private mixer: Mover | null = null; private spin = new Group();
  private last = 0; private held = false; private angle = 0.35;

  constructor(private art: Assets, size: number) {
    this.canvas.className = 'turntable'; this.canvas.style.width = this.canvas.style.height = `${size}px`;
    this.renderer = new WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
    this.renderer.setPixelRatio(dpr()); this.renderer.setSize(size, size, false);
    this.renderer.shadowMap.enabled = true;
    this.scene.add(this.spin);
    let x = 0;
    this.canvas.addEventListener('pointerdown', (e) => { this.held = true; x = e.clientX; this.canvas.setPointerCapture(e.pointerId); });
    this.canvas.addEventListener('pointermove', (e) => { if (!this.held) return; this.angle += (e.clientX - x) * 0.012; x = e.clientX; if (calm.matches) this.draw(this.last); });
    for (const t of ['pointerup', 'pointercancel'] as const) this.canvas.addEventListener(t, () => { this.held = false; });
  }
  async card(c: CardDef): Promise<void> {
    await this.lib.open();
    if (c.type === 'spell' || !this.lib.index?.cards[c.id]) { const m = cardMesh(this.art, c, 7); this.spin.add(m); this.frame(v(0, 0, 0), 11); return; }
    const p = await piece(this.lib, this.art, c, true);
    if (this.lib.dead) return;
    const r = Math.max(p.width, p.depth) * 0.62;
    const base = new Mesh(new CylinderGeometry(r, r * 1.1, 0.8, 48), [solid('#7a5288'), solid(TINT[c.faction]), basic(INK)]); base.position.y = -0.4; base.receiveShadow = true;
    this.mixer = p.model ? performer(new Puppet(p.body, p.model, c.id, p.height, p.width, 0, c.type === 'building'), p.mixer) : p.mixer;
    this.spin.add(p.body, base);
    this.frame(v(0, p.height / 2 - 0.4, 0), Math.max(p.height + 1.6, r * 2.3));
  }
  /** Shows a leader from the waist up. Returns false when there is no model for them. */
  async leader(id: string): Promise<boolean> {
    await this.lib.open();
    const p = await this.lib.place(this.spin, this.lib.index?.leaders[id]?.file);
    if (!p) return false;
    this.mixer = new Hero(p.object, p.model.clips, p.file);
    const { box } = p.model, top = box.max.y, tall = Math.min(top - box.min.y, 46);
    p.object.position.set(-(box.min.x + box.max.x) / 2, 0, 0);
    this.frame(v(0, top - tall * 0.5, 0), tall * 1.12);
    return true;
  }
  private frame(at: Vector3, size: number): void {
    if (this.lib.dead) return;
    rig(this.scene, 'Picnic', 1024, size, at);
    this.camera.position.copy(at).add(v(0, size * 0.32, size * 2)); this.camera.lookAt(at); this.camera.updateMatrixWorld();
    requestAnimationFrame(this.draw);
  }
  private draw = (now: number): void => {
    if (this.lib.dead) return;
    if (!this.canvas.isConnected && this.last) { this.destroy(); return; }
    if (!calm.matches) requestAnimationFrame(this.draw);
    if (now - this.last < 31 && !calm.matches) return;
    const dt = Math.min(0.1, (now - this.last) / 1000); this.last = now;
    if (!calm.matches) { TIME.value += dt; this.mixer?.update(dt); }
    // Sways rather than spinning, so the face stays in view until someone turns it.
    this.spin.rotation.y = this.angle + (calm.matches || this.held ? 0 : Math.sin(now / 1300) * 0.45);
    this.renderer.render(this.scene, this.camera);
  };
  destroy(): void {
    if (this.lib.dead) return;
    this.lib.dispose(); dispose(this.scene); this.renderer.dispose(); this.renderer.forceContextLoss();
  }
}
