import { Battle, foeOf } from '../engine/battle';
import { chooseAction, MAX_MOVES } from '../engine/ai';
import type { Action, Card, CardDef, Creature, GameEvent, Land, LeaderDef, Pick, QuestDef, RingResult, Side } from '../engine/types';
import type { Profile } from '../meta/save';
import type { OnlineDuel } from '../net/session';
import { checkAction, isRing } from '../net/wire';
import { dialog, h, toast } from '../ui/dom';
import { dpr, INK, label, LAND_NAME, makeCanvas, roundRect, TINT, type Assets } from './assets';
import { CARD_RATIO, handRects, inside, layout, slots, type Layout, type Rect } from './layout';
import { sfx } from './sound';
import type { Board3D } from './board3d';

type G = CanvasRenderingContext2D;
type Selection = { kind: 'hand'; uid: number } | { kind: 'lane'; side: Side; lane: number } | { kind: 'hero'; side: Side };
type Move = 'lunge' | 'shake' | 'pop';
interface Anim { start: number; length: number; draw(g: G, t: number): void }
interface Motion { start: number; length: number; kind: Move; dir: number }
interface Ring { lane: number; attack: boolean; hit: number; crit: number; start: number; from: number; period: number; result: RingResult | null; angle: number; done: (r: RingResult) => void }

const TAU = Math.PI * 2;
/** Online only: seconds to finish a turn and to stop a ring, so nobody waits forever. */
const TURN_TIME = 120, RING_TIME = 15;
const easeOut = (t: number) => 1 - (1 - t) ** 3;
const calm = matchMedia('(prefers-reduced-motion: reduce)');

/**
 * Runs a duel and turns taps into engine actions. In 2D everything is drawn on one canvas that only
 * repaints when something changed. In 3D that canvas is a transparent layer for text, heroes and
 * the hand, and Board3D draws the table behind it.
 */
export class BattleScreen {
  readonly root = h('div', { class: 'battle' });
  readonly battle: Battle;
  private canvas = h('canvas', { class: 'board' });
  private g = this.canvas.getContext('2d')!;
  private panel = h('section', { class: 'panel', 'aria-label': 'Card details and actions' });
  private backdrop: HTMLCanvasElement | null = null;
  private L: Layout = layout(1, 1);
  private W = 1; private H = 1;
  private frame = 0;
  private anims: Anim[] = [];
  private motions = new Map<string, Motion>();
  private ring: Ring | null = null;
  private selection: Selection | null = null;
  private targeting: { action: Action; options: Pick[] } | null = null;
  private drag: { card: Card; x: number; y: number; x0: number; y0: number; moved: boolean } | null = null;
  /** true while the player may act */
  private open = false;
  private alive = true;
  private board: Board3D | null = null;
  private loading = false;
  private sceneFrame = 0; private sceneTime = 0;
  private endTurn: (() => void) | null = null;
  /** Last mouse position over the board; null for touch and outside. */
  private mouse: { x: number; y: number } | null = null;
  private resizer = new ResizeObserver(() => this.resize());
  /** Guest only: a move was sent and the host has not answered yet. */
  private asking = false;
  private clock = h('p', { class: 'meta', role: 'status' });
  /** Painted frames, exposed so idle behaviour can be checked. */
  frames = 0;

  constructor(private art: Assets, private profile: Profile, private quest: QuestDef, private onEnd: (won: boolean | null, b: Battle) => void, private online: OnlineDuel | null = null) {
    this.battle = online?.battle ?? Battle.create(profile.setup(), profile.foeSetup(quest), (Math.random() * 2 ** 32) >>> 0);
    this.root.append(this.canvas, this.panel);
    this.canvas.addEventListener('pointerdown', this.down);
    this.canvas.addEventListener('pointermove', this.move);
    this.canvas.addEventListener('pointerup', this.up);
    this.canvas.addEventListener('pointercancel', () => { this.drag = null; this.invalidate(); });
    this.canvas.addEventListener('pointerleave', () => { this.mouse = null; this.board?.hand.point(null); this.invalidate(); });
    this.canvas.addEventListener('wheel', (e) => { if (!this.board) return; e.preventDefault(); this.board.zoomBy(-Math.sign(e.deltaY) * 0.2, e.offsetX, e.offsetY); this.invalidate(); }, { passive: false });
    addEventListener('keydown', this.key);
    this.resizer.observe(this.root);
  }
  destroy(): void {
    this.alive = false;
    cancelAnimationFrame(this.frame); cancelAnimationFrame(this.sceneFrame);
    this.board?.destroy();
    this.resizer.disconnect();
    removeEventListener('keydown', this.key);
    this.root.remove();
  }

  // ---- turn flow ----
  async start(): Promise<void> {
    const b = this.battle;
    this.resize();
    if (this.profile.save.settings.board3d) await this.enter3d();
    this.board?.intro();
    if (this.online && !this.online.host) await this.follow();
    else await this.turnBanner();
    while (this.alive && b.winner === null) {
      this.online?.send({ t: 'turn', mine: b.active === 1 });
      if (b.active === 0) await this.playerTurn(); else if (this.online) await this.remoteTurn(this.online); else await this.foeTurn();
      if (!this.alive || b.winner !== null) break;
      if (this.online) await this.duelLanes(this.online); else await this.fight();
      if (!this.alive || b.winner !== null) break;
      const next = foeOf(b.active), out = b.players[next].deck.length === 0;
      b.endTurn();
      this.show();
      this.board?.focus(null);
      if (out) await this.deckOut(next);
      if (b.winner === null) await this.turnBanner();
    }
    if (!this.alive) return;
    this.refresh();
    this.rest?.();
    sfx(b.winner === 0 ? 'win' : 'lose');
    this.board?.focus(null);
    this.board?.finale(b.winner === 0);
    await this.sleep(this.board && !calm.matches ? 2300 : 900);
    if (this.alive) this.onEnd(b.winner === 0, b);
  }
  /** What we call the other side. */
  private get foeName(): string { return this.online?.foe ?? this.battle.players[1].leader.name; }
  private get turnText(): string {
    const { active, turn } = this.battle;
    return turn === 1 ? (active === 0 ? 'You go first!' : `${this.foeName} goes first`) : active === 0 ? 'Your turn' : `${this.foeName}'s turn`;
  }
  private async playerTurn(): Promise<void> {
    this.open = true;
    this.refresh();
    const until = performance.now() + TURN_TIME * 1000;
    const tick = this.online ? setInterval(() => {
      const left = Math.ceil((until - performance.now()) / 1000);
      this.clock.textContent = left <= 30 ? `${Math.max(0, left)} seconds left in your turn.` : '';
      if (left > 0) return;
      for (const d of document.querySelectorAll<HTMLDialogElement>('dialog[open]')) d.close();
      toast('Time is up, so your turn ended.');
      this.endTurn?.();
    }, 500) : 0;
    await new Promise<void>((resolve) => (this.endTurn = resolve));
    clearInterval(tick); this.clock.textContent = '';
    this.endTurn = null; this.open = false; this.selection = null; this.targeting = null;
    this.refresh();
  }
  private async foeTurn(): Promise<void> {
    const b = this.battle;
    this.refresh();
    for (let i = 0; i < MAX_MOVES && this.alive && b.winner === null; i++) {
      const a = chooseAction(b);
      if (!a) break;
      const card = a.type === 'play' ? b.players[1].hand.find((c) => c.uid === a.uid)!.def : a.type === 'floop' ? b.creatureAt(1, a.lane)!.def : null;
      if (a.type === 'floop') toast(`${card!.name} floops: ${card!.desc}`);
      else if (a.type === 'leader') toast(`${b.players[1].leader.name}: ${b.players[1].leader.desc}`);
      else if (card!.type === 'spell') toast(`${card!.name}: ${card!.desc}`);
      b.perform(a);
      if (a.type === 'play') this.board?.mood('play');
      this.show();
      await this.sleep(card?.type === 'spell' ? 1500 : a.type === 'play' ? 700 : 1300);
    }
  }
  // ---- online ----
  /** Host: the guest's turn. Every move they send is checked against the rules. */
  private async remoteTurn(o: OnlineDuel): Promise<void> {
    const b = this.battle;
    this.refresh();
    while (this.alive && b.winner === null) {
      const m = await o.take('act', 'end');
      if (!this.alive || m.t === 'end') return;
      const a = checkAction(b, m.a);
      if (a) b.perform(a);
      this.show(); // also answers a refused move, so the guest can go on
    }
  }
  /** Host: battle phase. Attacker and defender spin their rings at the same time. */
  private async duelLanes(o: OnlineDuel): Promise<void> {
    const b = this.battle, side = b.active;
    if (!b.hasBattle) return;
    o.send({ t: 'battle' });
    await this.banner('Battle!', 650);
    for (const c of b.attackers()) {
      if (!this.alive || b.winner !== null) return;
      if (b.creatureAt(side, c.lane) !== c || b.atk(c) === 0) continue;
      const target = !!b.opposite(c), spins = (s: Side) => !c.cantAttack && (s === side || target), rest = (s: Side): RingResult => (s === side ? 'hit' : 'miss');
      if (spins(1)) o.send({ t: 'ring', lane: c.lane, attack: side === 1, open: !target });
      if (!spins(0)) this.board?.focus(null);
      const [mine, theirs] = await Promise.all([spins(0) ? this.spin(c, side === 0, !target) : rest(0), spins(1) ? o.take('spun').then((m) => (isRing(m.r) ? m.r : 'miss')) : rest(1)]);
      if (!this.alive) return;
      const [hit, guard] = side === 0 ? [mine, theirs] : [theirs, mine];
      o.send({ t: 'clash', side: foeOf(side), lane: c.lane, hit, guard });
      await this.sleep(this.lunge(side, c.lane, hit, guard));
      if (!this.alive) return;
      b.clash(c, hit, guard);
      this.show();
      await this.sleep(this.board ? 900 : 620);
    }
  }
  /** Shows an attack and returns the milliseconds until it lands. */
  private lunge(side: Side, lane: number, hit: RingResult, guard: RingResult): number {
    const c = this.battle.creatureAt(side, lane);
    let wait = this.online && !this.board ? 480 : 150; // the other player may be watching in 3D
    if (c && !c.cantAttack) { if (this.board) wait = this.board.attack(side, lane, hit, guard); else this.motions.set(`${side}${lane}`, { start: performance.now(), length: 380, kind: 'lunge', dir: side === 0 ? -1 : 1 }); }
    setTimeout(() => {
      if (!this.alive) return;
      sfx(hit === 'miss' ? 'miss' : guard === 'miss' ? hit : 'block');
      if (hit === 'miss') this.float('Miss!', () => this.tileCentre(foeOf(side), lane), '#d8d3e6');
      this.invalidate();
    }, wait - 150);
    this.invalidate();
    return wait;
  }
  /** Guest: shows what the host reports and answers when asked. */
  private async follow(): Promise<void> {
    const o = this.online!, b = this.battle;
    while (this.alive && b.winner === null) {
      const m = await o.take();
      if (!this.alive) return;
      switch (m.t) {
        case 'state': o.accept(m); this.asking = false; this.show(); if (b.winner !== null) this.endTurn?.(); break;
        case 'turn':
          this.board?.focus(null);
          await this.turnBanner();
          if (m.mine) void this.playerTurn().then(() => { if (this.alive && b.winner === null) o.send({ t: 'end' }); });
          break;
        case 'battle': await this.banner('Battle!', 650); break;
        case 'ring': {
          const c = b.creatureAt(m.attack ? 0 : 1, m.lane);
          if (c) void this.spin(c, m.attack, m.open).then((r) => o.send({ t: 'spun', r })); else o.send({ t: 'spun', r: 'miss' });
          break;
        }
        case 'clash': if (!this.ring) this.board?.focus(null); this.lunge(m.side, m.lane, m.hit, m.guard); break;
        case 'empty': void this.askReshuffle().then((yes) => { if (this.alive) o.send({ t: 'again', yes }); }); break;
      }
    }
  }

  private async fight(): Promise<void> {
    const b = this.battle, side = b.active;
    if (!b.hasBattle) return;
    await this.banner('Battle!', 650);
    for (const c of b.attackers()) {
      if (!this.alive || b.winner !== null) return;
      if (b.creatureAt(side, c.lane) !== c || (side === 0 && b.atk(c) === 0)) continue;
      const target = b.opposite(c), needsRing = !c.cantAttack && (side === 0 || !!target);
      let result: RingResult = side === 0 ? 'hit' : 'miss';
      if (needsRing && !this.profile.save.settings.auto) result = await this.spin(c, side === 0, !target);
      else this.board?.focus(null);
      if (!this.alive) return;
      await this.sleep(side === 0 ? this.lunge(0, c.lane, result, 'miss') : this.lunge(1, c.lane, 'hit', result));
      if (!this.alive) return;
      b.strike(c, result);
      this.show();
      await this.sleep(this.board ? 900 : 620);
    }
  }
  private async deckOut(side: Side): Promise<void> {
    const b = this.battle, p = b.players[side];
    if (side === 1 && this.online) {
      this.online.send({ t: 'empty' });
      toast(`${this.foeName}'s deck is empty`);
      const { yes } = await this.online.take('again');
      if (!this.alive) return;
      if (yes === true) b.reshuffle(1, true); else b.bleed(1);
      this.show();
      return;
    }
    if (side === 1) { if (this.quest.reshuffle) { b.reshuffle(1, false); toast(`${p.leader.name} reshuffles`); this.show(); } return; }
    const again = await this.askReshuffle();
    if (!this.alive) return;
    if (again) b.reshuffle(0, true); else b.bleed(0);
    this.show();
  }
  private async askReshuffle(): Promise<boolean> {
    const p = this.battle.players[0];
    let limit = 0;
    const again = await dialog<boolean>('Your deck is empty', (close) => {
      if (this.online) limit = window.setTimeout(() => close(false), RING_TIME * 2000);
      return [
        h('p', {}, 'Reshuffling returns your hand, your discard pile and everything you have in play to the deck, then draws 5 cards.'),
        h('div', { class: 'row' },
          h('button', { class: 'btn green', onclick: () => close(true) }, 'Reshuffle'),
          h('button', { class: 'btn red', onclick: () => close(false) }, `Keep going, lose ${p.level} health`)),
      ];
    }, false);
    clearTimeout(limit);
    return !!again;
  }

  // ---- battle ring ----
  private spin(c: Creature, attack: boolean, undefended: boolean): Promise<RingResult> {
    const p = this.battle.players[0], base = p.leader.ring, mod = this.quest.ring, o = attack ? 0 : 2;
    let hit = (base[o] + (mod[o] ?? 0)) * (1 + (attack ? p.ring.hit : p.ring.block)), crit = (base[o + 1] + (mod[o + 1] ?? 0)) * (1 + (attack ? p.ring.crit : p.ring.counter));
    crit = Math.min(1, Math.max(0, crit));
    if (undefended || hit + crit > 1) hit = 1 - crit;
    const slow = this.online || this.profile.save.settings.relaxed ? 3.5 : 1; // the same speed for both players online
    const period = (base[4] + Math.random() * (base[5] - base[4])) * this.quest.spin * slow * 1000;
    return new Promise((done) => {
      this.ring = { lane: c.lane, attack, hit, crit, start: Math.random() * (1 - hit - crit), from: performance.now(), period, result: null, angle: 0, done };
      if (this.online) { const r = this.ring; setTimeout(() => { if (this.alive && this.ring === r) this.stopRing(); }, RING_TIME * 1000); }
      this.board?.focus(c.lane, c.lane < 2);
      this.refresh();
    });
  }
  private ringTurn(r: Ring, now: number): number { return ((now - r.from) / r.period) % 1; }
  private stopRing(): void {
    const r = this.ring;
    if (!r || r.result) return;
    r.angle = this.ringTurn(r, performance.now());
    const at = r.angle - r.start;
    r.result = at >= 0 && at < r.hit ? 'hit' : at >= r.hit && at < r.hit + r.crit ? 'crit' : 'miss';
    this.invalidate();
    setTimeout(() => { this.ring = null; if (this.alive) { this.refresh(); r.done(r.result!); } }, 420);
  }

  // ---- player input ----
  private get ready(): boolean { return this.open && !this.asking && this.alive && this.battle.winner === null; }
  private card(uid: number): Card | undefined { return this.battle.players[0].hand.find((c) => c.uid === uid); }
  private point(e: PointerEvent): [number, number] { const r = this.canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
  private down = (e: PointerEvent): void => {
    if (this.ring) { this.stopRing(); return; }
    const [x, y] = this.point(e), hand = this.battle.players[0].hand, i = handRects(this.L, hand.length).findLastIndex((r) => inside(r, x, y));
    if (i >= 0 && !this.targeting) { this.drag = { card: hand[i], x, y, x0: x, y0: y, moved: false }; this.canvas.setPointerCapture(e.pointerId); }
  };
  private move = (e: PointerEvent): void => {
    if (this.board && e.pointerType === 'mouse') {
      const [x, y] = this.point(e); this.mouse = { x, y };
      this.board.hand.point(this.ring || this.targeting || this.drag?.moved ? null : this.mouse);
      if (this.selection || this.targeting) this.drawHighlights(this.g);
      this.canvas.style.cursor = this.drag?.moved ? 'grabbing' : inside(this.L.hand, x, y) && this.board.hand.hovered >= 0 ? 'pointer' : '';
      this.invalidate3d();
    }
    if (!this.drag) return;
    [this.drag.x, this.drag.y] = this.point(e);
    if (!this.drag.moved && this.ready && Math.hypot(this.drag.x - this.drag.x0, this.drag.y - this.drag.y0) > 9) {
      this.drag.moved = true;
      this.selection = { kind: 'hand', uid: this.drag.card.uid };
      this.refresh();
    }
    if (this.drag.moved) this.invalidate();
  };
  private up = (e: PointerEvent): void => {
    const d = this.drag, [x, y] = this.point(e);
    this.drag = null;
    if (d?.moved) {
      const hit = this.tileAt(x, y, true);
      if (d.card.def.type === 'spell' ? y < this.L.hand.y : hit?.side === 0) this.play(d.card, hit?.lane ?? 0);
      this.invalidate();
      return;
    }
    if (d) { this.select({ kind: 'hand', uid: d.card.uid }); return; }
    const tile = this.tileAt(x, y);
    if (tile) this.tapTile(tile.side, tile.lane);
    else for (const side of [0, 1] as Side[]) if (inside(this.L.heroes[side], x, y)) this.select({ kind: 'hero', side });
  };
  private key = (e: KeyboardEvent): void => {
    if (document.querySelector('dialog[open]')) return;
    if (this.ring) { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); if (!e.repeat) this.stopRing(); } return; }
    if (e.key === 'Escape') this.cancel();
    if (!this.ready || this.targeting) return;
    const n = Number(e.key), hand = this.battle.players[0].hand;
    if (n >= 1 && n <= hand.length) this.select({ kind: 'hand', uid: hand[n - 1].uid });
    if (e.key.toLowerCase() === 'e') this.endTurn?.();
  };
  private tileAt(x: number, y: number, ground = false): { side: Side; lane: number } | null {
    if (this.board) return this.board.pick(x, y, ground);
    for (const side of [0, 1] as Side[]) { const lane = this.L.tiles[side].findIndex((r) => inside(r, x, y)); if (lane >= 0) return { side, lane }; }
    return null;
  }
  private select(s: Selection | null): void {
    if (this.targeting) return;
    this.selection = s; sfx('tap'); this.refresh();
    const card = s?.kind === 'hand' && this.ready ? this.card(s.uid) : undefined;
    if (card && !this.battle.playableLanes(0, card).length) toast(this.whyNot(card) + (this.homeless(card) ? ' You can change your lanes on the Deck page.' : ''));
  }
  private fits(card: Card, land: Land): boolean { return card.def.faction === 'Universal' || card.def.faction === land; }
  /** True when none of our lanes has the landscape the card needs. */
  private homeless(card: Card): boolean { return card.def.type !== 'spell' && !this.battle.players[0].lanes.some((l) => this.fits(card, l.land)); }
  private cancel(): void { this.targeting = null; this.selection = null; this.refresh(); }

  private tapTile(side: Side, lane: number): void {
    if (this.targeting) {
      const pick = this.targeting.options.find((o) => o.kind === 'lane' && o.side === side && o.lane === lane);
      if (pick) this.attempt({ ...this.targeting.action, picks: [...this.targeting.action.picks, pick] });
      return;
    }
    const s = this.selection, card = s?.kind === 'hand' ? this.card(s.uid) : undefined;
    if (this.ready && side === 0 && card && card.def.type !== 'spell') {
      if (this.battle.playableLanes(0, card).includes(lane)) { this.play(card, lane); return; }
      if (!this.battle.creatureAt(0, lane)) { toast(this.whyNot(card, lane)); return; }
    }
    const l = this.battle.players[side].lanes[lane];
    this.select(l.creature || l.building ? { kind: 'lane', side, lane } : null);
  }
  private whyNot(card: Card, lane?: number): string {
    const b = this.battle, p = b.players[0], cost = b.cost(0, card.def);
    if (p.mp < cost) return `${card.def.name} costs ${cost} magic; you have ${p.mp}.`;
    if (p.blocked[card.def.type]) return `Your opponent blocked ${card.def.type}s this turn.`;
    if (card.def.type === 'spell') return `${card.def.name} would have no effect right now.`;
    if (lane !== undefined && p.lanes[lane].disabled) return 'That lane is blocked this turn.';
    if (this.homeless(card)) return `${card.def.name} only fits on ${LAND_NAME[card.def.faction]}, and none of your lanes is one.`;
    if (lane === undefined || this.fits(card, p.lanes[lane].land)) return `Your opponent keeps ${card.def.name} out of ${lane === undefined ? 'your lanes' : 'that lane'} right now.`;
    return `${card.def.name} needs a ${LAND_NAME[card.def.faction]} landscape.`;
  }
  private play(card: Card, lane: number): void {
    const a: Action = { type: 'play', uid: card.uid, lane: card.def.type === 'spell' ? -1 : lane, picks: [] };
    if (!this.ready) return;
    if (!this.battle.isLegal(a)) { toast(this.whyNot(card, lane)); this.refresh(); return; }
    this.attempt(a);
  }
  /** Performs the action, or asks for the next target first. */
  private attempt(a: Action): void {
    if (!this.ready) { this.cancel(); return; }
    const options = this.battle.nextPicks(a);
    if (!options) {
      this.targeting = null; this.selection = null;
      if (this.online && !this.online.host) { this.asking = true; this.online.send({ t: 'act', a }); this.refresh(); return; }
      this.battle.perform(a);
      this.show();
      if (this.battle.winner !== null) this.endTurn?.();
      return;
    }
    this.targeting = { action: a, options };
    this.refresh();
    if (options[0]?.kind === 'discard') void this.pickDiscard(a, options);
  }
  private async pickDiscard(a: Action, options: Pick[]): Promise<void> {
    const pile = this.battle.players[0].discard;
    const pick = await dialog<Pick>('Choose a card to take back', (close) => [h('div', { class: 'cards' }, ...options.map((o) => {
      const c = pile.find((x) => o.kind === 'discard' && x.uid === o.uid)!;
      return h('button', { class: 'card-btn', title: c.def.desc, onclick: () => close(o) }, this.art.cardEl(c.def, 104));
    }))]);
    if (!this.alive) return;
    if (pick) this.attempt({ ...a, picks: [...a.picks, pick] }); else this.cancel();
  }

  // ---- side panel (DOM, so text stays readable and buttons stay accessible) ----
  private refresh(): void {
    if (!this.alive) return;
    const b = this.battle, p = b.players[0], s = this.selection, kids: (Node | null)[] = [];
    const info = (art: Node | null, name: string, meta: string, desc: string) => h('div', { class: 'info' }, art, h('div', { class: 'copy' }, h('h3', {}, name), h('p', { class: 'meta' }, meta), h('p', {}, desc)));
    const thumb = (d: CardDef) => (this.L.portrait || this.H < 560 ? null : this.art.cardEl(d, Math.min(170, this.L.panel.w - 60)));
    const actions: Node[] = [];
    const creatureMeta = (c: Creature) => `Attack ${b.atk(c)}, defense ${b.health(c)} of ${b.def(c)}`;
    if (this.ring) {
      const r = this.ring;
      kids.push(h('div', { class: 'info' }, h('div', { class: 'copy' }, h('h3', {}, r.attack ? 'Attack!' : 'Defend!'),
        h('p', {}, r.attack ? 'Stop the sword on green to hit, or on gold for a critical hit.' : 'Stop the shield on blue to block, or on gold to strike back.'))));
      actions.push(h('button', { class: 'btn gold big', onpointerdown: (e: Event) => { e.preventDefault(); this.stopRing(); }, onclick: () => this.stopRing() }, 'Stop!'));
    } else if (this.loading) {
      kids.push(h('div', { class: 'info' }, h('div', { class: 'copy' }, h('h3', {}, 'Setting the table'), h('p', {}, 'Loading the 3D board.'))));
    } else if (this.targeting) {
      kids.push(h('div', { class: 'info' }, h('div', { class: 'copy' }, h('h3', {}, 'Choose a target'), h('p', {}, 'Tap one of the highlighted lanes.'))));
      actions.push(h('button', { class: 'btn grey', onclick: () => this.cancel() }, 'Cancel'));
    } else if (s?.kind === 'hand' && this.card(s.uid)) {
      const c = this.card(s.uid)!, d = c.def, lanes = b.playableLanes(0, c), cost = b.cost(0, d);
      if (this.ready && !lanes.length) kids.push(h('p', { class: 'note first' }, this.whyNot(c)));
      kids.push(info(thumb(d), d.name, `${LAND_NAME[d.faction]} ${d.type}, ${cost} magic${d.type === 'creature' ? `, floop ${d.floop}` : ''}`, d.desc));
      if (this.ready) {
        if (d.type === 'spell') actions.push(h('button', { class: 'btn purple', disabled: !lanes.length, onclick: () => this.play(c, 0) }, `Cast (${cost})`));
        if (lanes.length && d.type !== 'spell') kids.push(h('p', { class: 'note ok' }, 'Tap or drag to a glowing lane.'));
      }
    } else if (s?.kind === 'lane') {
      const l = b.players[s.side].lanes[s.lane], c = l.creature, x = l.building;
      if (c) {
        kids.push(info(thumb(c.def), c.def.name, creatureMeta(c), c.def.desc));
        if (s.side === 0 && this.ready) {
          const cost = b.floopCost(c), can = b.canFloop(c);
          actions.push(h('button', { class: 'btn purple', disabled: !can, onclick: () => this.attempt({ type: 'floop', lane: s.lane, picks: [] }) }, `Floop (${cost})`));
          if (!can) kids.push(h('p', { class: 'note' }, c.flooped ? 'Already flooped this turn.' : c.floopBlocked ? 'Flooping is blocked this turn.' : p.mp < cost ? 'Not enough magic to floop.' : 'Floop would have no effect right now.'));
        }
      }
      if (x) kids.push(info(c ? null : thumb(x.def), x.def.name, 'Building', x.def.desc));
    } else if (s?.kind === 'hero') {
      const q = b.players[s.side];
      kids.push(info(null, q.leader.name, `Level ${q.level}, ${q.hp} of ${q.maxHp} health`, q.leader.desc),
        h('p', { class: 'meta' }, `Deck ${q.deck.length}, hand ${q.hand.length}, discard ${q.discard.length}`));
      if (s.side === 0 && this.ready) actions.push(h('button', { class: 'btn purple', disabled: !b.canUseLeader(0), onclick: () => this.attempt({ type: 'leader', picks: [] }) }, p.cooldown > 0 ? `Ready in ${p.cooldown} turn${p.cooldown > 1 ? 's' : ''}` : 'Use ability'));
    } else {
      kids.push(h('div', { class: 'info' }, h('div', { class: 'copy' }, h('h3', {}, this.ready ? 'Your turn' : this.asking ? 'Your turn' : b.active === 0 ? 'Battle' : `${this.foeName}'s turn`),
        h('p', {}, this.ready ? 'Pick a card, or tap one of your creatures to floop it.' : this.asking ? 'Playing your card.' : 'Watch the lanes.'))));
    }
    if (this.online) kids.unshift(this.clock);
    const { settings } = this.profile.save;
    if (this.ready && !this.targeting) actions.push(h('button', { class: 'btn green', title: 'Shortcut: E', onclick: () => this.endTurn?.() }, b.turn > 1 && b.creatures(0).length ? 'Battle!' : 'End turn'));
    const tools = h('div', { class: 'tools' },
      h('button', { class: 'mini', 'aria-pressed': String(!!this.board || this.loading), title: this.board ? 'Switch to the flat board' : 'Switch to the 3D board', disabled: this.loading, onclick: () => void this.toggle3d() }, '3D'),
      this.online ? null : h('button', { class: 'mini', 'aria-pressed': String(settings.auto), title: 'Skip the battle ring: you always hit and never block', onclick: () => { settings.auto = !settings.auto; this.profile.persist(); this.refresh(); } }, `Auto battle: ${settings.auto ? 'on' : 'off'}`),
      h('button', { class: 'mini', onclick: () => void this.leave() }, 'Give up'));
    this.panel.replaceChildren(h('div', { class: 'scroll' }, ...kids.filter((k): k is Node => !!k)), h('div', { class: 'actions' }, ...actions), tools);
    this.invalidate();
  }
  private async leave(): Promise<void> {
    if (await dialog<boolean>('Give up this duel?', (close) => [h('p', {}, this.online ? `${this.foeName} wins if you leave now.` : 'You keep your cards but earn nothing.'), h('div', { class: 'row' },
      h('button', { class: 'btn red', onclick: () => close(true) }, 'Give up'), h('button', { class: 'btn grey', onclick: () => close(false) }, 'Keep playing'))])) this.onEnd(null, this.battle);
  }

  // ---- animation ----
  private sleep(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)); }
  private tileCentre(side: Side, lane: number): [number, number] { if (this.board) return this.board.centre(side, lane); const c = slots(this.L.tiles[side][lane], side).creature; return [c.x + c.w / 2, c.y + c.h / 2]; }
  private heroCentre(side: Side): [number, number] { const r = this.L.heroes[side]; return this.L.portrait ? [r.x + r.w * 0.45, r.y + r.h / 2] : [r.x + r.w / 2, r.y + r.h * 0.4]; }
  /** Rising text. The position is read every frame because the 3D camera can move under it. */
  private float(text: string, at: () => [number, number], color: string, delay = 0, size = 30): void {
    this.anims.push({ start: performance.now() + delay, length: 950, draw: (g, t) => {
      const [x, y] = at();
      g.globalAlpha = t > 0.7 ? (1 - t) / 0.3 : 1;
      label(g, text, x, y - easeOut(t) * (calm.matches ? 0 : 38), size * (calm.matches ? 1 : 1 + Math.max(0, 0.25 - t) * 1.6), color);
      g.globalAlpha = 1;
    } });
  }
  /** Damage as a number on a splash that jumps out and drops away. */
  private hurt(n: number, at: () => [number, number], delay: number): void {
    const side = Math.random() < 0.5 ? -1 : 1;
    this.anims.push({ start: performance.now() + delay, length: 1050, draw: (g, t) => {
      const [x, y] = at(), big = Math.min(1.5, 0.95 + n / 40), pop = calm.matches ? 1 : t < 0.12 ? 0.4 + (t / 0.12) * 1.05 : 1 + 0.45 * Math.exp(-(t - 0.12) * 14), dx = calm.matches ? 0 : side * t * 34, dy = calm.matches ? 0 : -70 * t + 88 * t * t;
      g.save(); g.translate(x + dx, y + dy); g.scale(pop * big, pop * big); g.globalAlpha = t > 0.72 ? (1 - t) / 0.28 : 1;
      g.save(); g.rotate(side * 0.12); g.beginPath(); for (let i = 0; i < 22; i++) { const a = (i / 22) * TAU, r = i % 2 ? 22 : 33 + ((i * 7) % 5); g.lineTo(Math.cos(a) * r * 1.12, Math.sin(a) * r * 0.92); } g.closePath(); g.fillStyle = '#e5382b'; g.lineWidth = 4; g.strokeStyle = INK; g.stroke(); g.fill(); g.restore();
      label(g, `-${n}`, 0, 2, 32, '#fff');
      g.restore(); g.globalAlpha = 1;
    } });
  }
  /** Announces a turn with a sound and, for the opponent's, a look at them. */
  private async turnBanner(): Promise<void> {
    if (!this.alive) return;
    const { active } = this.battle;
    sfx(active === 0 ? 'turn' : 'foe');
    if (this.battle.turn > 1) this.board?.turn(active);
    await this.banner(this.turnText);
  }
  /** Below 30% health the picture and a heartbeat warn the player. */
  private low = false;
  private tension(): void {
    const { hp, maxHp } = this.battle.players[0], low = this.battle.winner === null && hp > 0 && hp <= maxHp * 0.3;
    if (low && !this.low) sfx('danger');
    this.low = low; this.board?.peril(low);
  }
  private async banner(text: string, ms = 900): Promise<void> {
    if (!this.alive) return;
    const [tile] = this.L.tiles[0], last = this.L.tiles[0][3], cx = (tile.x + last.x + last.w) / 2, cy = tile.y;
    this.anims.push({ start: performance.now(), length: ms, draw: (g, t) => {
      const w = Math.min(560, last.x + last.w - tile.x), hh = w * 0.26, a = Math.min(1, t * 6, (1 - t) * 5);
      g.globalAlpha = a;
      this.art.draw(g, 'Win_Banner2', cx - w / 2, cy - hh / 2, w, hh);
      label(g, text, cx, cy - hh * 0.06, Math.min(34, w * 0.066), '#fff', 'center', undefined, w * 0.62);
      g.globalAlpha = 1;
    } });
    this.refresh();
    await this.sleep(ms);
  }
  /** Turns engine events into animations. */
  /** Runs what a spell did, which waits until its card has been seen. */
  private rest: (() => void) | null = null;
  private show(): void {
    this.rest?.();
    const events = this.battle.events.splice(0) as GameEvent[];
    if (this.online?.host) this.online.share(events);
    const at = this.board && !calm.matches ? events.findIndex((e) => e.t === 'spell') : -1;
    if (at < 0 || at === events.length - 1) { this.playEvents(events, false); this.board?.sync(); this.refresh(); return; }
    this.playEvents(events.slice(0, at + 1), false);
    const run = () => { if (this.rest !== run) return; clearTimeout(id); this.rest = null; if (!this.alive) return; this.playEvents(events.slice(at + 1), true); this.board?.sync(); this.refresh(); }, id = setTimeout(run, 1120);
    this.rest = run; this.refresh();
  }
  /** Shows events. `magic` is true for what a spell does. */
  private playEvents(events: GameEvent[], magic: boolean): void {
    const b = this.battle, sounds = new Set<string>(), stack = new Map<string, number>();
    for (const e of events) {
      if (this.online && 'side' in e && e.side === 1) this.announce(e);
      const key = 'lane' in e ? `${e.side}${e.lane}` : `h${e.side}`, delay = (stack.get(key) ?? 0) * 230;
      const text = (s: string, color: string, size?: number) => { stack.set(key, (stack.get(key) ?? 0) + 1); this.float(s, () => ('lane' in e ? this.tileCentre(e.side, e.lane) : this.heroCentre(e.side)), color, delay, size); };
      switch (e.t) {
        case 'damage': this.hurt(e.n, () => this.tileCentre(e.side, e.lane), delay); stack.set(key, (stack.get(key) ?? 0) + 1); if (this.board) this.board.react(e.side, e.lane, magic ? 'burn' : 'hit'); else this.animate(e.side, e.lane, 'shake', 320); break;
        case 'heal': text(`+${e.n}`, '#8df07f'); sounds.add('heal'); this.board?.react(e.side, e.lane, 'heal'); break;
        case 'hero': text(e.n > 0 ? `-${e.n}` : `+${-e.n}`, e.n > 0 ? '#ff6b5e' : '#8df07f', 40); if (e.n > 0) { sounds.add('hit'); this.board?.wound(e.side); } break;
        case 'buff': case 'debuff': text(`${e.n! > 0 ? '+' : ''}${e.n} ${e.text}`, e.t === 'buff' ? '#ffe34d' : '#d9a5ff', 22); sounds.add(e.t); if (e.lane !== undefined && e.lane >= 0) this.board?.react(e.side, e.lane, e.t); break;
        case 'block': text(e.text!, '#9fdcff', 24); if (/^(Blocked|Counter)/.test(e.text!)) this.board?.react(e.side, e.lane, e.text === 'Counter!' ? 'counter' : 'block'); break;
        case 'floop': text('Floop!', '#ffe34d'); if (this.board) this.board.react(e.side, e.lane, 'floop'); else this.animate(e.side, e.lane, 'pop', 420); sounds.add('floop'); break;
        case 'summon': if (!this.board) this.animate(e.side, e.lane, 'pop', 300); sounds.add('card'); break;
        case 'mp': text(`${e.n > 0 ? '+' : ''}${e.n} magic`, '#d9a5ff', 24); break;
        case 'leader': text(b.players[e.side].leader.name + '!', '#ffe34d'); if (e.side === 1) this.board?.mood('rare'); sounds.add('spell'); break;
        case 'spell': if (this.board && !calm.matches) { this.board.cast(e.card, e.side); if (e.side === 1) this.board.mood('rare'); } else this.reveal(e.card); sounds.add('spell'); break;
        case 'death': if (e.card) { if (!this.board) this.ghost(e.card, e.side, e.lane); if (e.card.type === 'creature') { sounds.add('death'); this.board?.scorch(e.side, e.lane); } } break;
      }
    }
    sounds.forEach((s) => sfx(s));
    this.tension();
  }
  /** Says in words what the other player just did. */
  private announce(e: GameEvent): void {
    const floops = e.t === 'floop' ? this.battle.creatureAt(1, e.lane)?.def : null, { leader } = this.battle.players[1];
    if (e.t === 'spell') toast(`${e.card.name}: ${e.card.desc}`);
    if (floops) toast(`${floops.name} floops: ${floops.desc}`);
    if (e.t === 'leader') toast(`${leader.name}: ${leader.desc}`);
    if (e.t === 'summon') this.board?.mood('play');
  }
  private animate(side: Side, lane: number, kind: Move, length: number, dir = 1): void {
    this.motions.set(`${side}${lane}`, { start: performance.now(), length, kind, dir });
  }
  private ghost(card: CardDef, side: Side, lane: number): void {
    const s = slots(this.L.tiles[side][lane], side);
    this.anims.push({ start: performance.now(), length: 420, draw: (g, t) => {
      g.globalAlpha = 1 - t;
      if (card.type === 'building') this.drawBuilding(g, card, s.building);
      else if (card.type === 'creature') { const r = s.creature, k = 1 - t * 0.4; g.drawImage(this.art.card(card, r.w, true), r.x + (r.w * (1 - k)) / 2, r.y + (r.h * (1 - k)) / 2, r.w * k, r.h * k); }
      g.globalAlpha = 1;
    } });
  }
  private reveal(card: CardDef): void {
    const a = this.L.tiles[1][0], z = this.L.tiles[0][3], w = Math.min(220, (z.x + z.w - a.x) * 0.42), hh = w * CARD_RATIO, cx = (a.x + z.x + z.w) / 2, cy = (a.y + z.y + z.h) / 2;
    this.anims.push({ start: performance.now(), length: 1150, draw: (g, t) => {
      const k = calm.matches ? 1 : 0.6 + 0.4 * easeOut(Math.min(1, t * 5));
      g.globalAlpha = Math.min(1, (1 - t) * 5);
      g.drawImage(this.art.card(card, w), cx - (w * k) / 2, cy - (hh * k) / 2, w * k, hh * k);
      g.globalAlpha = 1;
    } });
  }

  // ---- painting ----
  private resize(): void {
    const r = this.root.getBoundingClientRect();
    if (!r.width || !r.height) return;
    this.W = r.width; this.H = r.height;
    const k = dpr();
    this.canvas.width = Math.round(r.width * k); this.canvas.height = Math.round(r.height * k);
    this.L = layout(this.W, this.H);
    const p = this.L.panel;
    this.panel.style.cssText = `left:${p.x}px;top:${p.y}px;width:${p.w}px;height:${p.h}px`;
    this.panel.classList.toggle('wide', this.L.portrait);
    this.backdrop = null;
    this.fitBoard();
    this.refresh();
    this.paint(performance.now()); // avoid a blank frame after the canvas was cleared
  }
  // ---- 3D board ----
  private async enter3d(): Promise<void> {
    if (this.board || this.loading) return;
    this.loading = true; this.refresh();
    let board: Board3D | null = null;
    try {
      const { Board3D } = await import('./board3d');
      board = new Board3D(this.art, this.battle, this.quest);
      await board.load();
      if (!this.alive || !this.profile.save.settings.board3d) { board.destroy(); return; }
      this.board = board;
      board.onLost = () => { this.leave3d(); toast('The 3D board stopped working, so the duel continues in 2D.'); };
      this.motions.clear();
      this.root.prepend(board.canvas);
      this.canvas.classList.add('over');
      this.fitBoard();
      board.sync(true); board.peril(this.low);
      this.tick(performance.now());
    } catch (e) {
      console.warn('3D board unavailable', e);
      board?.destroy(); this.board = null;
      if (this.alive) toast('This device could not show the 3D board, so the duel continues in 2D.');
    } finally { this.loading = false; this.refresh(); }
  }
  private leave3d(): void {
    cancelAnimationFrame(this.sceneFrame);
    this.board?.destroy(); this.board = null;
    this.canvas.classList.remove('over');
    this.refresh();
  }
  private async toggle3d(): Promise<void> {
    const { settings } = this.profile.save;
    settings.board3d = !this.board; this.profile.persist();
    if (!settings.board3d) { this.leave3d(); return; }
    await this.enter3d();
    if (this.ring) this.board?.focus(this.ring.lane, this.ring.lane < 2);
  }
  /** The part of the screen the table should fill: everything the heroes, hand and panel leave free. */
  private fitBoard(): void {
    const a = this.L.tiles[1][0], z = this.L.tiles[0][3], top = (z.y + z.h) * (this.L.portrait ? 0.2 : 0.33);
    this.board?.resize(this.W, this.H, { x: a.x, y: a.y + top, w: z.x + z.w - a.x, h: z.y + z.h - a.y - top }, this.L.portrait);
  }
  private tick = (now: number): void => {
    if (!this.alive || !this.board) return;
    this.sceneFrame = calm.matches && !this.board.busy ? 0 : requestAnimationFrame(this.tick);
    if (!this.board.busy && !this.ring && now - this.sceneTime < this.board.rest && this.sceneFrame) return;
    this.sceneTime = now;
    if (this.board.render(now)) this.invalidate();
  };
  private invalidate3d(): void { if (this.board && !this.sceneFrame) this.sceneFrame = requestAnimationFrame(this.tick); }
  invalidate(): void {
    this.invalidate3d();
    if (!this.frame && this.alive) this.frame = requestAnimationFrame((t) => { this.frame = 0; this.paint(t); });
  }

  /** Table and landscapes never change during a duel, so they are painted once per size. */
  private makeBackdrop(): HTMLCanvasElement {
    const k = dpr(), [c, g] = makeCanvas(this.canvas.width, this.canvas.height);
    g.scale(k, k);
    g.imageSmoothingQuality = 'high';
    const wood = g.createLinearGradient(0, 0, 0, this.H);
    wood.addColorStop(0, '#5a3a5e'); wood.addColorStop(0.5, '#8a5648'); wood.addColorStop(1, '#4a3052');
    g.fillStyle = wood; g.fillRect(0, 0, this.W, this.H);
    g.strokeStyle = 'rgba(26,20,32,.28)'; g.lineWidth = 2;
    for (let y = 0; y < this.H; y += 54) { g.beginPath(); g.moveTo(0, y); g.bezierCurveTo(this.W * 0.3, y + 5, this.W * 0.6, y - 5, this.W, y + 2); g.stroke(); }
    for (const side of [0, 1] as Side[]) this.L.tiles[side].forEach((t, i) => {
      const land = this.battle.players[side].lanes[i].land, r = Math.min(14, t.w * 0.1);
      g.save(); roundRect(g, t.x, t.y, t.w, t.h, r); g.clip();
      this.art.cover(g, `Landscape_${land}1`, t.x, t.y, t.w, t.h);
      g.fillStyle = 'rgba(26,20,32,.16)'; g.fillRect(t.x, t.y, t.w, t.h);
      g.restore();
      roundRect(g, t.x, t.y, t.w, t.h, r); g.lineWidth = 4; g.strokeStyle = INK; g.stroke();
    });
    return c;
  }

  private paint(now: number): void {
    if (!this.alive) return;
    this.frames++;
    const g = this.g, k = dpr();
    g.setTransform(1, 0, 0, 1, 0, 0);
    if (this.board) g.clearRect(0, 0, this.canvas.width, this.canvas.height);
    else { this.backdrop ??= this.makeBackdrop(); g.drawImage(this.backdrop, 0, 0); }
    g.setTransform(k, 0, 0, k, 0, 0);
    for (const side of [1, 0] as Side[]) { this.L.tiles[side].forEach((_, i) => (this.board ? this.drawLabel(g, side, i) : this.drawLane(g, side, i, now))); this.drawHero(g, side); }
    this.drawHighlights(g);
    this.drawHand(g);
    if (this.ring) this.drawRing(g, now);
    this.anims = this.anims.filter((a) => now < a.start + a.length);
    for (const a of this.anims) if (now >= a.start) a.draw(g, (now - a.start) / a.length);
    for (const [key, m] of this.motions) if (now > m.start + m.length) this.motions.delete(key);
    if (this.anims.length || this.motions.size || (this.ring && !this.ring.result)) this.invalidate();
  }

  private drawBuilding(g: G, def: CardDef, r: Rect): void {
    roundRect(g, r.x, r.y, r.w, r.h, 8); g.fillStyle = TINT[def.faction]; g.fill(); g.lineWidth = 3; g.strokeStyle = INK; g.stroke();
    const s = r.h - 6;
    if (r.w < 110) { // narrow lanes: art fills the strip
      g.save(); roundRect(g, r.x + 3, r.y + 3, r.w - 6, s, 6); g.clip(); this.art.cover(g, def.art, r.x + 3, r.y + 3, r.w - 6, s); g.restore();
      return;
    }
    this.art.draw(g, def.art, r.x + 3, r.y + 3, s, s);
    const words = def.name.split(' '), half = Math.ceil(words.length / 2), room = r.w - s - 14, x = r.x + s + 9, size = Math.min(14, r.h * 0.28);
    const lines = words.length > 1 ? [words.slice(0, half).join(' '), words.slice(half).join(' ')] : [def.name];
    lines.forEach((l, i) => label(g, l, x, r.y + r.h / 2 + (i - (lines.length - 1) / 2) * size * 1.2, size, INK, 'left', 0, room));
  }

  private drawLane(g: G, side: Side, i: number, now: number): void {
    const b = this.battle, lane = b.players[side].lanes[i], tile = this.L.tiles[side][i], s = slots(tile, side), c = lane.creature;
    if (lane.disabled) { g.fillStyle = 'rgba(26,20,32,.62)'; g.fillRect(tile.x, tile.y, tile.w, tile.h); label(g, 'Blocked', tile.x + tile.w / 2, tile.y + tile.h / 2, Math.min(24, tile.w * 0.18), '#ff9c8f'); }
    if (lane.building) this.drawBuilding(g, lane.building.def, s.building);
    if (!c) return;
    const r = s.creature, m = this.motions.get(`${side}${i}`);
    let dx = 0, dy = 0, k = 1;
    if (m && !calm.matches) {
      const t = Math.max(0, Math.min(1, (now - m.start) / m.length)), wave = Math.sin(t * Math.PI);
      if (m.kind === 'lunge') dy = wave * r.h * 0.35 * m.dir;
      if (m.kind === 'shake') dx = Math.sin(t * 28) * 6 * (1 - t);
      if (m.kind === 'pop') k = 1 + wave * 0.12;
    }
    g.save();
    g.translate(r.x + r.w / 2 + dx, r.y + r.h / 2 + dy); g.scale(k, k); g.translate(-r.w / 2, -r.h / 2);
    g.fillStyle = 'rgba(26,20,32,.35)'; roundRect(g, 3, 5, r.w, r.h, 8); g.fill();
    g.drawImage(this.art.card(c.def, r.w, true), 0, 0, r.w, r.h);
    if (c.flooped) { g.fillStyle = 'rgba(70,30,110,.45)'; roundRect(g, 2, 2, r.w - 4, r.h * 0.64, 7); g.fill(); }
    g.scale(r.w / 338, r.w / 338);
    this.drawStats(g, c);
    g.restore();
  }

  /** 3D only: live numbers on the ground in front of each creature. */
  private drawLabel(g: G, side: Side, i: number): void {
    const lane = this.battle.players[side].lanes[i], c = lane.creature, at = this.board!.label(side, i);
    if (lane.disabled) label(g, 'Blocked', at.x, at.y, Math.min(24, at.w * 0.3), '#ff9c8f');
    if (!c || !this.board!.landed(side, i) || this.board!.hand.casting || (this.ring && this.ring.lane !== i)) return;
    const w = Math.max(72, Math.min(150, at.w)), k = w / 338;
    g.save();
    g.translate(at.x - w / 2, at.y - 434 * k); g.scale(k, k);
    g.fillStyle = 'rgba(26,20,32,.72)'; roundRect(g, 4, 388, 330, 92, 40); g.fill();
    this.drawStats(g, c);
    g.restore();
  }
  private drawStats(g: G, c: Creature): void {
    const b = this.battle, atk = b.atk(c);
    this.art.stats(g, atk, b.health(c), atk > c.def.atk! ? '#a8ff8c' : atk < c.def.atk! ? '#ff9c8f' : '#fff', c.damage > 0 ? '#ff9c8f' : b.def(c) > c.def.def! ? '#a8ff8c' : '#fff');
    const tag = c.cantAttack ? "Can't attack" : c.helpless ? 'Helpless' : c.floopBlocked ? 'Floop blocked' : c.flooped ? 'Flooped' : '';
    if (tag) label(g, tag, 169, this.board ? 356 : 196, 44, '#fff', 'center', undefined, 300);
  }

  private drawHero(g: G, side: Side): void {
    const p = this.battle.players[side], r = this.L.heroes[side], active = this.battle.active === side, l: LeaderDef = p.leader;
    const bar = (x: number, y: number, w: number, hh: number) => {
      roundRect(g, x, y, w, hh, hh / 2); g.fillStyle = INK; g.fill();
      const f = p.hp / p.maxHp;
      if (f > 0) { roundRect(g, x + 2, y + 2, Math.max(hh - 4, (w - 4) * f), hh - 4, hh / 2); g.fillStyle = f > 0.5 ? '#5fc94a' : f > 0.25 ? '#f0b429' : '#e5483b'; g.fill(); }
      label(g, `${p.hp} / ${p.maxHp}`, x + w / 2, y + hh / 2 + 1, hh * 0.68);
    };
    const magic = (x: number, y: number, s: number) => { this.art.fit(g, 'UI_MagicPoints', x, y, s, s); label(g, String(p.mp), x + s * 1.02, y + s * 0.55, s * 0.72, '#e6ccff', 'left'); };
    const portrait = (x: number, y: number, s: number) => {
      g.save(); roundRect(g, x, y, s, s, s * 0.14); g.clip(); this.art.cover(g, l.art, x, y, s, s); g.restore();
      roundRect(g, x, y, s, s, s * 0.14); g.lineWidth = active ? 5 : 3; g.strokeStyle = active ? '#ffe34d' : INK; g.stroke();
      if (p.cooldown <= 0) { const q = s * 0.36; this.art.fit(g, 'UI_Star_Full', x + s - q * 0.8, y - q * 0.2, q, q); }
    };
    const cards = `Deck ${p.deck.length}  Hand ${p.hand.length}`, name = this.online ? (side === 0 ? this.online.me : this.online.foe) : l.name;
    if (this.L.portrait) {
      const s = r.h - 10;
      g.fillStyle = 'rgba(26,20,32,.5)'; g.fillRect(r.x, r.y, r.w, r.h);
      portrait(r.x + 6, r.y + 5, s);
      label(g, name, r.x + s + 16, r.y + r.h * 0.28, Math.min(17, r.h * 0.3), '#fff', 'left', undefined, r.w * 0.34);
      bar(r.x + s + 14, r.y + r.h * 0.5, r.w * 0.36, r.h * 0.38);
      const room = p.mp > 9 ? 2.3 : 1.8; // two digits need more space
      magic(r.x + r.w - s * room, r.y + 5, s);
      label(g, `Deck ${p.deck.length}`, r.x + r.w - s * (room + 0.2), r.y + r.h * 0.32, Math.min(13, r.h * 0.23), '#f3e3b5', 'right');
      label(g, `Hand ${p.hand.length}`, r.x + r.w - s * (room + 0.2), r.y + r.h * 0.7, Math.min(13, r.h * 0.23), '#f3e3b5', 'right');
      return;
    }
    const s = Math.min(r.w * 0.72, r.h * 0.46), x = r.x + (r.w - s) / 2, y = r.y + r.h * 0.05, fs = Math.min(18, r.h * 0.085);
    portrait(x, y, s);
    label(g, name, r.x + r.w / 2, y + s + fs, fs, '#fff', 'center', undefined, r.w - 10);
    bar(r.x + 10, y + s + fs * 1.9, r.w - 20, fs * 1.35);
    const ms = Math.min(44, r.h * 0.17);
    magic(r.x + r.w / 2 - ms, y + s + fs * 3.6, ms);
    if (r.h > 240) label(g, cards, r.x + r.w / 2, y + s + fs * 4.3 + ms, Math.min(13, fs * 0.8), '#f3e3b5', 'center', undefined, r.w - 10);
  }

  private drawHighlights(g: G): void {
    const glow = (t: Rect, color: string) => { roundRect(g, t.x + 1, t.y + 1, t.w - 2, t.h - 2, 13); g.lineWidth = 6; g.strokeStyle = color; g.stroke(); g.lineWidth = 2; g.strokeStyle = '#fff'; g.stroke(); };
    const tiles: { side: Side; lane: number; color: string }[] = [], s = this.selection, card = s?.kind === 'hand' ? this.card(s.uid) : undefined;
    if (this.targeting) { for (const o of this.targeting.options) if (o.kind === 'lane') tiles.push({ side: o.side, lane: o.lane, color: '#ff5e9c' }); }
    else if (s?.kind === 'lane') tiles.push({ side: s.side, lane: s.lane, color: '#6ccdf0' });
    else if (card && this.ready) for (const lane of this.battle.playableLanes(0, card)) if (lane >= 0) tiles.push({ side: 0, lane, color: '#ffe34d' });
    if (this.board) this.board.highlight(tiles, this.pointed()); else for (const t of tiles) glow(this.L.tiles[t.side][t.lane], t.color);
  }

  /** The lane under the mouse or the dragged card. */
  private pointed(): { side: Side; lane: number } | null { const at = this.drag?.moved ? this.drag : this.mouse; return at ? this.board!.pick(at.x, at.y, !!this.drag?.moved) : null; }

  private drawHand(g: G): void {
    const b = this.battle, hand = b.players[0].hand, rects = handRects(this.L, hand.length), sel = this.selection?.kind === 'hand' ? this.selection.uid : -1;
    if (this.board) {
      const drag = this.drag?.moved ? this.drag : null, [me, foe] = this.L.heroes, spot = (r: Rect) => ({ x: r.x + r.w / 2, y: r.y + r.h * 0.6 });
      this.board.hand.places(spot(me), spot(foe));
      this.board.hand.sync(hand.map((c, i) => ({ uid: c.uid, def: c.def, rect: rects[i], usable: this.ready && b.playableLanes(0, c).length > 0, cost: b.cost(0, c.def), selected: c.uid === sel, drag: drag?.card.uid === c.uid ? { x: drag.x, y: drag.y } : null })));
      return;
    }
    const one = (c: Card, r: Rect, lift: number) => {
      const usable = this.ready && b.playableLanes(0, c).length > 0;
      g.drawImage(this.art.card(c.def, r.w), r.x, r.y - lift, r.w, r.h);
      if (!usable) { g.fillStyle = 'rgba(26,20,32,.5)'; roundRect(g, r.x + 1, r.y - lift + 1, r.w - 2, r.h - 2, r.w * 0.06); g.fill(); }
      const cost = b.cost(0, c.def), q = r.w / 338;
      if (cost !== c.def.cost) { g.beginPath(); g.arc(r.x + 54 * q, r.y - lift + 54 * q, 41 * q, 0, TAU); g.fillStyle = '#2f8a3d'; g.fill(); label(g, String(cost), r.x + 54 * q, r.y - lift + 58 * q, 60 * q); }
    };
    let top = -1;
    hand.forEach((c, i) => { if (c.uid === sel) top = i; else one(c, rects[i], 0); });
    const d = this.drag?.moved ? this.drag : null;
    if (top < 0) return;
    if (d && d.card.uid === sel) one(hand[top], { x: d.x - rects[top].w / 2, y: d.y - rects[top].h * 0.6, w: rects[top].w, h: rects[top].h }, 0);
    else one(hand[top], rects[top], Math.min(16, rects[top].h * 0.12));
  }

  private drawRing(g: G, now: number): void {
    const r = this.ring!, L = this.L, a = L.tiles[1][0], z = L.tiles[0][3], bw = z.x + z.w - a.x, bh = z.y + z.h - a.y;
    if (!this.board) { g.fillStyle = 'rgba(20,14,28,.66)'; g.fillRect(0, 0, this.W, this.H); }
    // Bring the fighting lane back to full brightness.
    const k = dpr();
    if (!this.board) for (const side of [1, 0] as Side[]) {
      const t = L.tiles[side][r.lane];
      g.drawImage(this.backdrop!, t.x * k, t.y * k, t.w * k, t.h * k, t.x, t.y, t.w, t.h);
      this.drawLane(g, side, r.lane, now);
    }
    const R = Math.min(bh * 0.42, bw * 0.235), cx = r.lane < 2 ? a.x + bw - R - 6 : a.x + R + 6, cy = a.y + bh / 2;
    const at = (v: number) => v * TAU - Math.PI / 2;
    const wedge = (from: number, size: number, color: string) => { if (size <= 0) return; g.beginPath(); g.moveTo(cx, cy); g.arc(cx, cy, R * 0.97, at(from), at(from + size)); g.closePath(); g.fillStyle = color; g.fill(); };
    wedge(0, 1, '#574b66');
    wedge(r.start, r.hit, r.attack ? '#5fc94a' : '#4ba3e3');
    wedge(r.start + r.hit, r.crit, '#ffcf33');
    this.art.draw(g, 'BattleRing_Outline', cx - R, cy - R * 1.02, R * 2, R * 2.04);
    g.save();
    g.translate(cx, cy); g.rotate((r.result ? r.angle : this.ringTurn(r, now)) * TAU);
    const len = R * 0.98, w = len * 0.31;
    this.art.draw(g, r.attack ? 'Ring_Bar_ATK' : 'Ring_Bar_DEF', -w / 2, -len * 0.96, w, len);
    g.restore();
    const names = r.attack ? { hit: 'Hit!', crit: 'Critical!', miss: 'Miss!' } : { hit: 'Block!', crit: 'Counter!', miss: 'Ouch!' };
    label(g, r.result ? names[r.result] : r.attack ? 'Tap to attack' : 'Tap to defend', cx, Math.max(18, cy - R - 20), Math.min(28, R * 0.24), r.result === 'miss' ? '#ff9c8f' : '#fff');
  }
}
