import type { Card, CardDef, DeckDef, GameData, Land, LeaderDef, QuestDef, Stats } from '../engine/types';

export interface SavedDeck { name: string; leader: string; lands: Land[]; cards: Record<string, number> }
export interface Settings { sound: boolean; auto: boolean; relaxed: boolean; board3d: boolean }
const SETTINGS: Settings = { sound: true, auto: false, relaxed: true, board3d: true };
const ONLINE = { name: '', won: 0, lost: 0 };
/** Progress in the open world. `clock` counts seconds of play there; `homes` says how often a creature's home changed hands and when it fills again. */
export interface World { at: [x: number, z: number, turn: number] | null; clock: number; seen: string[]; stones: string[]; chests: string[]; homes: Record<string, [moved: number, back: number]>; friends: number; pal: string | null; goal: string | null; explored: string[] }
const WORLD: World = { at: null, clock: 60, seen: [], stones: [], chests: [], homes: {}, friends: 0, pal: null, goal: null, explored: [] };
export interface Save {
  version: 1; coins: number; gems: number; leaders: Record<string, number>; cards: Record<string, number>;
  decks: SavedDeck[]; deck: number; stars: Record<string, number>; settings: Settings;
  online: { name: string; won: number; lost: number };
  world: World;
}
export interface Rewards { won: boolean; coins: number; xp: number; gems: number; cards: CardDef[]; leader: LeaderDef | null; stars: number; level: [number, number]; met: boolean[] }

const KEY = 'card-wars-web';
const between = ([a, b]: [number, number], rnd: () => number) => Math.floor(a + rnd() * (b - a + 1));
function weighted<T>(items: [T, number][], rnd: () => number): T {
  let roll = rnd() * items.reduce((n, [, w]) => n + w, 0);
  for (const [item, w] of items) if ((roll -= w) < 0) return item;
  return items[items.length - 1][0];
}

/** Player progress: collection, decks, campaign stars and currency. */
export class Profile {
  readonly cardById: Map<string, CardDef>;
  readonly leaderById: Map<string, LeaderDef>;
  save: Save;

  constructor(readonly data: GameData, private store: Pick<Storage, 'getItem' | 'setItem'> | null, private rnd: () => number = Math.random) {
    this.cardById = new Map(data.cards.map((c) => [c.id, c]));
    this.leaderById = new Map(data.leaders.map((l) => [l.id, l]));
    this.save = this.load() ?? this.fresh();
  }
  private load(): Save | null {
    try {
      const s = JSON.parse(this.store?.getItem(KEY) ?? 'null') as Save | null;
      // Saves from older versions lack newer settings.
      return s?.version === 1 && Array.isArray(s.decks) && s.decks.length ? { ...s, settings: { ...SETTINGS, ...s.settings }, online: { ...ONLINE, ...s.online }, world: { ...structuredClone(WORLD), ...s.world } } : null;
    } catch { return null; }
  }
  private fresh(): Save {
    const d = this.data, starter = d.decks.PlayerDeck1, leader = d.leaders[0].id;
    return {
      version: 1, coins: d.params.New_Player_Coins ?? 0, gems: d.params.New_Player_Gems ?? 0, leaders: { [leader]: 0 },
      cards: { ...starter.cards }, decks: [{ name: 'Deck 1', leader, lands: starter.lands.slice(), cards: { ...starter.cards } }],
      deck: 0, stars: {}, settings: { ...SETTINGS }, online: { ...ONLINE }, world: structuredClone(WORLD),
    };
  }
  persist(): void { try { this.store?.setItem(KEY, JSON.stringify(this.save)); } catch { /* storage full or blocked: keep playing */ } }
  reset(): void { this.save = this.fresh(); this.persist(); }

  // ---- hero levels ----
  level(leaderId: string, xp = this.save.leaders[leaderId] ?? 0): number {
    const l = this.leaderById.get(leaderId)!, max = this.data.params.Max_Leader_Level ?? 50;
    let i = 0;
    while (i + 1 < max && this.xpFor(l, i + 1) <= xp) i++;
    return Math.max(l.startLevel, i + 1);
  }
  /** Experience needed to pass `steps` levels. */
  xpFor(l: LeaderDef, steps: number): number { return Math.ceil(l.xp * (steps * 1.02) ** 2.5); }
  /** Deck limit follows the best hero level. */
  maxDeck(): number {
    const best = Math.max(...Object.keys(this.save.leaders).map((id) => this.level(id)));
    return this.data.deckSize[Math.min(best, this.data.deckSize.length) - 1];
  }

  // ---- decks ----
  get deck(): SavedDeck { return this.save.decks[this.save.deck]; }
  expand(cards: Record<string, number>): CardDef[] {
    return Object.entries(cards).flatMap(([id, n]) => { const c = this.cardById.get(id); return c ? Array<CardDef>(n).fill(c) : []; });
  }
  setup(d: SavedDeck = this.deck) { return { leader: this.leaderById.get(d.leader)!, level: this.level(d.leader), cards: this.expand(d.cards), lands: d.lands }; }
  foeSetup(q: QuestDef) {
    const d: DeckDef = this.data.decks[q.deck];
    return { leader: this.leaderById.get(q.leader)!, level: q.level, cards: this.expand(d.cards), lands: d.lands };
  }
  deckProblem(d: SavedDeck = this.deck): string | null {
    const n = this.expand(d.cards).length, min = this.data.params.Min_Cards_In_Deck ?? 10, max = this.maxDeck();
    if (n < min) return `A deck needs at least ${min} cards (this one has ${n}).`;
    if (n > max) return `Your deck limit is ${max} cards (this one has ${n}). Level up a hero to raise it.`;
    return null;
  }
  /** Changes a card count within what is owned and allowed. */
  adjust(d: SavedDeck, id: string, by: number): boolean {
    const have = d.cards[id] ?? 0, next = have + by, max = this.data.params.Max_Duplicates_In_Deck ?? 4;
    if (next < 0 || (by > 0 && (next > Math.min(max, this.save.cards[id] ?? 0) || this.expand(d.cards).length >= this.maxDeck()))) return false;
    if (next) d.cards[id] = next; else delete d.cards[id];
    this.persist();
    return true;
  }

  // ---- campaign ----
  stars(q: QuestDef): number { return this.save.stars[q.id] ?? 0; }
  unlocked(q: QuestDef): boolean {
    const i = this.data.quests.indexOf(q);
    // Duels won in the open world stay open here, wherever the campaign has got to.
    return i <= 0 || this.stars(q) > 0 || this.stars(this.data.quests[i - 1]) > 0;
  }
  private meets(id: string, s: Stats, lands: number, deckCost: number): boolean {
    const r = this.data.conditions[id];
    if (!r) return true;
    const within = (v: number, max?: number) => max === undefined || v <= max;
    return within(s.turns, r.maxTurns) && within(s.maxPoints, r.maxActionPointsPerCard) && within(s.points, r.maxActionPointsTotal)
      && within(s.hpLost, r.maxHPLost) && within(s.lost, r.maxNumCreaturesLost) && within(s.floops, r.maxFloopsUsed) && within(deckCost, r.maxDeckCost)
      && s.defeated >= (r.minCreaturesDefeated ?? 0) && lands >= (r.minLandscapesUsed ?? 0)
      && (!r.allowedTypes || [...s.types].every((t) => r.allowedTypes!.includes(t)))
      && (!r.allowedFactions || [...s.factions].every((f) => f === 'Universal' || r.allowedFactions!.includes(f)));
  }
  finish(q: QuestDef, won: boolean, stats: Stats): Rewards {
    const s = this.save, d = this.deck, before = this.level(d.leader);
    const out: Rewards = { won, coins: 0, xp: 0, gems: 0, cards: [], leader: null, stars: 0, level: [before, before], met: [] };
    if (!won) return out;
    const cost = this.expand(d.cards).reduce((n, c) => n + c.cost, 0), lands = new Set(d.lands).size;
    out.met = q.conditions.map((id) => this.meets(id, stats, lands, cost));
    out.stars = Math.max(1, out.met.filter(Boolean).length);
    out.gems = Math.max(0, out.stars - this.stars(q));
    out.coins = between(q.coins, this.rnd);
    out.xp = between(q.xp, this.rnd);
    // Each defeated creature is one roll; the chance shrinks with every card already dropped.
    for (let i = 0; i < stats.defeated && out.cards.length < q.maxDrops && q.drops.length; i++) {
      if (this.rnd() >= (q.dropChance[out.cards.length] ?? 0)) continue;
      const pick = weighted(q.drops.map((id, j) => [id, q.dropWeight[j] ?? 1] as [string, number]), this.rnd), card = this.cardById.get(pick);
      if (card) out.cards.push(card);
    }
    if (q.award && !(q.award in s.leaders)) { out.leader = this.leaderById.get(q.award) ?? null; if (out.leader) s.leaders[q.award] = 0; }
    s.coins += out.coins; s.gems += out.gems;
    s.leaders[d.leader] = (s.leaders[d.leader] ?? 0) + out.xp;
    s.stars[q.id] = Math.max(this.stars(q), out.stars);
    out.cards.forEach((c) => this.gain(c.id));
    out.level = [before, this.level(d.leader)];
    this.persist();
    return out;
  }

  // ---- open world ----
  /** A hidden chest, once each. Chests further along the campaign (`far`, 0 to 7) hold more. */
  loot(id: string, far: number): { coins: number; gems: number; card: CardDef | null } | null {
    const s = this.save, w = s.world;
    if (w.chests.includes(id)) return null;
    w.chests.push(id);
    const coins = 50 + far * 25 + Math.floor(this.rnd() * 51), gems = this.rnd() < 0.3 ? 1 : 0;
    const card = this.rnd() < 0.5 ? this.cardById.get(weighted(Object.entries(this.data.chests.Normal).filter(([c]) => this.cardById.has(c)), this.rnd)) ?? null : null;
    s.coins += coins; s.gems += gems;
    if (card) this.gain(card.id);
    this.persist();
    return { coins, gems, card };
  }
  /** A wild creature joins the collection and walks along; its home fills again later with another kind. */
  befriend(home: string, card: CardDef, rest: number): void {
    const w = this.save.world, [moved] = w.homes[home] ?? [0, 0];
    w.homes[home] = [moved + 1, w.clock + rest]; w.friends++; w.pal = card.id;
    this.gain(card.id); this.persist();
  }
  /** A wild creature that lost interest hides for a while. */
  scare(home: string, rest: number): void { const w = this.save.world; w.homes[home] = [w.homes[home]?.[0] ?? 0, w.clock + rest]; this.persist(); }
  /** Sleeps until a share of the day (0 to 1). Creatures that are away stay away just as long as before. */
  rest(until: number, day: number): void {
    const w = this.save.world, now = (w.clock / day) % 1, skip = (((until - now + 1) % 1) || 1) * day;
    for (const h of Object.values(w.homes)) if (h[1] > w.clock) h[1] += skip;
    w.clock += skip; this.persist();
  }
  /** Gems for finding everything in a place, once. */
  explore(place: string, gems: number): void { const s = this.save; if (s.world.explored.includes(place)) return; s.world.explored.push(place); s.gems += gems; this.persist(); }

  // ---- collection ----
  gain(id: string): void { this.save.cards[id] = (this.save.cards[id] ?? 0) + 1; }
  /** Copies not needed by any deck. */
  spare(id: string): number { return (this.save.cards[id] ?? 0) - Math.max(0, ...this.save.decks.map((d) => d.cards[id] ?? 0)); }
  sell(id: string): boolean {
    if (this.spare(id) < 1) return false;
    if (!--this.save.cards[id]) delete this.save.cards[id];
    this.save.coins += this.cardById.get(id)!.sale;
    this.persist();
    return true;
  }
  openChest(kind: 'Normal' | 'Premium'): CardDef | null {
    const s = this.save, price = this.chestPrice(kind), purse = kind === 'Normal' ? 'coins' : 'gems';
    if (s[purse] < price) return null;
    const card = this.cardById.get(weighted(Object.entries(this.data.chests[kind]).filter(([id]) => this.cardById.has(id)), this.rnd))!;
    s[purse] -= price;
    this.gain(card.id);
    this.persist();
    return card;
  }
  chestPrice(kind: 'Normal' | 'Premium'): number { return this.data.costs[`${kind}Chest`]; }
  recipeOpen(r: GameData['recipes'][number]): boolean { return !r.quest || (this.save.stars[r.quest] ?? 0) > 0; }
  canForge(r: GameData['recipes'][number]): boolean { return this.recipeOpen(r) && this.save.coins >= r.cost && r.parts.every(([id, n]) => this.spare(id) >= n); }
  forge(r: GameData['recipes'][number]): boolean {
    if (!this.canForge(r)) return false;
    this.save.coins -= r.cost;
    for (const [id, n] of r.parts) if (!(this.save.cards[id] -= n)) delete this.save.cards[id];
    this.gain(r.card);
    this.persist();
    return true;
  }
}
export type { Card };
