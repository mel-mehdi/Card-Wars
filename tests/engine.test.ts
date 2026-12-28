import { describe, expect, it } from 'vitest';
import { Battle } from '../src/engine/battle';
import { BUILDINGS, FLOOPS, LEADERS, SPELLS } from '../src/engine/effects';
import { chooseAction, legalActions, MAX_MOVES } from '../src/engine/ai';
import type { CardDef, Creature, Land, Side } from '../src/engine/types';
import { data } from './data';

const lands: Land[] = ['Corn', 'Corn', 'Corn', 'Corn'];
const mk = (over: Partial<CardDef>): CardDef => ({
  id: 'x', name: 'x', type: 'creature', faction: 'Corn', rarity: 1, quality: 'Standard', cost: 1, script: 'DEFBonus', v1: 2, v2: 1,
  desc: '', art: '', sale: 0, atk: 5, def: 10, floop: 1, ...over,
});
function duel(cards: CardDef[] = Array(20).fill(mk({}))): Battle {
  const l = data.leaders[0];
  const b = Battle.create({ leader: l, level: 1, cards, lands }, { leader: l, level: 1, cards, lands }, 7, 0);
  b.players.forEach((p) => (p.mp = 10));
  return b;
}
/** Puts a creature straight onto the board. */
function put(b: Battle, side: Side, lane: number, over: Partial<CardDef> = {}): Creature {
  const c: Creature = {
    uid: 1000 + side * 10 + lane, def: mk(over), side, lane, damage: 0, damageLastTurn: 0, atkMod: 0, defMod: 0, defFactor: 1,
    flooped: false, floopBlocked: false, cantAttack: false, helpless: false, floops: 0, claims: -1,
  };
  b.players[side].lanes[lane].creature = c;
  return c;
}
const build = (b: Battle, side: Side, lane: number, script: string, v1 = 0, v2 = 0) =>
  (b.players[side].lanes[lane].building = { uid: 2000 + side * 10 + lane, def: mk({ type: 'building', script, v1, v2 }), side, lane });

describe('card data', () => {
  it('has an implementation for every script', () => {
    const tables = { creature: Object.keys(FLOOPS), spell: Object.keys(SPELLS), building: BUILDINGS };
    expect(data.cards.filter((c) => !tables[c.type].includes(c.script)).map((c) => `${c.id}:${c.script}`)).toEqual([]);
    expect(data.leaders.filter((l) => !LEADERS[l.script]).map((l) => `${l.id}:${l.script}`)).toEqual([]);
  });
});

describe('turns and magic', () => {
  it('starts with five cards plus a draw, 2 magic, and no battle on turn one', () => {
    const l = data.leaders[0], cards = Array(20).fill(mk({}));
    const b = Battle.create({ leader: l, level: 1, cards, lands }, { leader: l, level: 1, cards, lands }, 7, 0);
    expect([b.players[0].hand.length, b.players[1].hand.length, b.players[0].mp, b.players[1].mp]).toEqual([6, 5, 2, 2]);
    put(b, 0, 0);
    expect(b.hasBattle).toBe(false);
    b.endTurn();
    expect([b.active, b.players[0].mp, b.players[1].mp]).toEqual([1, 3, 2]);
    b.endTurn();
    expect([b.active, b.players[1].mp]).toEqual([0, 3]);
  });
  it('caps magic at ten', () => {
    const b = duel();
    for (let i = 0; i < 40; i++) b.endTurn();
    expect(b.pool).toBe(10);
  });
});

describe('playing cards', () => {
  it('requires the matching landscape and enough magic', () => {
    const b = duel([...Array(20)].map(() => mk({ faction: 'Swamp' }))), card = b.players[0].hand[0];
    expect(b.playableLanes(0, card)).toEqual([]);
    b.players[0].lanes[2].land = 'Swamp';
    expect(b.playableLanes(0, card)).toEqual([2]);
    b.players[0].mp = 0;
    expect(b.playableLanes(0, card)).toEqual([]);
  });
  it('replaces the creature already in the lane', () => {
    const b = duel(), old = put(b, 0, 1);
    b.perform({ type: 'play', uid: b.players[0].hand[0].uid, lane: 1, picks: [] });
    expect(b.players[0].discard[0].uid).toBe(old.uid);
    expect(b.creatureAt(0, 1)!.uid).not.toBe(old.uid);
    expect(b.players[0].mp).toBe(9);
  });
  it('floops once per turn and charges for it', () => {
    const b = duel(), c = put(b, 0, 0);
    b.perform({ type: 'floop', lane: 0, picks: [] });
    expect([b.def(c), b.players[0].mp, b.canFloop(c)]).toEqual([12, 9, false]);
    b.endTurn(); b.endTurn();
    expect(b.canFloop(c)).toBe(true);
  });
});

describe('battle', () => {
  it('deals normal and double damage on the player turn', () => {
    const b = duel(), a = put(b, 0, 0), t = put(b, 1, 0, { def: 40 });
    b.strike(a, 'miss'); expect(b.health(t)).toBe(40);
    b.strike(a, 'hit'); expect(b.health(t)).toBe(35);
    b.strike(a, 'crit'); expect(b.health(t)).toBe(25);
  });
  it('lets the player block and counter on the opponent turn', () => {
    const b = duel(); b.endTurn();
    const a = put(b, 1, 0, { def: 20 }), t = put(b, 0, 0, { def: 20, atk: 3 });
    b.strike(a, 'hit'); expect([b.health(t), b.health(a)]).toEqual([20, 20]);
    b.strike(a, 'crit'); expect([b.health(t), b.health(a)]).toEqual([20, 17]);
    b.strike(a, 'miss'); expect(b.health(t)).toBe(15);
  });
  it('hits the hero through an undefended lane and ends the duel at zero', () => {
    const b = duel(), a = put(b, 0, 0, { atk: 5 }), hp = b.players[1].hp;
    b.strike(a, 'hit'); expect(b.players[1].hp).toBe(hp - 5);
    b.players[1].hp = 3; b.strike(a, 'hit');
    expect(b.winner).toBe(0);
  });
});

describe('buildings', () => {
  it('apply only while standing and swap stats correctly', () => {
    const b = duel(), c = put(b, 0, 0, { atk: 2, def: 9 });
    build(b, 0, 0, 'ATKBonusBuilding', 3); expect(b.atk(c)).toBe(5);
    build(b, 0, 0, 'SwapATKDEFBuilding'); expect([b.atk(c), b.def(c)]).toEqual([9, 2]);
    b.addAtk(c, 1); expect([b.atk(c), b.def(c)]).toEqual([10, 2]);
    b.players[0].lanes[0].building = null; expect([b.atk(c), b.def(c)]).toEqual([2, 10]);
  });
  it('reduce damage and react to deaths', () => {
    const b = duel(), c = put(b, 0, 0, { def: 5 }), hp = b.players[1].hp;
    build(b, 0, 0, 'DamageReduction', 2); b.damage(c, 3); expect(c.damage).toBe(1);
    build(b, 0, 0, 'DamageHeroOnDeath', 4); b.damage(c, 9); b.settle();
    expect([b.creatureAt(0, 0), b.players[1].hp]).toEqual([null, hp - 4]);
  });
});

describe('abilities', () => {
  it('copies a neighbour, including its target choice', () => {
    const b = duel(); put(b, 0, 0, { script: 'FloopAdjacent' }); put(b, 0, 1, { script: 'DamageTarget', v1: 4 });
    const t = put(b, 1, 3);
    expect(b.nextPicks({ type: 'floop', lane: 0, picks: [] })).toEqual([{ kind: 'lane', side: 0, lane: 1 }]);
    b.perform({ type: 'floop', lane: 0, picks: [{ kind: 'lane', side: 0, lane: 1 }, { kind: 'lane', side: 1, lane: 3 }] });
    expect(t.damage).toBe(4);
  });
  it('takes a creature it defeats into hand', () => {
    const b = duel(); put(b, 0, 0, { script: 'DamageAndTakeCard', v1: 50 }); const t = put(b, 1, 0);
    b.players[0].hand.length = 3;
    b.perform({ type: 'floop', lane: 0, picks: [] });
    expect(b.players[0].hand.at(-1)!.uid).toBe(t.uid);
  });
});

/** Total copies of cards; must stay constant whatever the abilities do. */
const total = (b: Battle) => b.players.reduce((n, p, s) => n + p.hand.length + p.deck.length + p.discard.length + b.creatures(s as Side).length + b.buildings(s as Side).length, 0);

describe('every ability', () => {
  it('can be used on a busy board without losing cards', () => {
    const skipped: string[] = [];
    const filler = data.cards.filter((c) => c.type !== 'spell').slice(0, 24);
    const tryOne = (label: string, prepare: (b: Battle) => (a: ReturnType<typeof legalActions>[number]) => boolean) => {
      const b = duel(filler);
      for (const s of [0, 1] as Side[]) {
        const p = b.players[s];
        p.hand.splice(0, 3).forEach((c) => p.discard.push(c));
        p.discard.push({ uid: 500 + s, def: mk({ type: 'spell', script: 'DrawCardsSpell' }) }, { uid: 510 + s, def: mk({ type: 'building', script: 'DEFOnFloop' }) });
        p.hand.push({ uid: 520 + s, def: mk({ type: 'spell', script: 'DrawCardsSpell', cost: 99 }) });
        p.deck.push({ uid: 530 + s, def: mk({ type: 'spell', script: 'DrawCardsSpell' }) });
        p.hp -= 10; p.cooldown = 99; p.floopCount = 2;
        for (const i of s ? [0, 1, 2] : [0, 1]) { const c = put(b, s, i, { script: 'DEFBonus', def: 60 }); c.damage = c.damageLastTurn = 4; }
        build(b, s, 0, 'DEFOnFloop', 1);
      }
      const match = prepare(b), before = total(b), options = legalActions(b).filter(match);
      if (!options.length) skipped.push(label);
      for (const a of options) {
        const t = b.clone(); t.perform(a);
        expect(total(t), label).toBe(before);
        for (const s of [0, 1] as Side[]) for (const c of t.creatures(s)) { expect(Number.isFinite(t.atk(c) + t.def(c)), label).toBe(true); expect(t.creatureAt(s, c.lane)).toBe(c); }
      }
    };
    for (const card of data.cards) tryOne(card.id, (b) => {
      if (card.type === 'spell') { b.players[0].hand.push({ uid: 900, def: card }); b.players[0].mp = 50; return (a) => a.type === 'play' && a.uid === 900; }
      if (card.type === 'building') { b.players[0].hand.push({ uid: 900, def: { ...card, faction: 'Universal' } }); b.players[0].mp = 50; return (a) => a.type === 'play' && a.uid === 900; }
      const c = b.creatureAt(0, 1)!; c.def = { ...card, def: 60 }; b.players[0].mp = 50;
      return (a) => a.type === 'floop' && a.lane === 1;
    });
    for (const l of data.leaders) tryOne(l.id, (b) => {
      b.players[0].leader = l; b.players[0].cooldown = 0;
      if (l.faction) b.creatureAt(0, 0)!.def = mk({ faction: l.faction, def: 60 });
      if (l.cardType) for (const s of [0, 1] as Side[]) b.players[s].hand.push({ uid: 540 + s, def: mk({ type: l.cardType, script: 'DEFOnFloop' }) });
      return (a) => a.type === 'leader';
    });
    const scripts = new Set(skipped.map((id) => data.cards.find((c) => c.id === id)?.script ?? data.leaders.find((l) => l.id === id)!.script));
    // Needs exactly one opposing creature, or a matching faction on the other side.
    for (const s of ['KillLoneOpponent', 'ATKPenaltyFaction', 'DamageTargetFaction', 'DestroyHigherRarity', 'AttackCreaturePlains', 'AttackCreatureSwamp', 'AttackCreatureCotton', 'AttackCreatureSand', 'LandscapeATKBonus', 'DestroyOpponentBuilding', 'ATKBonusAdjacentEmpty', 'ReturnOppnentToHand']) scripts.delete(s);
    expect([...scripts]).toEqual([]);
  });
});

describe('computer opponent', () => {
  it('finishes every quest deck against the starter deck', () => {
    const by = new Map(data.cards.map((c) => [c.id, c])), hero = new Map(data.leaders.map((l) => [l.id, l]));
    const cards = (id: string) => Object.entries(data.decks[id].cards).flatMap(([c, n]) => Array<CardDef>(n).fill(by.get(c)!));
    let slowest = 0; const wins: string[] = [];
    data.quests.forEach((q, n) => {
      const b = Battle.create(
        { leader: data.leaders[0], level: 1 + Math.floor(n / 4), cards: cards(n < 5 ? 'PlayerDeck1' : data.quests[n - 1].deck), lands: data.decks[n < 5 ? 'PlayerDeck1' : data.quests[n - 1].deck].lands },
        { leader: hero.get(q.leader)!, level: q.level, cards: cards(q.deck), lands: data.decks[q.deck].lands }, n + 1);
      const size = total(b);
      while (b.winner === null) {
        if (b.turn > 400) throw new Error(`quest ${q.id} never ends`);
        const p = b.players[b.active];
        if (!p.deck.length && b.turn > 2) b.bleed(b.active);
        for (let i = 0; i < MAX_MOVES; i++) {
          const t0 = performance.now(), a = chooseAction(b); slowest = Math.max(slowest, performance.now() - t0);
          if (!a) break; b.perform(a);
        }
        if (b.hasBattle && b.winner === null) for (const c of b.attackers()) if (b.creatureAt(c.side, c.lane) === c && b.winner === null) b.strike(c, b.active === 0 ? 'hit' : b.random() < 0.2 ? 'hit' : 'miss');
        expect(total(b)).toBe(size);
        b.endTurn();
      }
      wins.push(b.winner === 0 ? '1' : '0');
    });
    console.log(`player wins ${wins.filter((w) => w === '1').length}/${wins.length}, slowest AI decision ${slowest.toFixed(1)} ms`);
  }, 60000);
});
