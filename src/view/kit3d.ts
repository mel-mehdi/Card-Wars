import {
  AdditiveBlending, AnimationMixer, Box3, BoxGeometry, CanvasTexture, Group, LoopOnce, Mesh, MeshBasicMaterial, PerspectiveCamera, PlaneGeometry, Quaternion,
  Sprite, SpriteMaterial, SRGBColorSpace, Texture, Vector2, Vector3, type AnimationClip, type Material, type Object3D,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { LANES, type CardDef } from '../engine/types';
import { INK, makeCanvas, type Assets } from './assets';
import type { Rect } from './layout';

/** Written by tools/import_models.py. Absent when a copy of the site ships without models. */
export interface Seat { file: string; chair: boolean; x: number; y: number; chairX: number; chairY: number }
export interface ModelIndex { cards: Record<string, string>; arenas: Record<string, string[]>; lands: Record<string, string[]>; leaders: Record<string, Seat> }
export interface Model { scene: Object3D; clips: AnimationClip[]; box: Box3 }
export interface Placed { object: Object3D; model: Model }
export interface Pose { eye: Vector3; at: Vector3; shift: Vector2 }

// World units and positions are the original game's, mirrored to a right-handed scene.
// The player sits at +x looking towards -x; lane 0 is on the left, at +z.
export const GROUND = -2.2, LANE_Z = [16.3, 5.95, -5.85, -16.3], HALF_LANE = 5.4, LAND_X = 11.54;
export const ease = (t: number): number => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
export const easeOut = (t: number): number => 1 - (1 - t) ** 3;
export const calm = matchMedia('(prefers-reduced-motion: reduce)');
export const FLAT = new PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
const BASE = `${import.meta.env.BASE_URL}models/`;

export function paint(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): Texture {
  const [c, g] = makeCanvas(w, h);
  g.imageSmoothingQuality = 'high';
  draw(g);
  const t = new CanvasTexture(c); t.colorSpace = SRGBColorSpace;
  return t;
}
export const basic = (color: string): MeshBasicMaterial => new MeshBasicMaterial({ color });

/** Loads each model once and hands out copies. Every 3D screen owns one, so closing the screen frees its memory. */
export class Library {
  index: ModelIndex | null = null;
  dead = false;
  private loader = new GLTFLoader();
  private models = new Map<string, Promise<Model | null>>();
  async open(): Promise<void> {
    try {
      const res = await fetch(`${BASE}index.json`);
      if (res.ok && res.headers.get('content-type')?.includes('json')) this.index = (await res.json()) as ModelIndex;
    } catch { /* no models: simple shapes and standing cards are used instead */ }
  }
  /** Null when this copy of the site has no such model. */
  model(file: string | undefined): Promise<Model | null> {
    if (!file || !this.index) return Promise.resolve(null);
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
  /** Adds a copy to a scene. Resolves to null when the model is missing or the screen has closed. */
  async place(parent: Object3D, file: string | undefined, put: (o: Object3D) => void = () => {}): Promise<Placed | null> {
    const model = await this.model(file);
    if (!model || this.dead) return null;
    const object = clone(model.scene);
    put(object); parent.add(object);
    return { object, model };
  }
  dispose(): void {
    this.dead = true;
    for (const m of this.models.values()) void m.then((x) => x && dispose(x.scene));
  }
}
export function dispose(root: Object3D): void {
  root.traverse((o) => {
    if (!(o instanceof Mesh || o instanceof Sprite)) return;
    if (o.geometry !== FLAT) o.geometry.dispose();
    for (const m of [o.material].flat() as (Material & { map?: Texture | null })[]) { m.map?.dispose(); m.dispose(); }
  });
}

// ---- pieces ----
let blobMap: Texture | null = null;
/** Soft shadow under a piece. */
export function shadow(w: number, d: number): Mesh {
  blobMap ??= paint(64, 64, (g) => { const r = g.createRadialGradient(32, 32, 4, 32, 32, 32); r.addColorStop(0, 'rgba(20,12,28,.62)'); r.addColorStop(1, 'rgba(20,12,28,0)'); g.fillStyle = r; g.fillRect(0, 0, 64, 64); });
  const m = new Mesh(FLAT, new MeshBasicMaterial({ map: blobMap, transparent: true, depthWrite: false }));
  m.position.y = 0.25; m.scale.set(w, 1, d);
  return m;
}
/** A real card with a front, a back and a thickness, facing +z. */
export function cardMesh(art: Assets, def: CardDef, w: number, live = false): Mesh {
  const face = new CanvasTexture(art.card(def, 190, live)), edge = basic(INK);
  face.colorSpace = SRGBColorSpace; face.anisotropy = 4;
  const back = new MeshBasicMaterial({ map: paint(169, 240, (g) => art.draw(g, 'CardBack', 0, 0, 169, 240)) });
  return new Mesh(new BoxGeometry(w, (w * 479) / 338, 0.3), [edge, edge, edge, edge, new MeshBasicMaterial({ map: face }), back]);
}
export interface Piece { body: Group; mixer: AnimationMixer | null; height: number; width: number; depth: number; real: boolean }
/** A creature or building at duel size, facing +z. Without a model it becomes a standing card. */
export async function piece(lib: Library, art: Assets, def: CardDef, intro = false, live = false): Promise<Piece> {
  const building = def.type === 'building', body = new Group(), m = await lib.model(lib.index?.cards[def.id]);
  if (!m) {
    const w = building ? 4.6 : 5.6, height = (w * 479) / 338, card = cardMesh(art, def, w, live && !building);
    card.position.y = height / 2; card.rotation.x = -0.22;
    body.add(card);
    return { body, mixer: null, height, width: w, depth: 3.4 / 1.5, real: false };
  }
  const o = clone(m.scene), size = m.box.getSize(new Vector3());
  // Creatures share one scale; only extreme sizes are adjusted.
  const k = building ? Math.min(1.25, 9 / Math.max(size.x, size.z)) : Math.min(1.75, 9.5 / size.x, 8.5 / size.y) * (size.y < 2.4 ? 1.25 : 1);
  o.scale.multiplyScalar(k);
  body.add(o);
  const idle = m.clips.find((c) => c.name === 'idle'), start = m.clips.find((c) => c.name === 'intro');
  let mixer: AnimationMixer | null = null;
  if (idle) {
    mixer = new AnimationMixer(o);
    const wait = mixer.clipAction(idle);
    if (start && intro && !calm.matches) {
      const first = mixer.clipAction(start).setLoop(LoopOnce, 1);
      first.clampWhenFinished = true; first.play();
      mixer.addEventListener('finished', () => wait.reset().play().crossFadeFrom(first, 0.2, false));
    } else { wait.play(); wait.time = Math.random() * idle.duration; }
    mixer.update(0);
  }
  return { body, mixer, height: m.box.max.y * k, width: Math.max(3, size.x * k), depth: Math.max(2, size.z * k), real: true };
}
/** One landscape on the board. The far side's lanes count from their own left, so their pieces run the other way. */
export async function landscape(lib: Library, art: Assets, scene: Object3D, near: boolean, lane: number, land: string): Promise<Object3D | null> {
  const x = near ? LAND_X : -LAND_X;
  const made = await lib.place(scene, lib.index?.lands[land]?.[near ? lane : LANES - 1 - lane], (o) => {
    o.position.set(x, -2.5, LANE_Z[lane]);
    o.quaternion.copy(near ? new Quaternion(-Math.SQRT1_2, 0, 0, Math.SQRT1_2) : new Quaternion(0, Math.SQRT1_2, Math.SQRT1_2, 0));
    o.scale.set(0.99, 0.78, 1);
  });
  if (made || lib.dead) return made?.object ?? null;
  const map = paint(512, 236, (g) => { g.translate(0, 236); g.rotate(-Math.PI / 2); art.cover(g, `Landscape_${land}1`, 0, 0, 236, 512); });
  const tile = new Mesh(new BoxGeometry(22.8, 1, HALF_LANE * 2 - 0.5), [0, 1, 2, 3, 4, 5].map((i) => (i === 2 ? new MeshBasicMaterial({ map }) : basic(INK))));
  tile.position.set(x, GROUND - 0.5, LANE_Z[lane]);
  scene.add(tile);
  return tile;
}
/** Plain wooden table for copies without models. */
export function woodTable(): Mesh {
  const wood = paint(512, 512, (g) => {
    const c = g.createLinearGradient(0, 0, 512, 0); c.addColorStop(0, '#5a3a5e'); c.addColorStop(0.5, '#8a5648'); c.addColorStop(1, '#4a3052');
    g.fillStyle = c; g.fillRect(0, 0, 512, 512); g.strokeStyle = 'rgba(26,20,32,.35)'; g.lineWidth = 3;
    for (let x = 0; x < 512; x += 42) { g.beginPath(); g.moveTo(x, 0); g.bezierCurveTo(x + 6, 170, x - 6, 340, x + 2, 512); g.stroke(); }
  });
  const top = new Mesh(new BoxGeometry(66, 3, 60), [0, 1, 2, 3, 4, 5].map((i) => (i === 2 ? new MeshBasicMaterial({ map: wood }) : basic('#3a2433'))));
  top.position.y = GROUND - 2.2;
  return top;
}
/** Seats a leader at the table. `near` is the player's chair, at +x. */
export async function seatLeader(lib: Library, scene: Object3D, leader: string, chair: string | undefined, near = false): Promise<Placed | null> {
  const seat = lib.index?.leaders[leader], s = near ? 1 : -1;
  if (!seat) return null;
  const sit = (o: Object3D, x: number, y: number) => { o.position.set(s * (67 - x), -51 + y, 0); o.rotation.y = (-s * Math.PI) / 2; };
  const [person] = await Promise.all([lib.place(scene, seat.file, (o) => sit(o, seat.x, seat.y)), seat.chair ? lib.place(scene, chair, (o) => sit(o, seat.chairX, seat.chairY)) : null]);
  return person;
}

// ---- moving things ----
interface Tween { start: number; length: number; step(t: number): void; end?(): void }
export class Tweens {
  private list: Tween[] = [];
  private star: Texture | null = null;
  get active(): boolean { return this.list.length > 0; }
  add(length: number, step: (t: number) => void, end?: () => void): void { this.list.push({ start: performance.now(), length, step, end }); step(0); }
  run(now: number): void {
    const live = this.list; this.list = [];
    for (const t of live) {
      const k = (now - t.start) / t.length;
      if (k >= 1) { t.step(1); t.end?.(); } else { t.step(Math.max(0, k)); this.list.push(t); }
    }
  }
  /** Stars flying out sideways and up, spread across the `along` direction. */
  burst(scene: Object3D, at: Vector3, color: string, count: number, size = 1, along = new Vector3(0, 0, 1)): void {
    this.star ??= paint(64, 64, (g) => { g.translate(32, 32); g.fillStyle = '#fff'; g.beginPath(); for (let i = 0; i < 10; i++) { const a = (i / 10) * Math.PI * 2, r = i % 2 ? 13 : 30; g.lineTo(Math.cos(a) * r, Math.sin(a) * r); } g.closePath(); g.fill(); });
    const parts = Array.from({ length: count }, (_, i) => {
      const s = new Sprite(new SpriteMaterial({ map: this.star, color, transparent: true, depthWrite: false })), a = (i / count) * Math.PI * 2;
      s.position.copy(at); scene.add(s);
      return { s, dir: new Vector3(0, (2 + Math.sin(a) * 4) * size, 0).addScaledVector(along, Math.cos(a) * 5 * size) };
    });
    this.add(430, (t) => parts.forEach(({ s, dir }) => { s.position.copy(at).addScaledVector(dir, easeOut(t)); s.scale.setScalar((1.6 * (1 - t) + 0.01) * size); s.material.opacity = 1 - t; }),
      () => parts.forEach(({ s }) => { s.removeFromParent(); s.material.dispose(); }));
  }
}

// ---- camera ----
/** Points the camera without moving the picture's centre off `shift`, which keeps scenes clear of panels. */
export function applyPose(cam: PerspectiveCamera, p: Pose, W: number, H: number): void {
  cam.aspect = W / H;
  cam.position.copy(p.eye); cam.lookAt(p.at);
  cam.setViewOffset(W, H, -p.shift.x, -p.shift.y, W, H);
  cam.updateMatrixWorld();
}
/** Finds the closest camera along a direction that shows all points inside a part of the screen. `low` moves the picture down when there is spare height (1 = to the bottom). */
export function fitPose(cam: PerspectiveCamera, points: Vector3[], dir: Vector3, r: Rect, W: number, H: number, low = 0): Pose {
  dir.normalize();
  const at = new Box3().setFromPoints(points).getCenter(new Vector3()), eye = new Vector3(), p = new Vector3();
  cam.clearViewOffset(); cam.aspect = W / H; cam.updateProjectionMatrix();
  const measure = (d: number) => {
    cam.position.copy(eye.copy(at).addScaledVector(dir, d)); cam.lookAt(at); cam.updateMatrixWorld();
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const q of points) { p.copy(q).project(cam); const x = ((p.x + 1) / 2) * W, y = ((1 - p.y) / 2) * H; b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y); }
    return b;
  };
  let near = 26, far = 900;
  for (let i = 0; i < 24; i++) { const mid = (near + far) / 2, b = measure(mid); if (b[2] - b[0] > r.w * 0.97 || b[3] - b[1] > r.h * 0.97) near = mid; else far = mid; }
  const b = measure(far);
  return { eye, at, shift: new Vector2(r.x + r.w / 2 - (b[0] + b[2]) / 2, r.y + r.h / 2 - (b[1] + b[3]) / 2 + ((r.h - b[3] + b[1]) / 2) * low) };
}
export const mixPose = (a: Pose, b: Pose, k: number): Pose => ({ eye: a.eye.clone().lerp(b.eye, k), at: a.at.clone().lerp(b.at, k), shift: a.shift.clone().lerp(b.shift, k) });
