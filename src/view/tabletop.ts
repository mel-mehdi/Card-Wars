import { BoxGeometry, CanvasTexture, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, Raycaster, SRGBColorSpace, Vector3, type Object3D, type Texture } from 'three';
import type { Battle } from '../engine/battle';
import type { CardDef, Side } from '../engine/types';
import { makeCanvas, type Assets } from './assets';
import { calm, easeOut, GROUND, LANE_Z, paint, type Tweens } from './kit3d';

const RATIO = 479 / 338, LONG = 5.7, EDGE = 27.1;
const FLAT_CARD = new PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
interface Lying { uid: number; def: CardDef; mesh: Mesh<PlaneGeometry, MeshStandardMaterial>; home: Vector3 }

/** The cardboard side of the game: played cards beside their lanes, both decks, and the cards the opponent holds. */
export class Tabletop {
  private group = new Group(); private lying = new Map<string, Lying>(); private faces = new Map<string, Texture>(); private back: Texture;
  private decks: { pile: Mesh; top: Mesh; at: Vector3 }[] = []; private table = GROUND - 0.85;
  private fan = new Group(); private hold: { hand: Object3D } | null = null; private held = -1; private sway = 0;
  private splats = new Map<string, Mesh<PlaneGeometry, MeshBasicMaterial>>(); private ink: Texture;

  constructor(scene: Object3D, private art: Assets, private tweens: Tweens) {
    this.back = this.picture((g, w, h) => art.draw(g, 'CardBack', 0, 0, w, h), 170);
    this.ink = paint(256, 256, (g) => {
      g.translate(128, 128); g.fillStyle = '#0d0a12'; g.beginPath();
      for (let i = 0; i < 34; i++) { const a = (i / 34) * Math.PI * 2, r = i % 2 ? 58 + ((i * 37) % 13) : 92 + ((i * 53) % 31); g.lineTo(Math.cos(a) * r, Math.sin(a) * r); }
      g.closePath(); g.fill();
    });
    scene.add(this.group, this.fan);
  }
  private picture(draw: (g: CanvasRenderingContext2D, w: number, h: number) => void, w: number): Texture {
    const h = Math.round(w * RATIO), [c, g] = makeCanvas(w, h); g.imageSmoothingQuality = 'high'; draw(g, w, h);
    const t = new CanvasTexture(c); t.colorSpace = SRGBColorSpace; t.anisotropy = 8; return t;
  }
  private card(map: Texture): Mesh<PlaneGeometry, MeshStandardMaterial> {
    const m = new Mesh(FLAT_CARD, new MeshStandardMaterial({ map, roughness: 0.55, alphaTest: 0.5 }));
    m.scale.set(LONG / RATIO, 1, LONG); m.receiveShadow = true;
    return m;
  }
  private face(def: CardDef): Texture {
    let t = this.faces.get(def.id);
    if (!t) { const pic = this.art.card(def, 150); t = this.picture((g, w, h) => g.drawImage(pic, 0, 0, w, h), 170); this.faces.set(def.id, t); }
    return t;
  }
  /** Finds the table top under the cards and sets the decks down on it. */
  settle(table: Object3D | null): void {
    if (table) {
      table.updateWorldMatrix(true, true);
      const heights = [[EDGE, 0], [-EDGE, 0], [8, -26]].map(([x, z]) => new Raycaster(new Vector3(x, 1.5, z), new Vector3(0, -1, 0), 0, 5).intersectObject(table, true).find((h) => h.object.visible)?.point.y).filter((y) => y !== undefined);
      if (heights.length) this.table = Math.max(...heights);
    }
    const side = paint(64, 64, (g) => { g.fillStyle = '#efe2bd'; g.fillRect(0, 0, 64, 64); g.fillStyle = '#b89f72'; for (let y = 3; y < 64; y += 6) g.fillRect(0, y, 64, 2); });
    for (const s of [1, -1]) {
      const at = new Vector3(s * 10, this.table, -25.6), pile = new Mesh(new BoxGeometry(LONG / RATIO, 1, LONG), new MeshStandardMaterial({ map: side, roughness: 0.9 })), top = this.card(this.back);
      pile.castShadow = pile.receiveShadow = true;
      for (const m of [pile, top]) { m.position.copy(at); m.rotation.y = (s * Math.PI) / 2 + 0.12 * s; this.group.add(m); }
      this.decks.push({ pile, top, at });
    }
  }
  /** Gives the opponent a hand of cards at the place their model keeps for it. */
  seat(person: Object3D): Object3D | null {
    let hand: Object3D | undefined; person.traverse((o) => { if (/CardsHand$/.test(o.name)) hand = o; });
    if (hand) this.hold = { hand };
    return hand ?? null;
  }
  /** Where a player's cards come from, for flights in and out. */
  origin(side: Side): Vector3 { return side === 1 && this.held > 0 && this.hold ? this.fan.position.clone() : (this.decks[side]?.at.clone() ?? new Vector3(side ? -30 : 30, GROUND, 0)); }

  /** Matches decks, held cards and played cards to the duel. */
  sync(battle: Battle, quiet: boolean): void {
    battle.players.forEach((p, s) => {
      const d = this.decks[s], n = p.deck.length, h = Math.min(4, n * 0.085);
      if (d) { d.pile.visible = d.top.visible = n > 0; d.pile.scale.y = Math.max(0.01, h); d.pile.position.y = this.table + h / 2; d.top.position.y = this.table + h + 0.04; }
      const near = s === 0 ? 1 : -1, wanted = new Set<string>();
      p.lanes.forEach((l, lane) => {
        const cards = [l.creature, l.building].filter((c) => !!c);
        cards.forEach((c, i) => {
          const key = `${s}${lane}${c === l.building ? 'b' : ''}`, old = this.lying.get(key); wanted.add(key);
          const home = new Vector3(near * EDGE, this.table + 0.1 + i * 0.02, LANE_Z[lane] + (cards.length > 1 ? (i ? 2.35 : -2.35) : 0));
          if (old?.uid === c.uid) { if (!old.home.equals(home)) { old.home.copy(home); const from = old.mesh.position.clone(); this.tweens.add(260, (t) => old.mesh.position.lerpVectors(from, home, easeOut(t))); } return; }
          if (old) this.lift(key, old);
          const mesh = this.card(this.face(c.def)), turn = (near * Math.PI) / 2 + Math.sin(c.uid * 7.3) * 0.05;
          mesh.rotation.y = turn; mesh.position.copy(home); this.group.add(mesh);
          const mine = { uid: c.uid, def: c.def, mesh, home }; this.lying.set(key, mine);
          if (quiet || calm.matches) return;
          const from = home.clone().add(new Vector3(near * 9, 5, 0)); mesh.position.copy(from);
          this.tweens.add(420, (t) => { const k = easeOut(t); mesh.position.lerpVectors(from, mine.home, k); mesh.rotation.y = turn + (1 - k) * 0.9; });
        });
      });
      for (const [key, l] of [...this.lying]) if (key[0] === String(s) && !wanted.has(key)) this.lift(key, l);
    });
    this.deal(battle.players[1].hand.length);
  }
  /** A card leaves the table towards the edge. */
  private lift(key: string, l: Lying): void {
    this.lying.delete(key);
    const { mesh } = l, from = mesh.position.clone(), out = Math.sign(from.x), end = () => { mesh.removeFromParent(); mesh.material.dispose(); };
    if (calm.matches) { end(); return; }
    this.tweens.add(520, (t) => { mesh.position.set(from.x + out * t * 9, from.y + Math.sin(t * Math.PI) * 3, from.z); mesh.rotation.z = t * 2.4 * out; mesh.material.opacity = 1 - t; mesh.material.transparent = t > 0.5; }, end);
  }
  private deal(count: number): void {
    const n = Math.min(8, count); if (n === this.held || !this.hold) return;
    this.held = n;
    // Each child is a pivot holding one card; the geometry and the picture are shared, so only materials go.
    this.fan.traverse((o) => { if (o instanceof Mesh) (o.material as MeshStandardMaterial).dispose(); });
    this.fan.clear();
    for (let i = 0; i < n; i++) {
      const pivot = new Group(), c = this.card(this.back), mid = i - (n - 1) / 2;
      // Backs towards us; each card turns about the bottom of the fan.
      c.rotation.x = Math.PI / 2; c.position.set(0, 4.2, i * 0.07); c.castShadow = true; c.scale.multiplyScalar(1.15); c.renderOrder = i;
      pivot.rotation.z = -mid * Math.min(0.24, 1.3 / n); pivot.add(c); this.fan.add(pivot);
    }
  }
  /** Leaves a black burst where a creature fell; a new one covers it. */
  splat(side: Side, lane: number, x: number): void {
    this.wipe(side, lane);
    const m = new Mesh(FLAT_CARD, new MeshBasicMaterial({ map: this.ink, transparent: true, depthWrite: false, opacity: 0.9 })), size = 7.4;
    m.position.set((side ? -1 : 1) * x, GROUND + 0.33, LANE_Z[lane]); m.rotation.y = lane * 1.7 + side; m.renderOrder = 1; this.group.add(m); this.splats.set(`${side}${lane}`, m);
    if (calm.matches) m.scale.setScalar(size); else this.tweens.add(260, (t) => m.scale.setScalar(size * (0.2 + 0.8 * easeOut(t)) * (1 + Math.sin(t * Math.PI) * 0.12)));
  }
  wipe(side: Side, lane: number): void {
    const key = `${side}${lane}`, m = this.splats.get(key); if (!m) return;
    this.splats.delete(key); this.tweens.add(400, (t) => { m.material.opacity = 0.9 * (1 - t); }, () => { m.removeFromParent(); m.material.dispose(); });
  }
  update(dt: number): void {
    if (!this.hold) return;
    // The fan follows the hand but keeps its backs to us.
    this.sway += dt; this.hold.hand.getWorldPosition(this.fan.position);
    this.fan.rotation.set(0, Math.PI / 2 - 0.12, 0); this.fan.rotateX(-0.12 + Math.sin(this.sway * 1.3) * 0.02);
  }
  dispose(): void { for (const t of [...this.faces.values(), this.back, this.ink]) t.dispose(); }
}
