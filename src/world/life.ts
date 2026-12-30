import type { CardDef, GameData, QuestDef } from '../engine/types';
import type { Profile } from '../meta/save';
import { DUELISTS, island, type Spot } from './land';
import { dice } from './noise';

/** Seconds of play in one day of the open world. */
export const DAY = 600;
/** How long a befriended creature's home stays empty, and one that ran away from you. */
export const REST = DAY * 1.5, SULK = 45;

/** The duels of one hero in one place, easiest first. */
export type Foe = QuestDef[];
const known = new WeakMap<GameData, Foe[]>();
export function foes(data: GameData): Foe[] {
  let all = known.get(data);
  if (!all) {
    all = [];
    for (const q of data.quests) { const last = all.at(-1); if (last && last[0].leader === q.leader && last[0].place === q.place) last.push(q); else all.push([q]); }
    known.set(data, all);
  }
  return all;
}
/** Who sits at a table. */
export function foeAt(data: GameData, s: Spot): Foe | undefined {
  const { place } = island().regions[s.region];
  return foes(data).filter((f) => f[0].place === place).slice(0, DUELISTS)[s.slot];
}
export const tableOf = (data: GameData, foe: Foe): Spot | undefined => island().spots.find((s) => s.kind === 'duel' && foeAt(data, s) === foe);
/** The duel a hero offers: the first one not won yet, otherwise the one with the fewest stars. */
export const offer = (p: Profile, foe: Foe): QuestDef => foe.find((q) => !p.stars(q)) ?? foe.reduce((a, b) => (p.stars(b) < p.stars(a) ? b : a));
/** The easiest hero who still has a duel to lose. */
export const suggested = (p: Profile): Foe | undefined => foes(p.data).filter((f) => f.some((q) => !p.stars(q))).sort((a, b) => offer(p, a).level - offer(p, b).level || a[0].id - b[0].id)[0];
export const placeName = (data: GameData, place: string): string => data.quests.find((q) => q.place === place)?.placeName ?? place;

const pools = new WeakMap<GameData, CardDef[][]>();
/** The creature living at a home. After it leaves with a friend, another kind moves in. Rarer kinds live further along the campaign. */
export function wildAt(data: GameData, s: Spot, moved: number): CardDef {
  let all = pools.get(data);
  if (!all) {
    all = island().regions.map((r, i) => {
      const roll = dice(i * 131 + 7), top = 2 + Math.ceil(i / 2);
      return data.cards.filter((c) => c.type === 'creature' && c.quality === 'Standard' && c.faction === r.land && c.rarity <= top).map((c): [number, CardDef] => [roll() + c.rarity * 0.12, c]).sort((a, b) => a[0] - b[0]).map(([, c]) => c);
    });
    pools.set(data, all);
  }
  const pool = all[s.region];
  return pool[(s.slot + moved * 6) % pool.length];
}
