import { describe, expect, it } from 'vitest';
import { chooseAction, legalActions, MAX_MOVES } from '../src/engine/ai';
import { Battle, foeOf } from '../src/engine/battle';
import type { Action, RingResult, Side } from '../src/engine/types';
import type { Link } from '../src/net/link';
import { Courier, isPass, newPass, packet, splitter } from '../src/net/relay';
import { Session, type OnlineDuel } from '../src/net/session';
import { checkAction, cleanName, Codec, type Msg, type WireSetup } from '../src/net/wire';
import { data } from './data';

const codec = new Codec(data);
const setup = (i: number): WireSetup => { const q = data.quests[i], d = data.decks[q.deck]; return { leader: q.leader, level: q.level, lands: d.lands, cards: d.cards }; };
const usable = data.quests.map((_, i) => i).filter((i) => { try { codec.setup(setup(i)); return true; } catch { return false; } });
const flip = (a: Action): Action => ({ ...a, picks: a.picks.map((p) => (p.kind === 'lane' ? { ...p, side: foeOf(p.side) } : p)) });
/** What travels is JSON, so tests go through it too. */
const sent = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const mirror = (b: Battle): Battle => { const g = new Battle(); codec.unpack(g, sent(codec.pack(b, 1))); return g; };
/** Everything a player can see on the table. */
const look = (b: Battle, me: Side) => ([me, foeOf(me)] as Side[]).map((s) => { const p = b.players[s]; return { hp: p.hp, mp: p.mp, cooldown: p.cooldown, hand: p.hand.length, deck: p.deck.length, lanes: p.lanes.map((l) => [l.land, l.disabled, l.building?.def.id, l.creature && [l.creature.def.id, b.atk(l.creature), b.health(l.creature), b.def(l.creature), l.creature.flooped]]) }; });

describe('online duel', () => {
  it('shows the guest the same table and the same moves through whole duels', () => {
    const rings: RingResult[] = ['hit', 'crit', 'miss'];
    let finished = 0, biggest = 0;
    for (let n = 0; n < 24; n++) {
      const i = usable[(n * 5) % usable.length], j = usable[(n * 7 + 3) % usable.length];
      const b = Battle.create(codec.setup(setup(i)), codec.setup(setup(j)), n + 1, undefined, true);
      expect(b.players[1].lanes.map((l) => l.land)).toEqual(setup(j).lands);
      for (let t = 0; t < 120 && b.winner === null; t++) {
        for (let k = 0; k < MAX_MOVES && b.winner === null; k++) {
          const g = mirror(b);
          biggest = Math.max(biggest, JSON.stringify(codec.pack(b, 1)).length);
          expect(look(g, 0)).toEqual(look(b, 1));
          if (b.active === 1) expect(legalActions(g).map(flip)).toEqual(legalActions(b));
          const a = chooseAction(b);
          if (!a) break;
          const checked = b.active === 1 ? checkAction(b, sent(flip(a))) : a;
          expect(checked).toEqual(a);
          b.perform(checked!);
        }
        if (b.winner === null && b.hasBattle) for (const c of b.attackers()) {
          if (b.creatureAt(b.active, c.lane) === c && b.winner === null) b.clash(c, rings[Math.floor(b.random() * 2.4)], rings[Math.floor(b.random() * 3)]);
        }
        if (b.winner !== null) break;
        const next = foeOf(b.active), out = !b.players[next].deck.length;
        b.endTurn();
        if (out) b.bleed(next);
      }
      if (b.winner !== null) { finished++; expect(mirror(b).winner).toBe(foeOf(b.winner)); }
    }
    expect(finished).toBeGreaterThan(20);
    expect(biggest).toBeLessThan(16000);
  });
  it('never tells the guest which cards the host holds or draws next', () => {
    const b = Battle.create(codec.setup(setup(usable[3])), codec.setup(setup(usable[9])), 5, undefined, true), s = codec.pack(b, 1);
    expect(s.players[1].hand.every(([, id]) => id[0] === '?')).toBe(true);
    expect(s.players[1].deck.every(([, id]) => id === '?creature')).toBe(true);
    const order = s.players[0].deck.map(([uid]) => uid);
    expect(order).toEqual([...order].sort((x, y) => x - y));
  });
  it('refuses moves and decks that break the rules', () => {
    const b = Battle.create(codec.setup(setup(usable[0])), codec.setup(setup(usable[1])), 3, 1, true), own = b.players[0].hand[0].uid;
    for (const a of [{ type: 'play', uid: own, lane: 0, picks: [] }, { type: 'play', uid: -5, lane: 0, picks: [] }, { type: 'floop', lane: 99, picks: [] }, { type: 'nonsense' }, null]) expect(checkAction(b, a as unknown as Action)).toBeNull();
    const good = setup(usable[0]), id = Object.keys(good.cards)[0];
    for (const bad of [{ ...good, leader: 'x' }, { ...good, level: 999 }, { ...good, level: 1.5 }, { ...good, lands: ['Corn'] }, { ...good, cards: { [id]: 40 } }, { ...good, cards: { nope: 4 } }, { ...good, cards: {} }, null]) expect(() => codec.setup(bad as WireSetup)).toThrow();
    expect(cleanName('  a\n\u202eb  ')).toBe('a b'); expect(cleanName('')).toBe('Player'); expect(cleanName('x'.repeat(50))).toHaveLength(16);
  });
  it('starts a duel once both are ready, again for a rematch, and reports a goodbye', () => {
    // Like the real connection: what arrives before anyone listens is kept.
    const make = (): Link => { let early: Msg[] | null = [], receive = (m: Msg): void => void early?.push(m); return { send: () => {}, close: () => {}, lost: () => {}, get receive() { return receive; }, set receive(f) { receive = f; const kept = early ?? []; early = null; kept.forEach(f); } }; };
    const ends = [make(), make()];
    ends.forEach((l, i) => { l.send = (m: Msg) => ends[1 - i].receive(sent(m)); });
    const host = new Session({ link: ends[0], host: true }, data), guest = new Session({ link: ends[1], host: false }, data), duels: OnlineDuel[][] = [[], []], gone: string[] = [];
    host.onDuel = (d) => duels[0].push(d); guest.onDuel = (d) => duels[1].push(d); host.onGone = (w) => gone.push(w);
    const start = () => { guest.ready('Guest', setup(usable[1])); host.ready('Host', setup(usable[0])); };
    host.ready('Host', setup(usable[0])); guest.ready('Guest', setup(usable[1]));
    expect(duels.map((d) => d.length)).toEqual([1, 1]);
    expect([duels[0][0].foe, duels[1][0].foe]).toEqual(['Guest', 'Host']);
    expect(look(duels[1][0].battle, 0)).toEqual(look(duels[0][0].battle, 1));
    start();
    expect(duels.map((d) => d.length)).toEqual([2, 2]);
    guest.leave();
    expect(gone).toEqual(['left']);
  });
  it('delivers every relayed message once and in order over a bad line', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, air: (() => void)[] = [], got: string[][] = [[], []];
    const post = (to: number) => (f: string) => { for (let i = 0; i < 2; i++) if (rnd() > 0.4) air.splice(Math.floor(rnd() * (air.length + 1)), 0, () => ends[to].read(f)); };
    const ends: Courier[] = [new Courier(post(1), (m) => got[0].push(m)), new Courier(post(0), (m) => got[1].push(m))];
    const said = [0, 1].map((i) => Array.from({ length: 60 }, (_, n) => `${i}-${n}`));
    for (let n = 0; n < 60; n++) { ends[0].send(said[0][n]); ends[1].send(said[1][n]); air.shift()?.(); }
    for (let k = 0; k < 40; k++) { while (air.length) air.shift()!(); ends.forEach((e) => e.repeat(0)); }
    expect(got).toEqual([said[1], said[0]]);
  });
  it('reads relay packets in whatever pieces they arrive', () => {
    const sizes = [0, 5, 127, 128, 16383, 16384, 70000], seen: number[][] = [], read = splitter((h, b) => seen.push([h, b.length]));
    const all = sizes.flatMap((n) => [...packet(0x30, new Uint8Array(n))]);
    for (let i = 0, step = 1; i < all.length; i += step, step = (step * 7) % 5003) read(Uint8Array.from(all.slice(i, i + step)));
    expect(seen).toEqual(sizes.map((n) => [0x30, n]));
    expect(isPass(newPass())).toBe(true); expect(isPass({ room: '#', key: '' })).toBe(false); expect(isPass(null)).toBe(false);
  });
});
