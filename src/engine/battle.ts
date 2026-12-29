import {
  LANES, MAX_HAND, type Action, type Building, type Card, type CardDef, type CardType, type Creature, type Faction,
  type GameEvent, type Land, type LeaderDef, type Pick, type Player, type RingResult, type Side, type Stats,
} from './types';
import { FLOOPS, LEADERS, SPELLS, type Ctx, type Effect } from './effects';

export interface Setup {
  leader: LeaderDef; level: number; cards: CardDef[]; lands: Land[];
}
export const leaderHp = (def: LeaderDef, level: number) => def.hp + level * 5;

/**
 * Complete state and rules of one duel. Has no knowledge of rendering or input,
 * and can be cloned cheaply so the AI can try out moves.
 */
export class Battle {
  players!: [Player, Player];
  active: Side = 0;
  first: Side = 0;
  turn = 1;
  /** magic points both players receive this round */
  pool = 2;
  winner: Side | null = null;
  stats: Stats = { turns: 1, defeated: 0, lost: 0, hpLost: 0, floops: 0, points: 0, maxPoints: 0, types: new Set(), factions: new Set() };
  events: GameEvent[] = [];
  private silent = false;
  private seed = 1;
  private nextUid = 1;

  /** The campaign shuffles the opponent's landscapes for variety; two real players keep the order they chose. */
  static create(user: Setup, foe: Setup, seed: number, first?: Side, keepLands = false): Battle {
    const b = new Battle();
    b.seed = seed >>> 0;
    b.players = [b.makePlayer(user), b.makePlayer(foe)];
    const lands = foe.lands.slice();
    if (!keepLands) b.shuffle(lands);
    lands.forEach((l, i) => (b.players[1].lanes[i].land = l));
    b.first = b.active = first ?? (b.random() < 0.5 ? 0 : 1);
    for (const side of [0, 1] as Side[]) for (let i = 0; i < 5; i++) b.draw(side);
    b.beginTurn(b.active);
    b.events.length = 0;
    return b;
  }

  private makePlayer(s: Setup): Player {
    const deck = s.cards.map((def) => ({ uid: this.nextUid++, def }));
    this.shuffle(deck);
    const hp = leaderHp(s.leader, s.level);
    return {
      leader: s.leader, level: s.level, hp, maxHp: hp, mp: this.pool, bonusMp: 0, extraMp: 0, hand: [], deck, discard: [],
      lanes: s.lands.map((land) => ({ land, creature: null, building: null, disabled: false })),
      cooldown: s.leader.cooldown, discounts: [], floopMod: 0, flatFloop: -1, floopCount: 0,
      blocked: { creature: false, building: false, spell: false }, ring: { hit: 0, crit: 0, block: 0, counter: 0 },
    };
  }

  /** Copy for lookahead; events and quest stats are not tracked on copies. */
  clone(): Battle {
    const b = new Battle();
    b.players = this.players.map((p) => ({
      ...p, hand: p.hand.slice(), deck: p.deck.slice(), discard: p.discard.slice(), discounts: p.discounts.slice(),
      blocked: { ...p.blocked }, ring: { ...p.ring },
      lanes: p.lanes.map((l) => ({ ...l, creature: l.creature && { ...l.creature }, building: l.building && { ...l.building } })),
    })) as [Player, Player];
    b.active = this.active; b.first = this.first; b.turn = this.turn; b.pool = this.pool; b.winner = this.winner;
    b.seed = this.seed; b.nextUid = this.nextUid; b.silent = true;
    return b;
  }

  // ---- randomness (mulberry32) ----
  random(): number {
    this.seed = (this.seed + 0x6d2b79f5) >>> 0;
    let t = this.seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  choose<T>(list: T[]): T { return list[Math.floor(this.random() * list.length)]; }
  shuffle(list: unknown[]): void {
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(this.random() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
  }
  emit(e: GameEvent): void { if (!this.silent) this.events.push(e); }

  // ---- queries ----
  creatures(side: Side): Creature[] { return this.players[side].lanes.flatMap((l) => l.creature ?? []); }
  buildings(side: Side): Building[] { return this.players[side].lanes.flatMap((l) => l.building ?? []); }
  creatureAt(side: Side, lane: number): Creature | null { return this.players[side].lanes[lane]?.creature ?? null; }
  opposite(c: { side: Side; lane: number }): Creature | null { return this.creatureAt(foeOf(c.side), c.lane); }
  adjacent(c: { side: Side; lane: number }): Creature[] {
    return [c.lane - 1, c.lane + 1].flatMap((i) => this.creatureAt(c.side, i) ?? []);
  }
  emptyLanes(side: Side): number { return LANES - this.creatures(side).length; }
  landKinds(...sides: Side[]): number { return new Set(sides.flatMap((s) => this.players[s].lanes.map((l) => l.land))).size; }
  landCount(side: Side, land: Faction): number { return this.players[side].lanes.filter((l) => l.land === land).length; }

  // ---- derived stats: buildings contribute live, so nothing has to be undone when they leave ----
  private aura(c: Creature): [number, number] {
    const b = this.players[c.side].lanes[c.lane].building?.def;
    if (!b) return [0, 0];
    const own = this.players[c.side], foe = this.players[foeOf(c.side)];
    switch (b.script) {
      case 'ATKBonusBuilding': return [b.v1, 0];
      case 'DEFBonusBuilding': return [0, b.v1];
      case 'ATKDEFBonusBuilding': return [b.v1, b.v2];
      case 'ATKBonusCards': return [b.v1 * foe.hand.length, 0];
      case 'DEFBonusCards': return [0, b.v1 * own.hand.length];
      case 'ATKBonusCreatures': return [b.v1 * this.creatures(c.side).length, 0];
      case 'DEFBonusCreaturesBuilding': return [0, b.v1 * this.creatures(c.side).length];
      case 'ATKBonusLandscapes': return [b.v1 * this.landKinds(c.side), 0];
      case 'ATKDEFBonusEmptyLanes': { const n = this.emptyLanes(c.side); return [b.v1 * n, b.v2 * n]; }
      default: return [0, 0];
    }
  }
  private inSwapLane(c: Creature): boolean { return this.players[c.side].lanes[c.lane].building?.def.script === 'SwapATKDEFBuilding'; }
  private stat(c: Creature, wantAtk: boolean): number {
    const a = this.aura(c);
    const useAtk = wantAtk !== this.inSwapLane(c);
    const raw = useAtk ? c.def.atk! + c.atkMod + a[0] : c.def.def! + c.defMod + a[1];
    return wantAtk ? Math.max(0, raw) : Math.trunc(raw * c.defFactor);
  }
  atk(c: Creature): number { return this.stat(c, true); }
  def(c: Creature): number { return this.stat(c, false); }
  health(c: Creature): number { return Math.max(0, this.def(c) - c.damage); }

  addAtk(c: Creature, n: number): void {
    if (!n) return;
    const key = this.inSwapLane(c) ? 'defMod' : 'atkMod';
    c[key] += n;
    // Attack never goes into debt: later bonuses count from zero.
    if (n < 0) { const base = (key === 'atkMod' ? c.def.atk! + this.aura(c)[0] : c.def.def! + this.aura(c)[1]); if (base + c[key] < 0) c[key] = -base; }
    this.emit({ t: n > 0 ? 'buff' : 'debuff', side: c.side, lane: c.lane, n, text: 'ATK' });
  }
  addDef(c: Creature, n: number): void {
    if (!n) return;
    c[this.inSwapLane(c) ? 'atkMod' : 'defMod'] += n;
    this.emit({ t: n > 0 ? 'buff' : 'debuff', side: c.side, lane: c.lane, n, text: 'DEF' });
  }
  setAtk(c: Creature, value: number): void { this.addAtk(c, value - this.atk(c)); }
  swapStats(c: Creature): void {
    const a = this.atk(c), d = this.def(c);
    this.addAtk(c, d - a);
    this.addDef(c, a - d);
  }
  resetStats(c: Creature): void { this.heal(c, c.damage); c.atkMod = 0; c.defMod = 0; c.defFactor = 1; }

  // ---- damage ----
  /** `by` is the attacking creature, when there is one. */
  damage(c: Creature, amount: number, by?: Creature): void {
    const b = this.players[c.side].lanes[c.lane].building?.def;
    const n = Math.max(0, Math.trunc(amount) - (b?.script === 'DamageReduction' ? b.v1 : 0));
    c.damage += n;
    c.damageLastTurn = n;
    this.emit({ t: 'damage', side: c.side, lane: c.lane, n });
    if (by && this.health(c) <= 0) {
      const home = this.players[by.side].lanes[by.lane].building?.def;
      if (home?.script === 'HealOnVictory') this.heal(by, home.v1);
    }
  }
  destroy(c: Creature): void { c.damage += this.health(c); this.emit({ t: 'damage', side: c.side, lane: c.lane, n: this.def(c) }); }
  heal(c: Creature, amount: number): void {
    const n = Math.min(c.damage, Math.max(0, amount));
    c.damage -= n;
    if (n) this.emit({ t: 'heal', side: c.side, lane: c.lane, n });
  }
  /** Negative amounts heal. */
  hitHero(side: Side, amount: number): void {
    const p = this.players[side], before = p.hp;
    p.hp = Math.min(p.maxHp, Math.max(0, p.hp - amount));
    if (side === 0 && amount > 0) this.stats.hpLost += amount;
    if (p.hp !== before) this.emit({ t: 'hero', side, n: before - p.hp });
    if (p.hp === 0 && this.winner === null) this.winner = foeOf(side);
  }
  addMp(side: Side, n: number): void {
    this.players[side].mp = Math.max(0, this.players[side].mp + n);
    this.emit({ t: 'mp', side, n });
  }

  // ---- card movement ----
  draw(side: Side, n = 1): void {
    const p = this.players[side];
    for (; n > 0 && p.hand.length < MAX_HAND && p.deck.length; n--) {
      p.hand.push(p.deck.shift()!);
      this.emit({ t: 'draw', side });
    }
  }
  private take(c: Creature | Building): Card {
    const lane = this.players[c.side].lanes[c.lane];
    if (lane.creature?.uid === c.uid) lane.creature = null;
    else if (lane.building?.uid === c.uid) lane.building = null;
    return { uid: c.uid, def: c.def };
  }
  toDiscard(c: Creature | Building): void { this.players[c.side].discard.unshift(this.take(c)); this.emit({ t: 'death', side: c.side, lane: c.lane, card: c.def }); }
  toHand(c: Creature | Building, ignoreLimit = false): void {
    const p = this.players[c.side], card = this.take(c);
    if (ignoreLimit || p.hand.length < MAX_HAND) p.hand.push(card); else p.discard.unshift(card);
  }
  fromDiscard(side: Side, uid: number): void {
    const p = this.players[side], i = p.discard.findIndex((c) => c.uid === uid);
    if (i >= 0) p.hand.push(...p.discard.splice(i, 1));
  }
  reshuffleHand(side: Side, drawCount: number): void {
    const p = this.players[side];
    p.deck.push(...p.hand.splice(0));
    this.shuffle(p.deck);
    this.draw(side, drawCount);
  }
  moveBuilding(side: Side, from: number, to: number): void {
    const lanes = this.players[side].lanes, a = lanes[from].building, b = lanes[to].building;
    lanes[to].building = a; lanes[from].building = b;
    if (a) a.lane = to;
    if (b) b.lane = from;
  }

  /** Sends dead creatures to the discard pile and fires on-death effects until nothing changes. */
  settle(): void {
    for (let found = true; found;) {
      found = false;
      for (const side of [0, 1] as Side[]) for (const c of this.creatures(side)) {
        if (this.health(c) > 0) continue;
        found = true;
        const rival = this.opposite(c);
        this.toDiscard(c);
        if (side === 0) this.stats.lost++; else this.stats.defeated++;
        const b = this.players[side].lanes[c.lane].building;
        if (b?.def.script === 'DamageHeroOnDeath') this.hitHero(foeOf(side), b.def.v1);
        if (b?.def.script === 'HealHeroOnDeath') this.hitHero(side, -b.def.v1);
        if (b?.def.script === 'ReturnToHandSacrifice') { this.fromDiscard(side, c.uid); this.toDiscard(b); }
        if (rival?.claims === c.uid) {
          const pile = this.players[side].discard, i = pile.findIndex((x) => x.uid === c.uid);
          if (i >= 0) this.players[rival.side].hand.push(...pile.splice(i, 1));
        }
      }
    }
  }

  // ---- legality and costs ----
  cost(side: Side, def: CardDef): number {
    const off = this.players[side].discounts.filter((d) => (!d.type || d.type === def.type) && (!d.faction || d.faction === def.faction));
    return Math.max(0, off.reduce((n, d) => n - d.amount, def.cost));
  }
  floopCost(c: Creature): number {
    const p = this.players[c.side], b = p.lanes[c.lane].building?.def;
    return Math.max(0, (p.flatFloop >= 0 ? p.flatFloop : c.def.floop!) + p.floopMod - (b?.script === 'FloopCostMod' ? b.v1 : 0));
  }
  private laneAllows(side: Side, lane: number, def: CardDef): boolean {
    const l = this.players[side].lanes[lane];
    if (l.disabled || (def.faction !== 'Universal' && def.faction !== l.land)) return false;
    const gate = this.players[foeOf(side)].lanes[lane].building?.def;
    return !(gate?.script === 'RarityGate' && def.type === 'creature' && def.rarity > gate.v1);
  }
  private cardCtx(side: Side, def: CardDef, picks: Pick[] = []): Ctx {
    return { b: this, me: side, foe: foeOf(side), v1: def.v1, v2: def.v2, def, picks };
  }
  private floopCtx(c: Creature, picks: Pick[] = []): Ctx { return { ...this.cardCtx(c.side, c.def, picks), self: c }; }
  private leaderCtx(side: Side, picks: Pick[] = []): Ctx {
    const l = this.players[side].leader;
    return { b: this, me: side, foe: foeOf(side), v1: l.v1, v2: l.v2, leader: l, picks };
  }

  /** Whether the card may be played at all, and on which lanes (spells use lane -1). */
  playableLanes(side: Side, card: Card): number[] {
    const p = this.players[side], { def } = card;
    if (p.blocked[def.type] || p.mp < this.cost(side, def)) return [];
    if (def.type === 'spell') return SPELLS[def.script]?.can(this.cardCtx(side, def)) ? [-1] : [];
    return p.lanes.flatMap((_, i) => (this.laneAllows(side, i, def) ? i : []));
  }
  /** Rule check only: ignores cost, used when one creature triggers another. */
  abilityReady(c: Creature): boolean { return !!FLOOPS[c.def.script]?.can(this.floopCtx(c)); }
  canFloop(c: Creature): boolean {
    return !c.flooped && !c.floopBlocked && this.players[c.side].mp >= this.floopCost(c) && this.abilityReady(c);
  }
  canUseLeader(side: Side): boolean {
    const p = this.players[side];
    return p.cooldown <= 0 && !!LEADERS[p.leader.script]?.can(this.leaderCtx(side));
  }

  private resolve(a: Action): { ctx: Ctx; effect: Effect } | null {
    const side = this.active;
    if (a.type === 'leader') { const ctx = this.leaderCtx(side, a.picks); return { ctx, effect: LEADERS[ctx.leader!.script] }; }
    if (a.type === 'floop') { const c = this.creatureAt(side, a.lane)!; return { ctx: this.floopCtx(c, a.picks), effect: FLOOPS[c.def.script] }; }
    const card = this.players[side].hand.find((c) => c.uid === a.uid)!;
    return card.def.type === 'spell' ? { ctx: this.cardCtx(side, card.def, a.picks), effect: SPELLS[card.def.script] } : null;
  }
  /** Targets the player still has to choose from, or null when the action is ready to perform. */
  nextPicks(a: Action): Pick[] | null {
    const r = this.resolve(a);
    return r?.effect.next?.(r.ctx) ?? null;
  }
  isLegal(a: Action): boolean {
    const side = this.active;
    if (this.winner !== null) return false;
    if (a.type === 'leader') return this.canUseLeader(side);
    if (a.type === 'floop') { const c = this.creatureAt(side, a.lane); return !!c && this.canFloop(c); }
    const card = this.players[side].hand.find((c) => c.uid === a.uid);
    return !!card && this.playableLanes(side, card).includes(card.def.type === 'spell' ? -1 : a.lane);
  }

  perform(a: Action): void {
    if (!this.isLegal(a)) throw new Error(`Illegal action ${JSON.stringify(a)}`);
    if (this.nextPicks(a)) throw new Error('Action is missing a target');
    const side = this.active, p = this.players[side], r = this.resolve(a);
    if (a.type === 'leader') {
      p.cooldown = p.leader.cooldown;
      this.emit({ t: 'leader', side });
      r!.effect.run(r!.ctx);
    } else if (a.type === 'floop') {
      const c = r!.ctx.self!, home = p.lanes[a.lane].building?.def;
      p.mp -= this.floopCost(c);
      p.floopCount++;
      if (side === 0) this.stats.floops++;
      c.flooped = true;
      this.emit({ t: 'floop', side, lane: a.lane });
      r!.effect.run(r!.ctx);
      if (home?.script === 'ActionOnFloop') this.addMp(side, home.v1);
      if (this.creatureAt(side, a.lane)?.uid === c.uid) {
        if (home?.script === 'ATKOnFloop') this.addAtk(c, home.v1);
        if (home?.script === 'DEFOnFloop') this.addDef(c, home.v1);
      }
    } else {
      const card = p.hand.find((c) => c.uid === a.uid)!, { def } = card;
      p.mp -= this.cost(side, def);
      p.hand = p.hand.filter((c) => c !== card);
      if (side === 0) {
        const s = this.stats;
        s.types.add(def.type); s.factions.add(def.faction); s.points += def.cost; s.maxPoints = Math.max(s.maxPoints, def.cost);
      }
      if (def.type === 'spell') {
        p.discard.unshift(card);
        this.emit({ t: 'spell', side, card: def });
        r!.effect.run(r!.ctx);
      } else this.summon(side, a.lane, card);
    }
    this.settle();
  }

  private summon(side: Side, lane: number, card: Card): void {
    const l = this.players[side].lanes[lane], old = card.def.type === 'creature' ? l.creature : l.building;
    if (old) this.toDiscard(old);
    this.emit({ t: 'summon', side, lane });
    if (card.def.type === 'building') { l.building = { ...card, side, lane }; return; }
    l.creature = {
      ...card, side, lane, damage: 0, damageLastTurn: 0, atkMod: 0, defMod: 0, defFactor: 1, flooped: false,
      floopBlocked: false, cantAttack: false, helpless: false, floops: 0, claims: -1,
    };
    const b = l.building?.def, rival = this.opposite(l.creature);
    if (b?.script === 'CreatureDamageOnEntry' && rival) this.damage(rival, b.v1);
    if (b?.script === 'HeroDamageOnEntry') this.hitHero(foeOf(side), b.v1);
  }

  // ---- battle phase ----
  /** The very first turn of a duel has no battle phase. */
  get hasBattle(): boolean { return this.turn > 1 && this.creatures(this.active).length > 0; }
  attackers(): Creature[] { this.creatures(this.active).forEach((c) => (c.damageLastTurn = 0)); return this.creatures(this.active); }
  /**
   * Resolves one lane. `ring` is always the human player's result: on their own
   * turn hit/crit deal damage, on the opponent's turn hit blocks and crit counters.
   */
  strike(attacker: Creature, ring: RingResult): void { if (attacker.side === 0) this.clash(attacker, ring, 'miss'); else this.clash(attacker, 'hit', ring); }
  /** Resolves one lane between two players: `hit` is the attacker's ring, `guard` the defender's. */
  clash(attacker: Creature, hit: RingResult, guard: RingResult): void {
    if (attacker.cantAttack) { this.emit({ t: 'block', side: attacker.side, lane: attacker.lane, text: "Can't attack" }); return; }
    const foe = foeOf(attacker.side), target = this.opposite(attacker), power = this.atk(attacker);
    if (hit === 'miss') return;
    if (target && guard !== 'miss') {
      this.emit({ t: 'block', side: foe, lane: target.lane, text: guard === 'crit' ? 'Counter!' : 'Blocked!' });
      if (guard === 'crit') this.damage(attacker, this.atk(target), target);
    } else {
      const dmg = hit === 'crit' ? Math.trunc(power * this.players[attacker.side].leader.ring[6]) : power;
      if (target && !target.helpless) this.damage(target, dmg, attacker); else this.hitHero(foe, dmg);
    }
    this.settle();
  }

  // ---- turn flow ----
  endTurn(): void {
    if (this.winner !== null) return;
    const side = this.active, p = this.players[side];
    if (side === this.first) this.pool = Math.min(10, this.pool + 1);
    p.mp = this.pool + p.bonusMp;
    p.bonusMp = 0; p.floopCount = 0; p.discounts = []; p.floopMod = 0; p.flatFloop = -1;
    p.blocked = { creature: false, building: false, spell: false };
    p.cooldown = Math.max(0, p.cooldown - 1);
    p.ring.hit = p.ring.crit = 0;
    this.players[foeOf(side)].ring.block = this.players[foeOf(side)].ring.counter = 0;
    for (const l of p.lanes) { l.disabled = false; if (l.creature) l.creature.floopBlocked = l.creature.cantAttack = false; }
    this.active = foeOf(side);
    this.turn++;
    if (this.active === 0) this.stats.turns++;
    this.beginTurn(this.active);
  }

  private beginTurn(side: Side): void {
    const p = this.players[side];
    for (const l of p.lanes) {
      const c = l.creature, b = l.building?.def;
      if (!c) continue;
      c.flooped = c.helpless = false;
      if (c.def.script === 'ReturnHandsDrawCardsAddMP' && p.extraMp) { p.mp += p.extraMp; p.extraMp = 0; }
      if (b?.script === 'StartTurnHealCreature') this.heal(c, b.v1);
      if (b?.script === 'StartTurnHealCreatures') this.heal(c, b.v1 * this.creatures(side).length);
    }
    this.draw(side);
  }

  /** Deck-out choice for the human player: lose health... */
  bleed(side: Side): void { this.hitHero(side, this.players[side].level); }
  /** ...or start over with a full deck, giving up the hand and (for the player) the whole board. */
  reshuffle(side: Side, clearBoard: boolean): void {
    const p = this.players[side];
    if (clearBoard) for (const l of p.lanes) { if (l.creature) this.toDiscard(l.creature); if (l.building) this.toDiscard(l.building); }
    p.deck.push(...p.discard.splice(0));
    this.reshuffleHand(side, 5);
  }
}

export const foeOf = (side: Side): Side => (side === 0 ? 1 : 0);
export type { CardType };
