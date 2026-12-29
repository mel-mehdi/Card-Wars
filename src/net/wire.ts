import { foeOf, type Battle, type Setup } from '../engine/battle';
import { LANES, type Action, type Building, type Card, type CardDef, type Creature, type GameData, type GameEvent, type Land, type LeaderDef, type Player, type RingResult, type Side } from '../engine/types';

/** Everything two players' browsers say to each other. The host runs the duel; the guest sends wishes and shows what comes back.
 *  Sides are always written from the reader's point of view: 0 is the one who receives the message. */
export type Msg =
  | { t: 'ready'; name: string; setup: WireSetup }
  | { t: 'start'; place: string; s: Snapshot }
  | { t: 'state'; s: Snapshot; e: WireEvent[] }
  | { t: 'turn'; mine: boolean }
  | { t: 'battle' }
  | { t: 'ring'; lane: number; attack: boolean; open: boolean }
  | { t: 'clash'; side: Side; lane: number; hit: RingResult; guard: RingResult }
  | { t: 'empty' }
  | { t: 'act'; a: Action }
  | { t: 'end' }
  | { t: 'spun'; r: RingResult }
  | { t: 'again'; yes: boolean }
  | { t: 'bye' };

export interface WireSetup { leader: string; level: number; lands: Land[]; cards: Record<string, number> }
type WireCard = [uid: number, def: string];
type WireLane = { land: Land; disabled: boolean; creature: (Omit<Creature, 'def'> & { def: string }) | null; building: (Omit<Building, 'def'> & { def: string }) | null };
type WirePlayer = Omit<Player, 'leader' | 'hand' | 'deck' | 'discard' | 'lanes'> & { leader: string; hand: WireCard[]; deck: WireCard[]; discard: WireCard[]; lanes: WireLane[] };
export interface Snapshot { players: [WirePlayer, WirePlayer]; active: Side; first: Side; turn: number; pool: number; winner: Side | null }
export type WireEvent = Record<string, unknown> & { t: string };

export class WireError extends Error {}
const fail = (why: string): never => { throw new WireError(why); };

export class Codec {
  private cards: Map<string, CardDef>; private leaders: Map<string, LeaderDef>;
  constructor(private data: GameData) {
    this.cards = new Map(data.cards.map((c) => [c.id, c]));
    this.leaders = new Map(data.leaders.map((l) => [l.id, l]));
  }
  /** A card by id. "?spell" stands for a card its owner has not shown; one hero ability asks about the type. */
  private def(id: string): CardDef {
    if (id[0] === '?') return { ...this.data.cards[0], id, name: 'Hidden card', type: id.slice(1) as CardDef['type'] };
    return this.cards.get(id) ?? fail(`unknown card ${id}`);
  }

  /** The duel as `viewer` may see it: their own deck without its order, and only the number and type of the rival's hand. */
  pack(b: Battle, viewer: Side): Snapshot {
    const turn = (s: Side): Side => (viewer === 0 ? s : foeOf(s));
    const players = ([viewer, foeOf(viewer)] as Side[]).map((side): WirePlayer => {
      const p = b.players[side], own = side === viewer;
      const list = (cards: Card[], hide: boolean): WireCard[] => cards.map((c) => [c.uid, hide ? `?${c.def.type}` : c.def.id]);
      const piece = <T extends Creature | Building>(c: T | null) => c && { ...c, def: c.def.id, side: turn(c.side) };
      return {
        ...p, leader: p.leader.id, hand: list(p.hand, !own), discard: list(p.discard, false),
        deck: own ? list([...p.deck].sort((a, c) => a.uid - c.uid), false) : p.deck.map((_, i) => [-1 - i, '?creature'] as WireCard),
        lanes: p.lanes.map((l) => ({ land: l.land, disabled: l.disabled, creature: piece(l.creature), building: piece(l.building) })),
      };
    }) as [WirePlayer, WirePlayer];
    return { players, active: turn(b.active), first: turn(b.first), turn: b.turn, pool: b.pool, winner: b.winner === null ? null : turn(b.winner) };
  }
  /** Overwrites a duel with a received snapshot. Throws when it does not fit this copy of the game. */
  unpack(b: Battle, s: Snapshot): void {
    const cards = (list: WireCard[]): Card[] => list.map(([uid, id]) => ({ uid, def: this.def(id) }));
    const players = s.players.map((p): Player => {
      if (p.lanes.length !== LANES) fail('wrong number of lanes');
      return {
        ...p, leader: this.leaders.get(p.leader) ?? fail(`unknown hero ${p.leader}`), hand: cards(p.hand), deck: cards(p.deck), discard: cards(p.discard),
        lanes: p.lanes.map((l) => ({ ...l, creature: l.creature && { ...l.creature, def: this.def(l.creature.def) }, building: l.building && { ...l.building, def: this.def(l.building.def) } })),
      };
    });
    b.players = [players[0], players[1]];
    b.active = s.active; b.first = s.first; b.turn = s.turn; b.pool = s.pool; b.winner = s.winner;
  }
  packEvents(events: GameEvent[]): WireEvent[] { return events.map((e) => ({ ...e, side: foeOf(e.side), ...('card' in e && e.card ? { card: e.card.id } : {}) })); }
  unpackEvents(events: WireEvent[]): GameEvent[] { return events.map((e) => ({ ...e, ...(typeof e.card === 'string' ? { card: this.def(e.card) } : {}) }) as unknown as GameEvent); }

  /** Checks a deck sent by the other player. */
  setup(s: WireSetup): Setup {
    const { params, deckSize } = this.data, whole = (n: unknown, min: number, max: number) => typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max;
    const leader = this.leaders.get(s?.leader) ?? fail('unknown hero');
    if (!whole(s.level, 1, params.Max_Leader_Level ?? 50)) fail('bad level');
    if (!Array.isArray(s.lands) || s.lands.length !== LANES || !s.lands.every((l) => ['Corn', 'Plains', 'Swamp', 'Cotton', 'Sand'].includes(l))) fail('bad landscapes');
    const cards = Object.entries(s.cards ?? {}).flatMap(([id, n]) => {
      if (!whole(n, 1, params.Max_Duplicates_In_Deck ?? 4) || id[0] === '?') fail('bad deck');
      return Array<CardDef>(n).fill(this.def(id));
    });
    if (cards.length < (params.Min_Cards_In_Deck ?? 10) || cards.length > Math.max(...deckSize)) fail('bad deck size');
    return { leader, level: s.level, lands: s.lands, cards };
  }
}

/** Turns a move sent by the guest into one for the host's duel, or null when it breaks a rule. */
export function checkAction(b: Battle, sent: Action): Action | null {
  try {
    const wanted = sent.picks.map((p) => (p.kind === 'lane' ? { ...p, side: foeOf(p.side) } : p)), a = { ...sent, picks: [] } as Action;
    if (wanted.length > 8 || !b.isLegal(a)) return null;
    // Every target must be one the rules offer at that point.
    for (const w of wanted) {
      const pick = b.nextPicks(a)?.find((o) => (o.kind === 'lane' ? w.kind === 'lane' && w.side === o.side && w.lane === o.lane : w.kind === 'discard' && w.uid === o.uid));
      if (!pick) return null;
      a.picks = [...a.picks, pick];
    }
    return b.nextPicks(a) ? null : a;
  } catch { return null; }
}
export const isRing = (r: unknown): r is RingResult => r === 'hit' || r === 'crit' || r === 'miss';
/** Player names come from strangers: one short line, no control characters. */
export const cleanName = (s: unknown): string => String(s ?? '').replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, 16) || 'Player';
