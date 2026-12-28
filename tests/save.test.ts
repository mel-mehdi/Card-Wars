import { describe, expect, it } from 'vitest';
import { Profile } from '../src/meta/save';
import type { Stats } from '../src/engine/types';
import { data } from './data';
const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };
const stats = (o: Partial<Stats> = {}): Stats => ({ turns: 5, defeated: 6, lost: 0, hpLost: 0, floops: 0, points: 5, maxPoints: 1, types: new Set(['creature']), factions: new Set(['Corn']), ...o });

describe('profile', () => {
  it('starts with a legal deck and only quest one open', () => {
    const p = new Profile(data, null);
    expect(p.deckProblem()).toBeNull();
    expect(data.quests.filter((q) => p.unlocked(q)).map((q) => q.id)).toEqual([1]);
  });
  it('rewards a win, unlocks the next quest and survives a reload', () => {
    const store = memory(), p = new Profile(data, store, () => 0);
    const r = p.finish(data.quests[0], true, stats());
    expect(r.stars).toBeGreaterThan(0); expect(r.gems).toBe(r.stars);
    expect(p.finish(data.quests[0], true, stats()).gems).toBe(0);
    const again = new Profile(data, store);
    expect(again.save).toEqual(p.save);
    expect(again.unlocked(data.quests[1])).toBe(true);
  });
  it('drops cards at the listed fractional chance', () => {
    const run = (roll: number) => new Profile(data, null, () => roll).finish(data.quests[2], true, stats({ defeated: 8 })).cards.length;
    expect([run(0), run(0.4), run(0.6)]).toEqual([3, 1, 0]);
  });
  it('gives nothing for a loss', () => {
    const p = new Profile(data, null), before = structuredClone(p.save);
    p.finish(data.quests[0], false, stats());
    expect(p.save).toEqual(before);
  });
  it('charges for chests and refuses when broke', () => {
    const p = new Profile(data, null);
    p.save.coins = p.chestPrice('Normal');
    expect(p.openChest('Normal')).not.toBeNull();
    expect([p.save.coins, p.openChest('Normal')]).toEqual([0, null]);
  });
  it('never sells cards that a deck uses', () => {
    const p = new Profile(data, null), id = Object.keys(p.deck.cards)[0];
    expect(p.sell(id)).toBe(false);
    p.gain(id);
    expect([p.sell(id), p.sell(id)]).toEqual([true, false]);
  });
  it('forges only with spare parts', () => {
    const p = new Profile(data, null), r = data.recipes.find((x) => !x.quest)!;
    p.save.coins = r.cost;
    expect(p.forge(r)).toBe(false);
    r.parts.forEach(([id, n]) => { for (let i = 0; i < n; i++) p.gain(id); });
    expect(p.forge(r)).toBe(true);
    expect(p.save.cards[r.card]).toBeGreaterThan(0);
  });
  it('gives a save from before the 3D board the new setting and keeps the rest', () => {
    const store = memory(), p = new Profile(data, store);
    p.save.coins = 67; p.save.settings = { sound: false, auto: true, relaxed: false } as typeof p.save.settings; p.persist();
    const again = new Profile(data, store).save;
    expect(again.coins).toBe(67);
    expect(again.settings).toEqual({ sound: false, auto: true, relaxed: false, board3d: true });
  });
  it('refuses a corrupt save', () => { expect(new Profile(data, { getItem: () => '{oops', setItem() {} }).save.version).toBe(1); });
});
