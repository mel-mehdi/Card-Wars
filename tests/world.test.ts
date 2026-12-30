import { describe, expect, it } from 'vitest';
import { Profile } from '../src/meta/save';
import { CHESTS, CLIMB, DUELISTS, HALF, island, STEP, WADE, WILDS } from '../src/world/land';
import { foeAt, foes, offer, suggested, tableOf, wildAt } from '../src/world/life';
import { data } from './data';

const land = island(), of = (kind: string) => land.spots.filter((s) => s.kind === kind);

describe('island', () => {
  it('has a full set of places to visit in every region', () => {
    for (let i = 0; i < 8; i++) {
      const here = land.spots.filter((s) => s.region === i), n = (k: string) => here.filter((s) => s.kind === k).length;
      expect([land.regions[i].place, n('stone'), n('duel'), n('chest'), n('wild'), n('landmark')]).toEqual([land.regions[i].place, 1, DUELISTS, CHESTS, WILDS, 1]);
    }
    expect([of('shop').length, of('forge').length, new Set(land.spots.map((s) => s.id)).size]).toEqual([1, 1, land.spots.length]);
  });
  it('can be crossed on foot to every place', () => {
    const missed = land.spots.filter((s) => { const k = Math.round((s.z + HALF) / STEP) * 401 + Math.round((s.x + HALF) / STEP); return !land.reach[k]; });
    expect(missed.map((s) => s.id)).toEqual([]);
  });
  it('keeps roads dry and easy to climb', () => {
    for (const { points } of land.roads) for (let k = 1; k < points.length; k++) {
      const a = points[k - 1], b = points[k], ya = land.ground(a.x, a.z), yb = land.ground(b.x, b.z);
      expect(Math.min(ya, yb)).toBeGreaterThan(WADE);
      expect(Math.abs(ya - yb) / Math.hypot(a.x - b.x, a.z - b.z)).toBeLessThan(CLIMB);
    }
  });
  it('is surrounded by sea', () => { for (let a = 0; a < 6.28; a += 0.1) expect(land.ground(Math.cos(a) * 630, Math.sin(a) * 630)).toBeLessThan(-3); });
  it('leaves room between places', () => {
    const near = land.spots.flatMap((a, i) => land.spots.slice(i + 1).filter((b) => Math.hypot(a.x - b.x, a.z - b.z) < 11).map((b) => `${a.id} ${b.id}`));
    expect(near).toEqual([]);
  });
});

describe('open world', () => {
  it('seats all 40 heroes with their duels', () => {
    const all = foes(data), seated = of('duel').map((s) => foeAt(data, s));
    expect(all.length).toBe(40);
    expect(new Set(seated).size).toBe(40);
    for (const f of all) { expect(f.length).toBe(3); expect(tableOf(data, f)).toBeDefined(); }
  });
  it('offers duels in order and any hero from the start', () => {
    const p = new Profile(data, null), last = foes(data).at(-1)!;
    expect(suggested(p)![0].id).toBe(1);
    expect(offer(p, last)).toBe(last[0]);
    p.save.stars[last[0].id] = 2;
    expect(offer(p, last)).toBe(last[1]);
    expect([p.unlocked(last[0]), p.unlocked(data.quests[1])]).toEqual([true, false]);
    p.save.stars[last[1].id] = 1; p.save.stars[last[2].id] = 3;
    expect(offer(p, last)).toBe(last[1]);
  });
  it('gives every chest once', () => {
    const p = new Profile(data, null, () => 0.1), id = of('chest')[0].id, coins = p.save.coins, r = p.loot(id, 0)!;
    expect(r.coins).toBeGreaterThan(0); expect(p.save.coins).toBe(coins + r.coins); expect(r.card).not.toBeNull();
    expect(p.loot(id, 0)).toBeNull();
  });
  it('moves another kind into a home after a creature is befriended', () => {
    const p = new Profile(data, null), home = of('wild')[0], c = wildAt(data, home, 0), had = p.save.cards[c.id] ?? 0;
    p.befriend(home.id, c, 100);
    expect(p.save.cards[c.id]).toBe(had + 1);
    expect(p.save.world.homes[home.id]).toEqual([1, p.save.world.clock + 100]);
    expect(wildAt(data, home, 1).id).not.toBe(c.id);
    p.scare(home.id, 5);
    expect(p.save.world.homes[home.id][0]).toBe(1);
  });
  it('puts six different creatures in each region at a time', () => {
    for (let i = 0; i < 8; i++) for (const moved of [0, 1, 5]) expect(new Set(of('wild').filter((s) => s.region === i).map((s) => wildAt(data, s, moved).id)).size).toBe(WILDS);
  });
  it('rests until a time of day without bringing creatures back sooner', () => {
    const p = new Profile(data, null), w = p.save.world, home = of('wild')[0].id;
    w.clock = 700; p.scare(home, 45); p.rest(0.58, 600);
    expect((w.clock / 600) % 1).toBeCloseTo(0.58); expect(w.clock).toBeGreaterThan(700); expect(w.homes[home][1] - w.clock).toBeCloseTo(45);
    const before = w.clock; p.rest(0.1, 600); expect(w.clock).toBeGreaterThan(before); expect((w.clock / 600) % 1).toBeCloseTo(0.1);
  });
  it('pays for a fully explored place once', () => { const p = new Profile(data, null), g = p.save.gems; p.explore('Ice', 5); p.explore('Ice', 5); expect(p.save.gems).toBe(g + 5); });
  it('adds the world to an older save and keeps its progress', () => {
    const m = new Map<string, string>(), store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }, p = new Profile(data, store);
    p.save.coins = 9; delete (p.save as Partial<typeof p.save>).world; p.persist();
    const again = new Profile(data, store).save;
    expect([again.coins, again.world.at, again.world.chests]).toEqual([9, null, []]);
  });
});
