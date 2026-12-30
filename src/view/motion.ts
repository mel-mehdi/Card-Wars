import { AnimationMixer, Euler, LoopOnce, Matrix4, Mesh, MathUtils, Quaternion, SkinnedMesh, Vector3, type AnimationAction, type AnimationClip, type Group, type Material, type Object3D, type Texture } from 'three';
import { calm, ease, easeOut } from './kit3d';

const { clamp, damp } = MathUtils, PI = Math.PI;
/** Position of t between a and b, from 0 to 1. */
const seg = (t: number, a: number, b: number): number => clamp((t - a) / (b - a), 0, 1);
const easeIn = (t: number): number => t * t * t;
/** Swings to 1, overshoots and settles. */
const ring = (t: number, speed: number, fade: number): number => Math.exp(-t * fade) * Math.cos(t * speed);

/** Turns bones on top of whatever their animation clip says. Angles are in the character's own space:
 *  pitch leans forward, yaw turns to its left, roll tips to its right. */
class Bender {
  private turns = new Map<Object3D, [number, number, number]>();
  private body = new Quaternion(); private parent = new Quaternion(); private q = new Quaternion(); private e = new Euler();
  /** What each bone held before it was bent, and after. */
  private bent = new Map<Object3D, { was: Quaternion; now: Quaternion }>();
  constructor(private root: Object3D, private frame: Object3D) {}
  add(bone: Object3D | undefined, pitch: number, yaw = 0, roll = 0): void {
    if (!bone) return;
    const t = this.turns.get(bone);
    if (t) { t[0] += pitch; t[1] += yaw; t[2] += roll; } else this.turns.set(bone, [pitch, yaw, roll]);
  }
  apply(): void {
    // Clips only write a bone when its value changes, so bends on resting bones are taken back first or they would add up.
    for (const [bone, b] of this.bent) if (bone.quaternion.equals(b.now)) bone.quaternion.copy(b.was);
    this.bent.clear();
    if (!this.turns.size) return;
    this.root.updateWorldMatrix(true, true);
    this.frame.getWorldQuaternion(this.body);
    const inverse = this.body.clone().invert(), jobs: [Object3D, Quaternion][] = [];
    for (const [bone, [p, y, r]] of this.turns) {
      if (Math.abs(p) + Math.abs(y) + Math.abs(r) < 1e-4) continue;
      bone.parent!.getWorldQuaternion(this.parent);
      // Turn in the character's space, carried into the bone's parent space.
      this.q.setFromEuler(this.e.set(p, y, r, 'YXZ')).premultiply(this.body).multiply(inverse);
      const local = this.parent.clone().invert().multiply(this.q).multiply(this.parent);
      jobs.push([bone, local]);
    }
    for (const [bone, local] of jobs) { const was = bone.quaternion.clone(); bone.quaternion.premultiply(local).normalize(); this.bent.set(bone, { was, now: bone.quaternion.clone() }); }
    this.turns.clear();
  }
  /** Turns a chain of bones (nearest the hand first) until the hand gets to a point in the scene. Call after `apply`. */
  reach(chain: Object3D[], hand: Object3D, to: Vector3, weight: number): void {
    if (weight < 0.01 || !chain.length) return;
    this.root.updateWorldMatrix(true, true);
    const at = new Vector3(), end = new Vector3(), goal = hand.getWorldPosition(new Vector3()).lerp(to, weight), before = chain.map((b) => b.quaternion.clone());
    for (let i = 0; i < 5; i++) for (const bone of chain) {
      bone.getWorldPosition(at); hand.getWorldPosition(end);
      this.q.setFromUnitVectors(end.sub(at).normalize(), goal.clone().sub(at).normalize());
      bone.parent!.getWorldQuaternion(this.parent);
      bone.quaternion.premultiply(this.parent.clone().invert().multiply(this.q).multiply(this.parent)).normalize();
      bone.updateWorldMatrix(false, true);
    }
    chain.forEach((bone, i) => this.bent.set(bone, { was: this.bent.get(bone)?.was ?? before[i], now: bone.quaternion.clone() }));
  }
}

export type Build = 'punch' | 'swing' | 'pounce' | 'dive' | 'lash' | 'squash' | 'stomp' | 'cast' | 'still';
type Act = 'attack' | 'miss' | 'hit' | 'block' | 'floop' | 'cheer' | 'slump' | 'die' | 'arrive';
interface Limb { top: Object3D; low?: Object3D; end?: Object3D; side: number }
const WEAPON = /sword|spear|lance|axe|scythe|hammer|staff|club|mace|blade|knife|sickle|book|bike|guitar|flail|trident/i;
/** Cards whose nature says more than their bones. */
const NATURE: [RegExp, Build][] = [
  [/jackal|shark|creature_cow$|cowpurple/i, 'pounce'],
  [/scholar|wizard|witch|hag|ghost|spirit|mage|genie|djini|bard|priest|pult|cannon|barfer|lamp|eyeguy|psychic|phantom|banshee|headphone|cameradude|recordthug|pieclops|unicyclops/i, 'cast'],
  [/foot|golem|giant|wall|tree|stump|guardian|mausoleum|pyramid/i, 'stomp'],
  [/slimey|snowball|hailball|mouthball|cutie|pumpkin|mushroom|cube|blob|heart|steak|cow|onion|pie/i, 'squash'],
  [/bat|angeleye|pigeon|poultry|duck|owl|bird|bee|fly/i, 'dive'],
];

/** One creature on the table: its idle clip plus breathing, glances, attacks, reactions and exits made with its own bones. */
export class Puppet {
  readonly build: Build;
  /** Seconds from the start of an attack until it lands. */
  readonly contact: number;
  /** 0.6 for small fry up to 1.7 for giants. */
  readonly weight: number;
  /** Called at moments that need dust, light or sound. */
  onBeat: ((beat: 'step' | 'land' | 'swing' | 'cast') => void) | null = null;
  tired = false;
  private bend: Bender; private arms: Limb[] = []; private legs: Limb[] = []; private wings: Limb[] = []; private chain: Object3D[] = []; private loose: Object3D[] = [];
  private head?: Object3D; private jaw?: Object3D;
  private act: { kind: Act; at: number; reach: number; side: number; end?: () => void } | null = null; private beats = 0;
  private seed: number; private clock = 0; private glance = 0; private gaze = 0; private nextGlance = 1; private watch: number | null = null;
  private lag = { p: 0, v: 0, y: 0, w: 0 }; private was = new Vector3(); private speed = new Vector3(); private droop = 0;

  constructor(private body: Group, model: Object3D, id: string, height: number, width: number, private turn: number, still = false, private ahead = 1) {
    let h = 2166136261; for (const c of id) h = Math.imul(h ^ c.charCodeAt(0), 16777619); this.seed = (h >>> 0) / 2 ** 32;
    body.rotation.order = 'YXZ';
    this.bend = new Bender(model, body);
    this.weight = clamp((height * width) / 26, 0.6, 1.7);
    model.updateWorldMatrix(true, true);
    const inverse = body.matrixWorld.clone().invert(), at = new Vector3(), bones: { o: Object3D; n: string; x: number; y: number }[] = [];
    model.traverse((o) => { if (o instanceof Mesh || !o.name.startsWith('Puppet_') || o.name === 'Puppet_Root') return; at.setFromMatrixPosition(o.matrixWorld).applyMatrix4(inverse); bones.push({ o, n: o.name.slice(7), x: at.x, y: at.y }); });
    const under = (o: Object3D, re: RegExp): Object3D | undefined => { let hit: Object3D | undefined; o.traverse((c) => { if (!hit && c !== o && re.test(c.name)) hit = c; }); return hit; };
    const tops = (re: RegExp, not = /^$/) => bones.filter((b) => re.test(b.n) && !not.test(b.n) && !(re.test(b.o.parent!.name) && !not.test(b.o.parent!.name)));
    const limb = (b: { o: Object3D; x: number }, low: RegExp, end: RegExp): Limb => ({ top: b.o, low: under(b.o, low), end: under(b.o, end), side: Math.sign(b.x) || 1 });
    this.arms = tops(/upper_?arm|(^|_)[lr]_?arm$|arm_?[lr]$/i, /fore/i).slice(0, 4).map((b) => limb(b, /fore_?arm/i, /hand|palm|digit/i));
    this.legs = tops(/thigh|leg(?!end)/i, /upper/i).slice(0, 6).map((b) => limb(b, /calf|shin|knee|leg/i, /foot|ankle|paw/i));
    this.wings = tops(/wing/i).slice(0, 4).map((b) => limb(b, /wing/i, /wing\w*3/i));
    this.head = bones.find((b) => /head/i.test(b.n))?.o ?? bones.find((b) => /eyeball|^top$|^eye$/i.test(b.n))?.o;
    this.jaw = bones.find((b) => /jawbot|^jaw|mouth_?bot|mouth_?low|jaw$/i.test(b.n))?.o;
    this.chain = bones.filter((b) => /spine|neck|^mid$|ribcage|^l?palmbone|ankle/i.test(b.n)).map((b) => b.o).slice(0, 5);
    this.loose = bones.filter((b) => /tail|hair|cape|ribbon|tongue|skirt|robe|string|ear|beard|tentacle|bandage|belt|antenna|halo/i.test(b.n)).map((b) => b.o).slice(0, 14);
    const armed = bones.some((b) => WEAPON.test(b.n)), fourLegs = this.legs.length >= 4 || bones.some((b) => /back_?thigh/i.test(b.n)), nature = NATURE.find(([re]) => re.test(id))?.[1];
    this.build = still || !bones.length ? 'still' : fourLegs ? 'pounce' : nature ?? (this.wings.length >= 2 && this.legs.length < 2 ? 'dive' : this.arms.length >= 2 && armed ? 'swing' : this.arms.length >= 2 && this.legs.length >= 2 ? (this.seed < 0.3 ? 'swing' : 'punch')
      : this.arms.length >= 2 ? 'cast' : this.chain.length + this.loose.length >= 4 ? 'lash' : this.weight > 1.2 ? 'stomp' : 'squash');
    this.contact = { punch: 0.46, swing: 0.52, pounce: 0.48, dive: 0.5, lash: 0.44, squash: 0.52, stomp: 0.58, cast: 0.6, still: 0.45 }[this.build] + (this.weight - 1) * 0.1;
    this.clock = this.seed * 9;
  }
  get busy(): boolean { return this.act !== null; }
  /** Which of a few variants this creature uses. */
  private pick(n: number): number { return Math.floor(this.seed * 97) % n; }
  play(kind: Act, reach = 0, end?: () => void): void {
    this.act?.end?.();
    this.act = { kind, at: 0, reach, side: this.seed > 0.5 ? 1 : -1, end }; this.beats = 0;
  }
  /** Looks at something: a distance along the table to the character's left, or null to look around freely. */
  look(left: number | null): void { this.watch = left; }
  private beat(n: number, b: 'step' | 'land' | 'swing' | 'cast'): void { if (this.beats < n) { this.beats = n; this.onBeat?.(b); } }

  update(dt: number): void {
    const { body, bend } = this; this.clock += dt;
    // Everything below is written from scratch each frame, in the space of the slot; forward is where the body faces.
    let go = 0, up = 0, slide = 0, pitch = 0, yaw = 0, roll = 0, tall = 1, wide = 1;
    const c = this.clock, breath = Math.sin(c * (2.3 - this.weight * 0.6)), a = this.act;
    tall += breath * 0.013; wide -= breath * 0.007;
    if (this.build === 'dive') up += Math.sin(c * 2.1) * 0.22 + 0.2;
    if (this.build === 'cast' && !this.legs.length) up += Math.sin(c * 1.6) * 0.18 + 0.15;
    // Glances: now and then the head turns, sooner when something happens on the table.
    if ((this.nextGlance -= dt) < 0) { this.nextGlance = 1.6 + ((c * 7.13) % 1) * 3.4; this.gaze = ((c * 3.77) % 1) * 1.1 - 0.55; }
    this.glance = damp(this.glance, this.tired ? 0 : this.watch === null ? this.gaze : clamp(this.watch / 14, -0.8, 0.8), 6, dt);
    bend.add(this.head, -breath * 0.02, this.glance);
    this.chain.slice(0, 2).forEach((b) => bend.add(b, breath * 0.012, this.glance * 0.15));
    this.droop = damp(this.droop, this.tired && !a ? 1 : 0, 4, dt);
    if (this.droop > 0.01) { bend.add(this.head, 0.42 * this.droop); this.chain.forEach((b) => bend.add(b, 0.14 * this.droop)); this.arms.forEach((l) => bend.add(l.top, 0.12 * this.droop)); tall -= 0.05 * this.droop; pitch += 0.05 * this.droop; }

    if (a) {
      a.at += dt;
      const t = a.at, C = this.contact, away = Math.max(0, a.reach);
      const limbs = (list: Limb[], f: (l: Limb, i: number) => void) => list.forEach(f);
      const stride = (amount: number, speed = 17) => limbs(this.legs, (l, i) => { const s = Math.sin(c * speed + (i % 2 ? PI : 0) + (i > 1 ? PI / 2 : 0)); bend.add(l.top, s * 0.75 * amount); bend.add(l.low, Math.max(0, -s) * 0.8 * amount); });
      let length = 0.7;
      if (a.kind === 'attack' || a.kind === 'miss') {
        length = C + 0.62;
        const whiff = a.kind === 'miss', W = easeOut(seg(t, 0, C * 0.5)) * (1 - ease(seg(t, C * 0.6, C))), S = easeIn(seg(t, C * 0.55, C)) * (1 - ease(seg(t, C + 0.13, length))), T = ease(seg(t, C * 0.32, C)) * (1 - ease(seg(t, C + 0.17, length))), moving = Math.sin(seg(t, C * 0.32, C) * PI) + Math.sin(seg(t, C + 0.17, length) * PI);
        const v = this.pick(3), lead = this.arms.find((l) => l.side === a.side) ?? this.arms[0], other = this.arms.find((l) => l !== lead), hop = Math.sin(seg(t, C * 0.38, C) * PI), back = Math.sin(seg(t, C + 0.17, length) * PI);
        if (t > C * 0.5) this.beat(1, 'swing');
        go = away * T - W * 1.3;
        if (whiff) { roll += S * 0.35 * a.side; pitch += S * 0.4; slide = S * 2 * a.side; }
        switch (this.build) {
          case 'punch':
            stride(moving); up += hop * (v === 1 ? 0.5 : 1); pitch += -0.16 * W + 0.26 * S; if (t > C) this.beat(2, 'step');
            if (v === 2) { yaw += ease(seg(t, C * 0.42, C + 0.1)) * PI * 2 * a.side; const leg = this.legs[0]; bend.add(leg?.top, -1.7 * S); bend.add(leg?.low, 0.2 * W); limbs(this.arms, (l) => bend.add(l.top, 0, 0, l.side * 0.9 * S)); }
            else { this.chain.forEach((b) => bend.add(b, 0.08 * S, a.side * (0.28 * W - 0.34 * S))); bend.add(lead?.top, 0.95 * W - (v ? 2.35 : 1.6) * S); bend.add(lead?.low, -1.3 * W + 0.25 * S); bend.add(other?.top, -0.8 * W + 0.7 * S); bend.add(other?.low, -0.9 * S); if (v) up += S * 1.3; }
            break;
          case 'swing':
            stride(moving * 0.9); up += hop * 1.9 + back * 0.6; pitch += -0.22 * W + 0.3 * S; if (t > C) this.beat(2, 'step');
            if (v === 1) { yaw += a.side * (0.7 * W - 0.75 * S); limbs(this.arms, (l) => { bend.add(l.top, -1.1 * W - 1.2 * S, a.side * (1.1 * W - 1.2 * S)); bend.add(l.low, -0.5 * W); }); }
            else if (v === 2) { yaw += ease(seg(t, C * 0.45, C + 0.08)) * PI * 2 * -a.side; limbs(this.arms, (l) => bend.add(l.top, -1.4 * S, 0, l.side * 0.6 * S)); }
            else { this.chain.forEach((b) => bend.add(b, -0.2 * W + 0.3 * S)); limbs(this.arms, (l) => { bend.add(l.top, -2.5 * W - 0.7 * S); bend.add(l.low, -0.8 * W + 0.1 * S); }); }
            break;
          case 'pounce': {
            const crouch = W; tall -= crouch * 0.16; wide += crouch * 0.08; pitch += -0.1 * W - 0.38 * hop + 0.3 * S; up += hop * (3.2 + v) + back * 1.4; if (t > C) this.beat(2, 'land');
            limbs(this.legs, (l, i) => { const front = /front|_f\d?$|_f/i.test(l.top.name) || (this.legs.length < 4 && i < 2); bend.add(l.top, front ? -1.0 * hop - 0.5 * S + 0.4 * crouch : 0.95 * hop - 0.5 * crouch); bend.add(l.low, front ? 0.5 * hop : -0.4 * hop + 0.5 * crouch); });
            limbs(this.arms, (l) => bend.add(l.top, -1.3 * S - 0.6 * hop));
            bend.add(this.head, v === 1 ? 0.7 * W + 0.1 * S : -0.55 * W + 0.45 * S, v === 2 ? a.side * S * 0.6 : 0); bend.add(this.jaw, 0.75 * Math.max(W, hop) * (t < C ? 1 : 0));
            break;
          }
          case 'dive':
            up += W * 4.2 + hop * 1.2 + back * 2.4; pitch += -0.35 * W + 0.75 * S; if (v === 1) pitch -= ease(seg(t, C * 0.2, C)) * PI * 2; if (v === 2) roll += ease(seg(t, C * 0.3, C)) * PI * 2 * a.side;
            limbs(this.wings, (l) => { const f = Math.sin(t * 30) * 0.55 * (1 - S) + S * 0.7; bend.add(l.top, 0, 0, l.side * f); bend.add(l.low, 0, 0, l.side * f * 0.7); });
            limbs(this.legs, (l) => bend.add(l.top, -0.9 * S)); bend.add(this.jaw, 0.6 * W);
            break;
          case 'lash':
            go = away * T * 0.62 - W * 1.2; pitch += -0.12 * W + 0.12 * S; tall += -0.1 * W + 0.12 * S;
            this.chain.forEach((b, i) => bend.add(b, -0.42 * easeOut(seg(t, i * 0.02, C * 0.55)) * (1 - seg(t, C * 0.55, C)) + 0.36 * S, v === 1 ? Math.sin(c * 14 - i) * 0.16 * W : 0)); bend.add(this.head, -0.6 * W + 0.25 * S); bend.add(this.jaw, 0.85 * Math.max(W, 0) * (t < C ? 1 : 0));
            this.loose.forEach((b, i) => bend.add(b, 0, Math.sin(c * 13 - i * 0.7) * 0.3 * (W + S)));
            break;
          case 'squash': {
            const land = t > C ? ring(t - C, 22, 9) : 0; tall += -0.34 * W + 0.3 * hop - 0.42 * land; wide += 0.2 * W - 0.12 * hop + 0.26 * land; up += hop * (5 + v * 0.8) + back * 1.8; if (t > C) this.beat(2, 'land');
            if (v) pitch += ease(seg(t, C * 0.38, C)) * PI * 2 * (v === 1 ? 1 : 0); if (v === 2) roll += ease(seg(t, C * 0.38, C)) * PI * 2 * a.side; stride(moving * 0.5);
            limbs(this.arms, (l) => bend.add(l.top, 0, 0, l.side * (1.1 * hop + 0.5 * land)));
            break;
          }
          case 'stomp': {
            const land = t > C ? ring(t - C, 18, 8) : 0; go = away * T * 0.92 - W; up += hop * 5.4 + back * 0.9; pitch += -0.42 * W - 0.15 * hop + 0.34 * S; tall += -0.12 * W + 0.12 * hop - 0.22 * land; wide += 0.13 * land; stride(moving * 0.7, 11); if (t > C) this.beat(2, 'land');
            this.chain.forEach((b) => bend.add(b, -0.16 * W + 0.16 * S)); limbs(this.arms, (l) => { bend.add(l.top, -2.6 * W - 0.9 * S); bend.add(l.low, -0.5 * W); });
            break;
          }
          case 'cast':
            go = -W * 0.8 + S * 1.6; up += W * 1.7 + S * 0.4; pitch += -0.16 * W + 0.26 * S; if (t > C * 0.62) this.beat(2, 'cast');
            this.chain.forEach((b) => bend.add(b, -0.14 * W + 0.16 * S)); bend.add(this.head, -0.3 * W + 0.2 * S); bend.add(this.jaw, 0.6 * S);
            limbs(this.arms, (l) => { bend.add(l.top, -2.1 * W - 1.5 * S, 0, l.side * (0.5 * W - 0.1 * S)); bend.add(l.low, -0.6 * W + 0.15 * S); }); limbs(this.wings, (l) => bend.add(l.top, 0, 0, l.side * (0.8 * W - 0.6 * S)));
            if (v === 1) yaw += ease(seg(t, 0, C * 0.8)) * PI * 2 * a.side; tall += 0.08 * W; this.loose.forEach((b, i) => bend.add(b, Math.sin(c * 11 - i) * 0.2 * (W + S)));
            break;
          case 'still': go = away * T * 0.5; up += hop * 1.5; pitch += 0.25 * S; break;
        }
      } else if (a.kind === 'hit') {
        length = 0.75; const k = ring(t, 15, 5.5), far = Math.exp(-t * 5) * seg(t, 0, 0.05) / this.weight;
        go = -2.6 * far; pitch -= 0.34 * k * seg(t, 0, 0.04) / this.weight; roll += 0.16 * k * a.side; tall += 0.1 * k; wide -= 0.05 * k; slide = Math.sin(t * 46) * 0.22 * Math.exp(-t * 9);
        this.chain.forEach((b) => bend.add(b, -0.26 * k)); bend.add(this.head, -0.65 * k, 0.5 * k * a.side); bend.add(this.jaw, 0.5 * Math.exp(-t * 5)); limbs(this.arms, (l) => bend.add(l.top, -0.75 * k, 0, l.side * 0.5 * k)); limbs(this.wings, (l) => bend.add(l.top, 0, 0, l.side * 0.8 * k)); limbs(this.legs, (l, i) => bend.add(l.top, (i % 2 ? 0.3 : -0.35) * k));
      } else if (a.kind === 'block') {
        length = 0.62; const k = easeOut(seg(t, 0, 0.09)) * (1 - ease(seg(t, 0.26, length)));
        go = -1.1 * k; tall -= 0.1 * k; wide += 0.05 * k; pitch += 0.16 * k; yaw += 0.35 * k * a.side; limbs(this.arms, (l) => { bend.add(l.top, -1.35 * k, l.side * -0.35 * k); bend.add(l.low, -1.2 * k); }); limbs(this.wings, (l) => bend.add(l.top, 0, -l.side * 0.9 * k)); bend.add(this.head, 0.35 * k); this.chain.forEach((b) => bend.add(b, 0.1 * k)); limbs(this.legs, (l) => bend.add(l.top, 0, 0, l.side * 0.2 * k));
      } else if (a.kind === 'floop') {
        length = 1; const W = easeOut(seg(t, 0, 0.2)) * (1 - seg(t, 0.2, 0.32)), J = Math.sin(seg(t, 0.24, 0.72) * PI), land = t > 0.72 ? ring(t - 0.72, 22, 10) : 0;
        tall += -0.24 * W + 0.12 * J - 0.2 * land; wide += 0.13 * W - 0.05 * J + 0.12 * land; up += J * 3.6; yaw += ease(seg(t, 0.24, 0.74)) * PI * 2 * a.side; if (t > 0.72) this.beat(1, 'land');
        limbs(this.arms, (l) => { bend.add(l.top, -2.5 * J, 0, l.side * 0.5 * J); bend.add(l.low, 0.3 * J); }); limbs(this.wings, (l) => bend.add(l.top, 0, 0, l.side * Math.sin(t * 34) * 0.7 * J)); limbs(this.legs, (l) => { bend.add(l.top, -0.5 * J, 0, l.side * 0.3 * J); bend.add(l.low, 0.8 * J); }); bend.add(this.head, -0.35 * J); bend.add(this.jaw, 0.6 * J);
      } else if (a.kind === 'arrive') {
        length = 0.9; const land = ring(t, 17, 6.5) * seg(t, 0, 0.03); tall += -0.3 * land; wide += 0.17 * land; bend.add(this.head, 0.4 * land); limbs(this.arms, (l) => bend.add(l.top, 0, 0, l.side * 0.7 * land)); this.chain.forEach((b) => bend.add(b, 0.12 * land));
      } else if (a.kind === 'cheer') {
        length = 3; const f = 6 + this.seed * 2.5, J = Math.abs(Math.sin(t * f * 0.5)), out = 1 - seg(t, 2.6, 3); up += J * (1.6 / this.weight) * out; tall += (J - 0.5) * 0.12 * out; yaw += Math.sin(t * 3) * 0.3 * out;
        limbs(this.arms, (l) => { bend.add(l.top, -2.4 * out, 0, l.side * (0.3 + Math.sin(t * f) * 0.3) * out); }); limbs(this.wings, (l) => bend.add(l.top, 0, 0, l.side * Math.sin(t * 22) * 0.6 * out)); limbs(this.legs, (l, i) => bend.add(l.low, J * 0.6 * out * (i % 2 ? 1 : 0.6))); bend.add(this.head, -0.25 * out, 0, Math.sin(t * f * 0.5) * 0.2 * out); bend.add(this.jaw, J * 0.5 * out);
      } else if (a.kind === 'slump') {
        length = 3; const k = ease(seg(t, 0, 0.6)) * (1 - ease(seg(t, 2.5, 3))); tall -= 0.09 * k; pitch += 0.14 * k; bend.add(this.head, 0.65 * k, Math.sin(t * 2.4) * 0.25 * k); this.chain.forEach((b) => bend.add(b, 0.16 * k)); limbs(this.arms, (l) => bend.add(l.top, 0.2 * k, 0, -l.side * 0.1 * k)); limbs(this.wings, (l) => bend.add(l.top, 0, 0, -l.side * 0.6 * k));
      } else if (a.kind === 'die') {
        length = 1.15; const f = easeIn(seg(t, 0.1, 0.55)), jolt = ring(t, 16, 6), v = this.build === 'squash' ? 2 : this.build === 'dive' ? 1 : this.build === 'cast' && !this.legs.length ? 3 : this.build === 'stomp' ? 0 : this.pick(2) ? 0 : 4, bounce = t > 0.55 ? Math.abs(ring(t - 0.55, 14, 9)) * 0.14 : 0;
        go = -2.2 * easeOut(seg(t, 0, 0.35));
        if (v === 0) { pitch -= f * 1.42 - bounce; up += f * 0.4; }
        if (v === 4) { roll += (f * 1.42 - bounce) * a.side; yaw += f * 0.6; up += f * 0.4; }
        if (v === 1) { up += Math.sin(seg(t, 0, 0.6) * PI) * 2.2; yaw += t * 9 * a.side; pitch += f * 1.2; tall -= f * 0.2; }
        if (v === 2) { const m = ease(seg(t, 0.12, 0.8)); tall -= 0.86 * m; wide += 0.55 * m; }
        if (v === 3) { up += easeIn(seg(t, 0.1, 1.1)) * 9; yaw += t * 5; tall += 0.35 * seg(t, 0.2, 1.1); wide -= 0.4 * seg(t, 0.2, 1.1); }
        if (t > 0.55 && v !== 3 && v !== 2) this.beat(1, 'land');
        this.chain.forEach((b) => bend.add(b, -0.24 * jolt - 0.1 * f)); bend.add(this.head, -0.6 * jolt - 0.5 * f, 0, 0.4 * f * a.side); limbs(this.arms, (l) => { bend.add(l.top, -0.9 * jolt - 0.5 * f, 0, l.side * 0.9 * f); bend.add(l.low, -0.3 * f); }); limbs(this.legs, (l, i) => { bend.add(l.top, (i % 2 ? 0.2 : -0.5) * f); bend.add(l.low, 0.4 * f); }); limbs(this.wings, (l) => bend.add(l.top, 0, 0, -l.side * 0.9 * f)); bend.add(this.jaw, 0.5 * f);
      }
      if (t >= length) { const { end } = a; if (a.kind !== 'die') this.act = null; else a.end = undefined; end?.(); }
    }
    // Forward is where the body faces, except for standing cards, which always face the player.
    go *= this.ahead; pitch *= this.ahead;
    const fx = Math.sin(this.turn), fz = Math.cos(this.turn);
    body.position.set(fx * go + fz * slide, Math.max(0, up), fz * go - fx * slide);
    body.rotation.set(pitch, this.turn + yaw, roll);
    body.scale.set(wide, Math.max(0.05, tall), wide);
    // Tails, ears, hair and robes trail behind the movement.
    if (this.loose.length && dt > 0) {
      const s = this.speed.copy(body.position).sub(this.was).divideScalar(Math.max(dt, 0.008)); this.was.copy(body.position);
      const L = this.lag, push = clamp(s.x * fx + s.z * fz, -40, 40) * -0.018 + clamp(s.y, -30, 30) * -0.022, h = Math.min(dt, 0.033);
      L.v += ((push - L.p) * 150 - L.v * 11) * h; L.p = clamp(L.p + L.v * h, -0.7, 0.7);
      const wave = Math.sin(c * 1.7) * 0.03;
      this.loose.forEach((b, i) => bend.add(b, -L.p * 0.6, wave * (1 + i * 0.2)));
    }
    bend.apply();
  }
}

// ---- heroes ----
export type Mood = 'play' | 'rare' | 'happy' | 'sad' | 'defeated';
type Face = 'idle' | Mood;
/** Cells of a hero's face sheet, open and closed eyes: [idle, happy, sad, defeated, play]. One number: no blinking there. */
type Sheet = [open: number, shut?: number][];
const FACES: Record<string, Sheet> = {
  ash: [[0, 1], [4, 5], [10, 11], [6], [7, 8]], bananaguard: [[0, 1], [4, 5], [6, 7], [8, 9], [14, 15]], bmo: [[0, 1], [2, 3], [5, 6], [7], [4]], cinamonbunn: [[0, 1], [4, 5], [6, 7], [12, 13], [2, 3]],
  drdonut: [[0, 1], [4, 5], [6], [9], [2, 3]], earloflemongrab: [[0, 1], [2, 3], [7], [6], [4, 5]], finn: [[0, 1], [2, 3], [6, 7], [8, 9], [13, 14]], flameprincess: [[0, 1], [6, 7], [9, 10], [4, 5], [2, 3]],
  ghostjake: [[0], [2], [9], [6], [3]], jake: [[0], [2], [9], [6], [3]], gunter: [[0], [0], [1], [1], [1]], hunsonabadeer: [[0], [1], [5], [3], [2]], iceking: [[9], [12], [11], [10], [13]],
  lumpyspaceprincess: [[0, 1], [2], [5, 6], [7, 8], [3, 4]], magicman: [[0, 1], [4, 5], [11, 9], [6], [7, 8]], marceline: [[0, 1], [4, 2], [10, 11], [7, 6], [2]], peppermintbutler: [[0, 1], [4, 5], [6, 7], [8, 9], [2, 3]],
  princessbubblegum: [[0, 1], [4], [7, 8], [9], [2, 3]], princesscookie: [[9], [1], [10], [3], [2]], ricardioheartguy: [[0, 1], [5, 6], [7, 8], [3], [4, 2]],
};
const EYES: Sheet = [[0, 1], [2, 3], [5, 7], [6], [0, 1]]; // Ice King keeps his on a mesh of their own
const ORDER: Face[] = ['idle', 'happy', 'sad', 'defeated', 'play'];

/** A hero's drawn face: it changes with the mood and blinks. */
class Faces {
  private all: { map: Texture; cell: number; sheet: Sheet; shown: number }[] = []; private blink = 2; private shut = 0;
  constructor(object: Object3D, file: string) {
    const name = file.replace(/^l_/, '').replace(/^finn.+/, 'finn'), sheet = FACES[name];
    object.traverse((o) => {
      if (!(o instanceof Mesh) || !/^M_(MOUTH|EYES)$/.test(o.name) || !sheet) return;
      const m = (o.material as Material & { map: Texture }).clone(), uv = o.geometry.attributes.uv; m.map = m.map.clone(); m.onBeforeCompile = o.material.onBeforeCompile; m.customProgramCacheKey = o.material.customProgramCacheKey; o.material = m;
      let u = 0, v = 0; for (let i = 0; i < uv.count; i++) { u += uv.getX(i); v += uv.getY(i); }
      const cell = Math.floor((u / uv.count) * 4) + Math.floor((v / uv.count) * 4) * 4;
      this.all.push({ map: m.map, cell, sheet: o.name === 'M_EYES' ? EYES : sheet, shown: cell });
    });
  }
  show(face: Face, dt = 0): void {
    if (this.shut > 0) this.shut -= dt; else if ((this.blink -= dt) < 0) { this.shut = 0.13; this.blink = Math.random() < 0.2 ? 0.22 : 1.6 + Math.random() * 3.6; }
    for (const f of this.all) {
      const [open, shut] = f.sheet[Math.max(0, ORDER.indexOf(face === 'rare' ? 'play' : face))], cell = this.shut > 0 && shut !== undefined ? shut : open;
      if (cell === f.shown) continue;
      f.shown = cell; f.map.offset.set(((cell % 4) - (f.cell % 4)) / 4, (Math.floor(cell / 4) - Math.floor(f.cell / 4)) / 4);
    }
  }
}

/** A seated hero: original clips for moods, a face that blinks and changes, and a head that follows the duel. */
export class Hero {
  readonly mixer: AnimationMixer;
  private clips: Map<string, AnimationClip>; private current: AnimationAction | null = null; private stuck = false; private face: Face = 'idle';
  private faces: Faces;
  private head?: Object3D; private chest?: Object3D; private bend: Bender;
  private bored = 6; private gaze = 0; private watch: number | null = null; private clock = Math.random() * 9; private free = 0;
  constructor(object: Object3D, clips: AnimationClip[], file: string) {
    this.mixer = new AnimationMixer(object); this.clips = new Map(clips.map((c) => [c.name, c])); this.bend = new Bender(object, object);
    this.faces = new Faces(object, file);
    object.traverse((o) => {
      if (/^Puppet_Head$/i.test(o.name)) this.head ??= o;
      if (/^Puppet_Spine1?$/i.test(o.name)) this.chest = o;
    });
    this.mixer.addEventListener('finished', () => { if (!this.stuck) this.act('idle'); });
    this.act('idle'); this.mixer.update(0); this.faces.show(this.face);
  }
  private act(name: Face | 'fidget'): void {
    const clip = this.clips.get(name) ?? (name === 'rare' ? this.clips.get('play') : undefined);
    if (!clip) return;
    const next = this.mixer.clipAction(clip);
    if (next === this.current) return;
    next.reset();
    if (name !== 'idle') { next.setLoop(LoopOnce, 1); next.clampWhenFinished = true; }
    next.play();
    if (this.current) next.crossFadeFrom(this.current, 0.28, false);
    this.current = next; this.free = name === 'idle' ? 0 : clip.duration;
    if (name !== 'fidget') this.face = name;
  }
  mood(m: Mood): void { if (this.stuck || calm.matches) return; this.act(m); if (m === 'defeated') this.stuck = true; }
  look(left: number | null): void { this.watch = left; }
  private cards: { hand: Object3D; chain: Object3D[]; at: Vector3; up: number } | null = null;
  /** Holds a hand of cards up at a point in the scene, until all is lost. */
  carry(mount: Object3D, at: Vector3): void {
    const chain: Object3D[] = []; for (let o = mount.parent; o; o = o.parent) if (/arm/i.test(o.name)) chain.push(o); else if (chain.length) break;
    this.cards = { hand: mount, chain, at, up: 1 };
  }
  update(dt: number): void {
    this.mixer.update(dt); this.clock += dt;
    if (this.face === 'idle' && (this.bored -= dt) < 0) { this.bored = 9 + Math.random() * 9; this.act('fidget'); }
    this.faces.show(this.face, dt);
    // Clips that act keep the head; while idle it follows what happens on the table.
    this.free = Math.max(0, this.free - dt);
    const wander = Math.sin(this.clock * 0.43) * 0.12 + Math.sin(this.clock * 0.19 + 2) * 0.1;
    this.gaze = damp(this.gaze, this.free || this.stuck ? 0 : this.watch === null ? wander : clamp(this.watch / 34, -0.5, 0.5), 3.5, dt);
    this.bend.add(this.head, this.watch === null ? 0.02 : 0.1 * (this.free ? 0 : 1), this.gaze, Math.sin(this.clock * 0.6) * 0.02); this.bend.add(this.chest, Math.sin(this.clock * 1.7) * 0.012, this.gaze * 0.2);
    this.bend.apply();
    if (this.cards) { const c = this.cards; c.up = damp(c.up, this.stuck ? 0 : 1, 5, dt); this.bend.reach(c.chain, c.hand, c.at.clone().add(new Vector3(0, Math.sin(this.clock * 1.1) * 0.35, this.gaze * 1.5)), c.up); }
  }
}

/** A hero on foot. The original models only have seated clips, so they are stood up in the pose they were built in and walk with their own bones. */
export class Walker {
  /** Height of the standing model, in its own units. */
  readonly height: number;
  cheer = 0;
  private bend: Bender; private faces: Faces; private legs: { top: Object3D; low?: Object3D; side: number }[] = []; private arms: { top: Object3D; low?: Object3D; side: number }[] = [];
  private head?: Object3D; private chest?: Object3D; private step = 0; private go = 0; private air = 0; private lean = 0; private clock = 0;
  /** `frame` is the group around the model; its +z is forward. The model must be its child, with no turn of its own. */
  constructor(private object: Object3D, frame: Object3D, file: string) {
    let body: SkinnedMesh | null = null;
    object.traverse((o) => { if (o instanceof SkinnedMesh && (!body || o.skeleton.bones.length > body.skeleton.bones.length)) body = o; });
    this.faces = new Faces(object, file); this.bend = new Bender(object, frame);
    const main = body as SkinnedMesh | null;
    if (!main) { this.height = 60; return; }
    frame.updateWorldMatrix(true, true);
    // The mesh was modelled lying along z, so the frame is tipped upright. Eyelids and the like keep their place on the head.
    const rest = new Map(main.skeleton.bones.map((b, i) => [b as Object3D, main.skeleton.boneInverses[i].clone().invert()])), upright = object.matrixWorld.clone().multiply(new Matrix4().makeRotationX(-PI / 2));
    object.traverse((o) => {
      const want = rest.get(o);
      if (want) { o.parent!.matrixWorld.clone().invert().multiply(upright).multiply(want).decompose(o.position, o.quaternion, o.scale); o.updateMatrix(); }
      o.updateWorldMatrix(false, false);
    });
    main.geometry.computeBoundingBox();
    const { min, max } = main.geometry.boundingBox!, find = (re: RegExp): Object3D | undefined => { let hit: Object3D | undefined; object.traverse((o) => { if (!hit && re.test(o.name)) hit = o; }); return hit; };
    object.position.y -= min.z * object.scale.y; this.height = max.z - min.z;
    this.head = find(/^Puppet_Head$/i); this.chest = find(/^Puppet_Spine1?$/i);
    const left = find(/L_Thigh$|ThighL$/), right = find(/R_Thigh$|ThighR$/);
    if (left && right) this.legs = [{ top: left, low: find(/L_Calf$|CalfL$|^Puppet_Calf$/), side: 1 }, { top: right, low: find(/R_Calf$|CalfR$/), side: -1 }];
    // Arms are modelled stretched out; let them hang.
    const world = new Quaternion(), turn = new Quaternion(), above = new Quaternion(), from = new Vector3(), to = new Vector3();
    frame.getWorldQuaternion(world);
    const set = (b: Object3D, x: number, z: number) => { turn.setFromEuler(new Euler(x, 0, z)).premultiply(world).multiply(world.clone().invert()); b.parent!.getWorldQuaternion(above); b.quaternion.premultiply(above.clone().invert().multiply(turn).multiply(above)); b.updateWorldMatrix(false, true); };
    for (const [side, up, low] of [[1, find(/L_UpperArm$/), find(/L_Forearm$/)], [-1, find(/R_UpperArm$/), find(/R_Forearm$/)]] as const) {
      if (!up || !low) continue;
      low.getWorldPosition(to).sub(up.getWorldPosition(from)).applyQuaternion(world.clone().invert());
      set(up, 0, -Math.sign(to.x) * (Math.atan2(Math.abs(to.x), -to.y) - 0.2)); set(low, -0.3, 0);
      this.arms.push({ top: up, low, side });
    }
  }
  /** `pace` is the ground covered per second in body heights; `rise` is above 0 in the air. */
  update(dt: number, pace: number, rise: number, turning = 0): void {
    const { bend } = this;
    this.clock += dt; this.cheer = Math.max(0, this.cheer - dt);
    this.go = damp(this.go, Math.min(1.25, pace / 3.2), 10, dt); this.air = damp(this.air, rise > 0.05 ? 1 : 0, 14, dt); this.lean = damp(this.lean, turning, 6, dt);
    this.step += dt * (3.2 + pace * 1.75) * (this.go > 0.03 ? 1 : 0);
    const g = this.go * (1 - this.air), s = Math.sin(this.step), c = Math.cos(this.step), idle = 1 - Math.min(1, this.go), breath = Math.sin(this.clock * 1.9), joy = Math.min(1, this.cheer * 3);
    for (const l of this.legs) {
      bend.add(l.top, -s * l.side * 0.75 * g - this.air * (l.side > 0 ? 0.75 : -0.25));
      bend.add(l.low, Math.max(0, -c * l.side) * 1.05 * g + 0.8 * this.air);
    }
    for (const a of this.arms) {
      bend.add(a.top, s * a.side * 0.7 * g - this.air * 0.5, 0, a.side * (this.air * 0.9 + breath * 0.025 * idle + joy * 2.4 * (0.9 + 0.1 * Math.sin(this.clock * 14))));
      bend.add(a.low, -0.55 * g * Math.min(1, this.go));
    }
    bend.add(this.chest, 0.1 * g + breath * 0.012, -s * 0.1 * g, -this.lean * 0.12); bend.add(this.head, -0.06 * g + breath * 0.01, Math.sin(this.clock * 0.5) * 0.25 * idle);
    bend.apply();
    // Those without legs to show bob along instead.
    this.object.parent!.position.y = this.legs.length ? Math.abs(c) * 0.05 * this.height * this.object.scale.y * g : (0.03 + 0.05 * Math.abs(s) * g) * this.height * this.object.scale.y;
    this.faces.show(this.cheer > 0 ? 'happy' : 'idle', dt);
  }
}
