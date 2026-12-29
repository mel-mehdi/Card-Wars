import { Battle } from '../engine/battle';
import type { GameData, GameEvent, QuestDef } from '../engine/types';
import type { Found, Link } from './link';
import { cleanName, Codec, type Msg, type Snapshot, type WireSetup } from './wire';

/** One duel between two browsers, seen from this one: we are always side 0. */
export class OnlineDuel {
  private queue: Msg[] = [];
  private waiter: { kinds: string[]; done: (m: Msg) => void } | null = null;
  constructor(readonly battle: Battle, readonly quest: QuestDef, readonly host: boolean, readonly me: string, readonly foe: string, private codec: Codec, private link: Link) {}
  send(m: Msg): void { this.link.send(m); }
  /** Host: shows the guest the duel as it is now. */
  share(events: GameEvent[]): void { this.send({ t: 'state', s: this.codec.pack(this.battle, 1), e: this.codec.packEvents(events) }); }
  /** Guest: takes over what the host sent. */
  accept(m: Msg & { t: 'state' }): void { this.codec.unpack(this.battle, m.s); this.battle.events = this.codec.unpackEvents(m.e); }
  /** The next message of one of these kinds. Others before it are out of date and are dropped. */
  take<K extends Msg['t']>(...kinds: K[]): Promise<Msg & { t: K }> {
    return new Promise((resolve) => {
      this.waiter = { kinds, done: resolve as (m: Msg) => void };
      while (this.waiter && this.queue.length) this.push(this.queue.shift()!);
    });
  }
  push(m: Msg): void {
    const w = this.waiter;
    if (!w) { if (this.queue.length < 500) this.queue.push(m); return; }
    if (w.kinds.length && !w.kinds.includes(m.t)) return;
    this.waiter = null;
    w.done(m);
  }
}

export type Goodbye = 'left' | 'lost' | 'broken';
/** The connection to one opponent. It outlives a duel so both can play again. */
export class Session {
  foe: { name: string; leader: string } | null = null;
  alive = true;
  onChange: () => void = () => {};
  onDuel: (d: OnlineDuel) => void = () => {};
  onGone: (why: Goodbye) => void = () => {};
  readonly host: boolean;
  private link: Link; private codec: Codec;
  private mine: { name: string; setup: WireSetup } | null = null; private theirs: { name: string; setup: WireSetup } | null = null;
  private duel: OnlineDuel | null = null;

  constructor(found: Found, private data: GameData) {
    this.link = found.link; this.host = found.host;
    this.codec = new Codec(data);
  }
  /** Tells the opponent we want to play, with the deck chosen now. The host starts once both have. */
  ready(name: string, setup: WireSetup): void {
    this.mine = { name: cleanName(name), setup };
    this.link.send({ t: 'ready', ...this.mine });
    if (this.link.receive !== this.receive) { this.link.lost = () => this.gone('lost'); this.link.receive = this.receive; }
    this.begin();
  }
  private receive = (m: Msg): void => {
    if (!this.alive) return;
    try {
      if (m.t === 'ready') {
        this.codec.setup(m.setup); // throws for decks this copy of the game cannot play
        this.theirs = { name: cleanName(m.name), setup: m.setup };
        this.foe = { name: this.theirs.name, leader: m.setup.leader };
        this.onChange(); this.begin();
      } else if (m.t === 'start' && !this.host && this.mine && this.foe) this.open(this.load(m.s), m.place);
      else if (m.t === 'bye') this.gone('left');
      else this.duel?.push(m);
    } catch (e) { console.warn('Online duel stopped', e); this.gone('broken'); }
  };
  private begin(): void {
    if (!this.host || !this.mine || !this.theirs) return;
    const places = [...new Set(this.data.quests.map((q) => q.place))], place = places[Math.floor(Math.random() * places.length)];
    const battle = Battle.create(this.codec.setup(this.mine.setup), this.codec.setup(this.theirs.setup), crypto.getRandomValues(new Uint32Array(1))[0], undefined, true);
    this.link.send({ t: 'start', place, s: this.codec.pack(battle, 1) });
    this.open(battle, place);
  }
  private load(s: Snapshot): Battle { const b = new Battle(); this.codec.unpack(b, s); return b; }
  private open(battle: Battle, place: string): void {
    const base = this.data.quests.find((q) => q.place === place) ?? this.data.quests[0];
    // The duel screen asks a quest for the room, the seated rival and changes to the battle ring; an online duel has none of the last.
    const quest: QuestDef = { ...base, leader: battle.players[1].leader.id, level: battle.players[1].level, spin: 1, ring: [0, 0, 0, 0], reshuffle: false };
    this.duel = new OnlineDuel(battle, quest, this.host, this.mine!.name, this.foe!.name, this.codec, this.link);
    this.mine = this.theirs = null;
    this.onDuel(this.duel);
  }
  /** Reports a message that could not be used, for example from another version. */
  gone(why: Goodbye): void { if (!this.alive) return; this.alive = false; this.link.close(); this.onGone(why); }
  /** Leaves on purpose; the opponent is told. */
  leave(): void { if (!this.alive) return; this.link.send({ t: 'bye' }); this.alive = false; this.link.close(); }
}
