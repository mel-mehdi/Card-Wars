import { CARD_TYPES, FACTIONS, MAX_HAND, type Building, type CardDef, type CardType, type Creature, type LeaderDef, type Pick, type Side } from './types';
import type { Battle } from './battle';

/** Everything an ability needs: who is acting, its printed values, and chosen targets. */
export interface Ctx {
  b: Battle; me: Side; foe: Side; v1: number; v2: number; picks: Pick[];
  self?: Creature; def?: CardDef; leader?: LeaderDef;
}
export interface Effect {
  can(c: Ctx): boolean;
  /** Options for the next target, or null once enough have been picked. */
  next?(c: Ctx): Pick[] | null;
  run(c: Ctx): void;
}
type Table = Record<string, Effect>;
type Num = (c: Ctx) => number;
type On = (c: Ctx, t: Creature) => void;

// ---- lookups ----
const own = (c: Ctx) => c.b.creatures(c.me);
const foes = (c: Ctx) => c.b.creatures(c.foe);
const opp = (c: Ctx) => c.b.opposite(c.self!);
const adj = (c: Ctx) => c.b.adjacent(c.self!);
const hurt = (t: Creature) => t.damage > 0;
const v1: Num = (c) => c.v1;
const v2: Num = (c) => c.v2;
const hand: Num = (c) => c.b.players[c.me].hand.length;
/** Creatures flooped earlier this turn, not counting the one resolving now. */
const floopsBefore: Num = (c) => c.b.players[c.me].floopCount - 1;
const flooped = (c: Ctx) => c.b.players[c.me].floopCount > 0;
const times = (n: Num): Num => (c) => c.v1 * n(c);
const canDraw = (c: Ctx) => c.b.players[c.me].hand.length < MAX_HAND && c.b.players[c.me].deck.length > 0;
const heroHurt = (c: Ctx) => c.b.players[c.me].hp < c.b.players[c.me].maxHp;
const at = (t: { side: Side; lane: number }): Pick => ({ kind: 'lane', side: t.side, lane: t.lane });
const picked = (c: Ctx, i = 0): Creature => { const p = c.picks[i] as Extract<Pick, { kind: 'lane' }>; return c.b.creatureAt(p.side, p.lane)!; };
const pickedLane = (c: Ctx, i = 0) => c.picks[i] as Extract<Pick, { kind: 'lane' }>;

// ---- things done to a creature ----
const dmg = (n: Num): On => (c, t) => c.b.damage(t, n(c));
const heal = (n: Num): On => (c, t) => c.b.heal(t, n(c));
const atk = (n: Num): On => (c, t) => c.b.addAtk(t, n(c));
const def = (n: Num): On => (c, t) => c.b.addDef(t, n(c));
const neg = (n: Num): Num => (c) => -n(c);
const healAll: On = (c, t) => c.b.heal(t, t.damage);
const all = (...fs: On[]): On => (c, t) => fs.forEach((f) => f(c, t));

// ---- shapes: who is affected and when the ability may be used ----
const always = () => true;
const self = (f: On, can: (c: Ctx) => boolean = always): Effect => ({ can, run: (c) => f(c, c.self!) });
const opposing = (f: On, can: (c: Ctx, t: Creature) => boolean = always): Effect =>
  ({ can: (c) => { const t = opp(c); return !!t && can(c, t); }, run: (c) => f(c, opp(c)!) });
const each = (who: (c: Ctx) => Creature[], f: On, can: (c: Ctx) => boolean = (c) => who(c).length > 0): Effect =>
  ({ can, run: (c) => who(c).forEach((t) => f(c, t)) });
const target = (who: (c: Ctx) => Creature[], f: On, ok: (t: Creature, c: Ctx) => boolean = always, can: (c: Ctx) => boolean = always): Effect => {
  const options = (c: Ctx) => who(c).filter((t) => ok(t, c)).map(at);
  return { can: (c) => can(c) && options(c).length > 0, next: (c) => (c.picks.length ? null : options(c)), run: (c) => f(c, picked(c)) };
};
const act = (run: (c: Ctx) => void, can: (c: Ctx) => boolean = always): Effect => ({ can, run });
const selfAnd = (who: (c: Ctx) => Creature[]) => (c: Ctx) => [c.self!, ...who(c)];
const sacrificed = (e: Effect): Effect => ({ ...e, run: (c) => { e.run(c); c.b.toDiscard(c.self!); } });
const fromPile = (type: (c: Ctx) => CardType | null, limitHand = true): Effect => {
  const options = (c: Ctx): Pick[] => c.b.players[c.me].discard.filter((x) => !type(c) || x.def.type === type(c)).map((x) => ({ kind: 'discard', uid: x.uid }));
  return {
    can: (c) => (!limitHand || hand(c) < MAX_HAND) && options(c).length > 0,
    next: (c) => (c.picks.length ? null : options(c)),
    run: (c) => c.b.fromDiscard(c.me, (c.picks[0] as Extract<Pick, { kind: 'discard' }>).uid),
  };
};
const type1 = (c: Ctx) => CARD_TYPES[c.v1];
const inPlay = (c: Ctx, side: Side, type: CardType): (Creature | Building)[] => (type === 'building' ? c.b.buildings(side) : c.b.creatures(side));
const inLane = (c: Ctx, p: { side: Side; lane: number }, type: CardType) => { const l = c.b.players[p.side].lanes[p.lane]; return type === 'building' ? l.building : l.creature; };

/** Creature abilities, keyed by the script name used in the card data. */
export const FLOOPS: Table = {
  // attack / defense changes
  ATKBonus: self(atk(v1)),
  ATKBonusAdjacentEmpty: self(atk(times((c) => 2 - adj(c).length - edge(c))), (c) => 2 - adj(c).length - edge(c) > 0),
  ATKBonusAll: each(own, atk(v1)),
  ATKBonusDamageSelf: self(all(dmg(v1), atk(v2)), (c) => c.b.health(c.self!) > c.v1),
  ATKBonusFloopCount: self((c, t) => { t.floops++; c.b.addAtk(t, t.floops); }),
  ATKBonusFloopTurn: self(atk(times(floopsBefore)), flooped),
  ATKBonusForBuilding: target(own, atk(times((c) => c.b.buildings(c.me).length)), always, (c) => c.b.buildings(c.me).length > 0),
  ATKDEFBonus: self(all(atk(v1), def(v2))),
  ATKHealBonus: self(all(atk(v1), heal(v2))),
  AdjacentATKBonus: each(adj, atk(v1)),
  AdjacentDEFBonus: each(adj, def(v1)),
  BonusATKTarget: target(own, atk(v1)),
  BonusDEFTarget: target(own, def(v1)),
  CardsATKBonus: self(atk(times(hand)), (c) => hand(c) > 0),
  CreatureDEFBonus: self(def(times((c) => own(c).length))),
  DEFBonus: self(def(v1)),
  DEFBonusBuildings: each(own, def(times((c) => c.b.buildings(c.me).length)), (c) => c.b.buildings(c.me).length > 0),
  DEFBonusCreatures: each(own, def(v1)),
  DEFBonusRandom: act((c) => c.b.addDef(c.b.choose([...own(c), ...foes(c)]), c.v1)),
  DEFPenaltyATKBonusAdjacent: each(adj, all(def(neg(v1)), atk(v2)), (c) => adj(c).some((t) => c.b.health(t) > c.v1)),
  DrainAdjacentDEFAddATKBonus: { can: (c) => adj(c).length > 0, run: (c) => { c.b.addAtk(c.self!, c.v2); adj(c).forEach((t) => c.b.addDef(t, -c.v1)); } },
  LandscapeATKBonus: self(atk(times((c) => c.b.landCount(c.me, FACTIONS[c.v2]))), (c) => c.b.landCount(c.me, FACTIONS[c.v2]) > 0),
  RaiseDEFFloop: target(own, def(times(floopsBefore)), always, flooped),
  SelfAndAdjacentATKBonus: each(selfAnd(adj), atk(v1)),
  SelfAndAdjacentDEFBonus: each(selfAnd(adj), def(v1)),

  // weakening opponents
  ATKPenaltyCreatures: opposing(atk(neg(times((c) => foes(c).length)))),
  ATKPenaltyFaction: each((c) => foes(c).filter((t) => t.def.faction === FACTIONS[c.v1]), atk(neg(v2))),
  ATKPenaltySacrifice: sacrificed(opposing(atk(neg(v1)))),
  DEFPenaltyDamageSelf: opposing((c, t) => { c.b.damage(c.self!, c.v1); c.b.addDef(t, -c.v2); }),
  DrainOpponentATKLowerSelfDEF: opposing((c, t) => {
    const a = c.b.atk(t), n = a === 1 ? 1 : Math.floor(a / 2);
    c.b.addAtk(c.self!, n); c.b.addDef(c.self!, -n); c.b.addAtk(t, -n);
  }, (c, t) => c.b.atk(t) > 0),
  EqualizeATK: opposing((c, t) => c.b.setAtk(t, c.b.atk(c.self!))),
  LowerATKAll: each(foes, atk(neg(v1))),
  LowerATKBonusATK: opposing((c, t) => { c.b.addAtk(t, -c.v1); c.b.addAtk(c.self!, c.v2); }),
  LowerATKByATK: opposing(atk((c) => -c.b.atk(c.self!))),
  LowerATKOpponent: opposing(atk(neg(v1))),
  LowerATKOpponentCards: opposing(atk((c) => -c.v1 * c.b.players[c.foe].hand.length)),
  LowerATKTarget: target(foes, atk(neg(v1))),
  LowerAllATKSacrifice: sacrificed(each(foes, atk(neg(v1)))),
  LowerDEFAll: each(foes, def(neg(v1))),
  LowerDEFByATK: opposing(def((c) => -c.b.atk(c.self!))),
  LowerDEFFloop: target(foes, def(neg(times(floopsBefore))), always, flooped),
  LowerDEFOpponent: opposing(def(neg(v1))),
  LowerDEFTarget: target(foes, def(neg(v1))),

  // damage
  DamageAll: each(foes, dmg(v1)),
  DamageAllDamageOne: { can: (c) => foes(c).length > 0, run: (c) => { foes(c).forEach((t) => c.b.damage(t, c.v1)); c.b.damage(c.self!, c.v2); } },
  DamageAllHealAll: act((c) => { own(c).forEach((t) => c.b.heal(t, c.v2)); foes(c).forEach((t) => c.b.damage(t, c.v1)); }),
  DamageAndDiscard: sacrificed(opposing(dmg(v1))),
  DamageAndTakeCard: opposing((c, t) => { c.self!.claims = c.b.health(t) <= c.v1 ? t.uid : -1; c.b.damage(t, c.v1); }, (c) => hand(c) < MAX_HAND),
  DamageHero: act((c) => c.b.hitHero(c.foe, c.v1)),
  DamageHeroCards: act((c) => c.b.hitHero(c.foe, c.v1 * hand(c))),
  DamageHeroFloop: act((c) => c.b.hitHero(c.foe, c.v1 * floopsBefore(c)), flooped),
  DamageOpponent: opposing(dmg(v1)),
  DamageOpponentAdjacents: opposing((c, t) => [t, ...c.b.adjacent(t)].forEach((x) => c.b.damage(x, c.v1))),
  DamageOpponentAndHero: act((c) => { const t = opp(c); if (t) c.b.damage(t, c.v1); c.b.hitHero(c.foe, c.v1); }),
  DamageOpponentAndSelf: opposing((c, t) => { c.b.damage(t, c.v1); c.b.damage(c.self!, c.v2); }),
  DamageOpponentCards: opposing(dmg(times(hand))),
  DamageOpponentDEF: opposing(dmg((c) => c.b.def(c.self!))),
  DamageOpponentDamage: opposing(dmg((c) => c.self!.damage)),
  DamageOpponentDiscardPile: opposing(dmg(times((c) => Math.floor(c.b.players[c.me].discard.length / c.v2))), (c) => c.b.players[c.me].discard.length >= c.v2),
  DamageOpponentDiscardedCreatures: opposing(dmg(times(deadFoes)), (c) => deadFoes(c) > 0),
  DamageOpponentFloop: opposing(dmg(times(floopsBefore)), flooped),
  DamageOpponentHealSelf: { can: (c) => !!opp(c) || hurt(c.self!), run: (c) => { const t = opp(c); if (t) c.b.damage(t, c.v1); c.b.heal(c.self!, c.v2); } },
  DamageOpponentIfDamagedLastTurn: opposing(dmg((c) => (c.self!.damageLastTurn * c.v1) / 100), (c) => c.self!.damageLastTurn > 0),
  DamageOpponentLandscapeVariety: opposing(dmg(times((c) => c.b.landKinds(c.me)))),
  DamageOpponentLowerATK: opposing(all(dmg(v1), atk(neg(v2)))),
  DamageOpponentMyBuildings: opposing(dmg(times((c) => c.b.buildings(c.me).length)), (c) => c.b.buildings(c.me).length > 0),
  DamageOpponentRarity: opposing((c, t) => c.b.damage(t, c.v1 * t.def.rarity)),
  DamageOpponentTheirBuildings: opposing(dmg(times((c) => c.b.buildings(c.foe).length)), (c) => c.b.buildings(c.foe).length > 0),
  DamageRandom: act((c) => c.b.damage(c.b.choose([...foes(c), ...own(c)]), c.v1), (c) => foes(c).length > 0),
  DamageTarget: target(foes, dmg(v1)),
  DamageTargetFaction: target(foes, dmg(v1), (t, c) => t.def.faction === FACTIONS[c.v2]),
  DamageTargetHealSelf: {
    can: (c) => foes(c).length > 0 || hurt(c.self!),
    next: (c) => (c.picks.length || !foes(c).length ? null : foes(c).map(at)),
    run: (c) => { if (c.picks.length) c.b.damage(picked(c), c.v1); c.b.heal(c.self!, c.v2); },
  },

  // healing
  ConvertOpponentAttToHP: opposing((c, t) => c.b.heal(c.self!, c.b.atk(t))),
  DamageOneHealAll: act((c) => own(c).forEach((t) => (t.uid === c.self!.uid ? c.b.damage(t, c.v2) : c.b.heal(t, c.v1)))),
  HealAdjacent: each(adj, heal(v1), (c) => adj(c).some(hurt)),
  HealAdjacentDEFAndDiscard: sacrificed(each(adj, heal((c) => c.b.def(c.self!)), (c) => adj(c).some(hurt))),
  HealAdjacentDamage: each(adj, heal((c) => c.self!.damage), (c) => adj(c).some(hurt)),
  HealAll: each(own, heal(v1), (c) => own(c).some(hurt)),
  HealAllSacrifice: sacrificed(each(own, healAll, (c) => own(c).some((t) => t.uid !== c.self!.uid && hurt(t)))),
  HealHero: act((c) => c.b.hitHero(c.me, -c.v1), heroHurt),
  HealHeroATK: act((c) => c.b.hitHero(c.me, -c.b.atk(c.self!)), heroHurt),
  HealHeroFloop: act((c) => c.b.hitHero(c.me, -c.v1 * floopsBefore(c)), (c) => heroHurt(c) && flooped(c)),
  HealRandom: act((c) => c.b.heal(c.b.choose([...own(c), ...foes(c)].filter(hurt)), c.v1), (c) => own(c).some(hurt)),
  HealSelf: self(healAll, (c) => hurt(c.self!)),
  HealSelfAndAdjacent: each(selfAnd(adj), heal(v1), (c) => selfAnd(adj)(c).some(hurt)),
  HealTarget: target(own, heal(v1), hurt),
  HealTargetAdjacent: target(own, (c, t) => [t, ...c.b.adjacent(t)].forEach((x) => c.b.heal(x, c.v1)), (t, c) => hurt(t) || c.b.adjacent(t).some(hurt)),
  HealTargetAll: target(own, healAll, hurt),
  HealTargetBuildings: target(own, heal(times((c) => c.b.buildings(c.me).length)), hurt, (c) => c.b.buildings(c.me).length > 0),
  HealTargetCards: target(own, heal(times(hand)), hurt, (c) => hand(c) > 0),
  HealTargetFloop: target(own, heal(times(floopsBefore)), hurt, flooped),
  HealTargetLandscapes: target(own, heal(times((c) => c.b.landKinds(c.me))), hurt),
  ResetSelf: self((c, t) => c.b.resetStats(t), (c) => changed(c.self!)),
  ResetTarget: target(own, (c, t) => c.b.resetStats(t), changed),

  // control
  BlockFloop: opposing((_, t) => { t.floopBlocked = true; }, (_, t) => !t.floopBlocked),
  BlockFloopTarget: target(foes, (_, t) => { t.floopBlocked = true; }, (t) => !t.floopBlocked),
  BlockSummon: act((c) => { c.b.players[c.foe].lanes[c.self!.lane].disabled = true; }, (c) => !c.b.players[c.foe].lanes[c.self!.lane].disabled),
  DestroyOpponentBuilding: act((c) => c.b.toDiscard(oppBuilding(c)!), (c) => !!oppBuilding(c)),
  HelplessOpponent: opposing((_, t) => { t.helpless = true; }),
  Protection: opposing((_, t) => { t.cantAttack = true; }, (_, t) => !t.cantAttack),
  ReturnOppnentToHand: act((c) => c.b.toHand(oppCard(c)!), (c) => !!oppCard(c)),
  ReturnTargetToHand: {
    can: (c) => inPlay(c, c.foe, type1(c)).length > 0,
    next: (c) => (c.picks.length ? null : inPlay(c, c.foe, type1(c)).map(at)),
    run: (c) => c.b.toHand(inLane(c, pickedLane(c), type1(c))!),
  },

  // cards, magic and the battle ring
  DrawCards: act((c) => c.b.draw(c.me, c.v1), canDraw),
  DrawCardsSacrifice: sacrificed(act((c) => c.b.draw(c.me, c.v1), canDraw)),
  DrawCardsTake: act((c) => { c.b.toHand(c.self!, true); c.b.draw(c.me, c.v1); }, canDraw),
  GainActionPoints: act((c) => { c.b.players[c.me].bonusMp += c.v1; }),
  IncreaseCritArea: act((c) => { c.b.players[c.me].ring.crit = c.v1 / 100; }, (c) => !c.b.players[c.me].ring.crit),
  IncreaseDefenseArea: act((c) => { c.b.players[c.me].ring.block = c.v1 / 100; }, (c) => !c.b.players[c.me].ring.block),
  IncreaseDefenseCritArea: act((c) => { c.b.players[c.me].ring.counter = c.v1 / 100; }, (c) => !c.b.players[c.me].ring.counter),
  IncreaseFloopCost: act((c) => { c.b.players[c.foe].floopMod += c.v1; }),
  LowerFloopCost: act((c) => { c.b.players[c.me].floopMod -= c.v1; }),
  LowerMP: act((c) => c.b.addMp(c.foe, -c.v1)),
  RandomDiscardCard: act((c) => c.b.fromDiscard(c.me, c.b.choose(c.b.players[c.me].discard).uid), (c) => hand(c) < MAX_HAND && c.b.players[c.me].discard.length > 0),
  ReturnDiscardCard: fromPile(type1),
  ReturnHandsDrawCardsAddMP: act((c) => { c.b.players[c.me].extraMp = c.v2; c.b.reshuffleHand(c.me, c.v1); }, (c) => !c.b.players[c.me].extraMp),
  SacrificeForMP: sacrificed(act((c) => c.b.addMp(c.me, c.v1))),
  ShuffleHand: act((c) => c.b.reshuffleHand(c.me, 5)),
  FloopAdjacent: {
    can: (c) => copyable(c).length > 0,
    next: (c) => (c.picks.length ? FLOOPS[picked(c).def.script].next?.(borrowed(c)) ?? null : copyable(c).map(at)),
    run: (c) => FLOOPS[picked(c).def.script].run(borrowed(c)),
  },
};

function edge(c: Ctx): number { return c.self!.lane === 0 || c.self!.lane === 3 ? 1 : 0; }
function deadFoes(c: Ctx): number { return c.b.players[c.foe].discard.filter((x) => x.def.type === 'creature').length; }
function changed(t: Creature): boolean { return t.damage > 0 || t.atkMod !== 0 || t.defMod !== 0; }
function oppBuilding(c: Ctx): Building | null { return c.b.players[c.foe].lanes[c.self!.lane].building; }
function oppCard(c: Ctx) { return inLane(c, { side: c.foe, lane: c.self!.lane }, type1(c)); }
function copyable(c: Ctx): Creature[] { return adj(c).filter((t) => t.def.script !== 'FloopAdjacent' && c.b.abilityReady(t)); }
function borrowed(c: Ctx): Ctx { const t = picked(c); return { ...c, self: t, def: t.def, v1: t.def.v1, v2: t.def.v2, picks: c.picks.slice(1) }; }

// ---- spells ----
const anyone = (c: Ctx) => [...own(c), ...foes(c)];
const attackWith = target(own, (c, t) => c.b.damage(c.b.opposite(t)!, c.b.atk(t), t), (t, c) => t.def.faction === FACTIONS[c.v1] && !!c.b.opposite(t));
const block = (type: CardType): Effect => act((c) => { c.b.players[c.foe].blocked[type] = true; });
const sacrifice = (then: (c: Ctx) => void, can: (c: Ctx) => boolean = always): Effect => ({
  can: (c) => can(c) && inPlay(c, c.me, type1(c)).length > 0,
  next: (c) => (c.picks.length ? null : inPlay(c, c.me, type1(c)).map(at)),
  run: (c) => { c.b.toDiscard(inLane(c, pickedLane(c), type1(c))!); then(c); },
});
const moveBuilding = (who: (c: Ctx) => Side): Effect => {
  const lanes = (c: Ctx, full: boolean): Pick[] => c.b.players[who(c)].lanes.flatMap((l, lane) => (!!l.building === full ? at({ side: who(c), lane }) : []));
  return {
    can: (c) => lanes(c, true).length > 0 && lanes(c, false).length > 0,
    next: (c) => (c.picks.length > 1 ? null : lanes(c, c.picks.length === 0)),
    run: (c) => c.b.moveBuilding(who(c), pickedLane(c).lane, pickedLane(c, 1).lane),
  };
};
const rarity = (ok: (t: Creature, c: Ctx) => boolean) => each((c) => foes(c).filter((t) => ok(t, c)), (c, t) => c.b.destroy(t));
const discount = (type: CardType | null, amount: Num): Effect => act((c) => { c.b.players[c.me].discounts.push({ type, faction: null, amount: amount(c) }); }, (c) => hand(c) > 1);

export const SPELLS: Table = {
  ActionPointCreatures: act((c) => c.b.addMp(c.me, own(c).length), (c) => own(c).length > 0),
  ActionPointLandscapes: act((c) => c.b.addMp(c.me, c.b.landKinds(0, 1))),
  AttackCreatureCorn: attackWith, AttackCreatureCotton: attackWith, AttackCreaturePlains: attackWith,
  AttackCreatureSand: attackWith, AttackCreatureSwamp: attackWith,
  AttackSelf: target(foes, (c, t) => c.b.damage(t, c.b.atk(t))),
  BlockCardBuilding: block('building'), BlockCardCreature: block('creature'), BlockCardSpell: block('spell'),
  BlockTargetFloop: FLOOPS.BlockFloopTarget,
  DamageToATK: target(own, (c, t) => c.b.setAtk(t, t.damage), hurt),
  DestroyBuildingLane: {
    can: (c) => foes(c).length + c.b.buildings(c.foe).length > 0,
    next: (c) => (c.picks.length ? null : c.b.players[c.foe].lanes.flatMap((l, lane) => (l.creature || l.building ? at({ side: c.foe, lane }) : []))),
    run: (c) => ([c.me, c.foe] as Side[]).forEach((s) => { const l = c.b.players[s].lanes[pickedLane(c).lane]; if (l.building) c.b.toDiscard(l.building); if (l.creature) c.b.toDiscard(l.creature); }),
  },
  DestroyEntityForAction: sacrifice((c) => c.b.addMp(c.me, 4)),
  DestroyEntityForCards: sacrifice((c) => c.b.draw(c.me, c.v2), (c) => c.b.players[c.me].deck.length > 0),
  DestroyHigherRarity: rarity((t, c) => t.def.rarity >= c.v1),
  DestroyLowerRarity: rarity((t, c) => t.def.rarity <= c.v1),
  DisableLane: {
    can: always,
    next: (c) => (c.picks.length ? null : c.b.players[c.foe].lanes.map((_, lane) => at({ side: c.foe, lane }))),
    run: (c) => { c.b.players[c.foe].lanes[pickedLane(c).lane].disabled = true; },
  },
  DiscardForPoints: act((c) => { const p = c.b.players[c.me]; p.discard.unshift(...p.hand.splice(0)); c.b.addMp(c.me, c.v1); }),
  DoubleDamage: target(foes, (c, t) => c.b.damage(t, t.damage), hurt),
  DrainOpponentHealth: act((c) => { c.b.hitHero(c.me, -c.v2); c.b.hitHero(c.foe, c.v1); }),
  DrawCardsSpell: act((c) => c.b.draw(c.me, c.v1), canDraw),
  EmptyLaneCards: act((c) => c.b.draw(c.me, c.b.emptyLanes(c.me)), (c) => canDraw(c) && c.b.emptyLanes(c.me) > 0),
  FlatFloopCost: act((c) => { c.b.players[c.me].flatFloop = c.v1; c.b.players[c.me].floopMod = 0; }),
  HealCreature: target(own, healAll, hurt),
  HealCreatures: each(anyone, healAll, (c) => own(c).some(hurt)),
  HealSelfATK: target(own, (c, t) => c.b.heal(t, c.b.atk(t)), hurt),
  KillLoneOpponent: each(foes, (c, t) => c.b.destroy(t), (c) => foes(c).length === 1),
  MoveBuildingOpponent: moveBuilding((c) => c.foe),
  MoveBuildingSelf: moveBuilding((c) => c.me),
  RandomCard: act((c) => {
    const p = c.b.players[c.me], card = c.b.choose(p.deck.filter((x) => x.def.type === type1(c)));
    p.deck = p.deck.filter((x) => x !== card); p.hand.push(card);
  }, (c) => c.b.players[c.me].deck.some((x) => x.def.type === type1(c))),
  ReduceActionPoints: act((c) => c.b.addMp(c.foe, -2)),
  ReduceCost: discount(null, () => 1),
  ReduceDEF: each(anyone, (_, t) => { t.defFactor *= 0.5; }),
  ReturnCard: fromPile(type1, false),
  ReturnCreature: target(own, (c, t) => c.b.toHand(t, true)),
  ReturnCreatures: each(own, (c, t) => c.b.toHand(t)),
  ReturnOpponentCreature: target(foes, (c, t) => c.b.toHand(t)),
  ShuffleAndDraw: act((c) => c.b.reshuffleHand(c.me, 5)),
  SwapATKDEFOpponent: target(foes, (c, t) => c.b.swapStats(t)),
  SwapATKDEFSelf: target(own, (c, t) => c.b.swapStats(t)),
};

// ---- hero abilities ----
const mine = (c: Ctx) => own(c).filter((t) => t.def.faction === c.leader!.faction);
const holds = (c: Ctx, side: Side) => c.b.players[side].hand.some((x) => x.def.type === c.leader!.cardType);
const hurtOnes = (who: (c: Ctx) => Creature[]) => (c: Ctx) => who(c).filter(hurt);

export const LEADERS: Table = {
  ATKBonusAllCreaturesLeader: each(own, atk(v1)),
  ATKBonusFactionCreaturesLeader: each(mine, atk(v1)),
  ATKDEFBonusFactionCreaturesLeader: each(mine, all(atk(v1), def(v2))),
  BlockCardTypeDestroyBuildingsLeader: act(
    (c) => { c.b.buildings(c.foe).forEach((x) => c.b.toDiscard(x)); c.b.players[c.foe].blocked[c.leader!.cardType!] = true; },
    (c) => holds(c, c.foe) || c.b.buildings(c.foe).length > 0),
  DEFBonusAllCreaturesLeader: each(own, def(v1)),
  DEFBonusFactionCreaturesLeader: each(mine, def(v1)),
  DrawCardsLeader: act((c) => c.b.draw(c.me, c.v1), canDraw),
  GainActionPointsLeader: act((c) => c.b.addMp(c.me, c.v1)),
  HealAllCreaturesLeader: each(hurtOnes(own), healAll),
  HealAllFactionCreaturesLeader: each(hurtOnes(mine), healAll),
  HealCreatureLeader: target(own, healAll, hurt),
  ReduceCostLeader: discount(null, () => 1),
  ReduceFactionCreatureCostLeader: act(
    (c) => FACTIONS.forEach((f) => c.b.players[c.me].discounts.push({ type: c.leader!.cardType, faction: f, amount: f === c.leader!.faction ? c.v1 : c.v2 })),
    (c) => holds(c, c.me)),
  ReduceTypeCostLeader: act((c) => { c.b.players[c.me].discounts.push({ type: c.leader!.cardType, faction: null, amount: c.v1 }); }, (c) => holds(c, c.me)),
  ReturnBuildingsLeader: act((c) => c.b.buildings(c.foe).forEach((x) => c.b.toHand(x)), (c) => c.b.buildings(c.foe).length > 0),
  ReturnCardLeader: fromPile(() => null),
  ReturnCardTypeLeader: fromPile((c) => c.leader!.cardType),
};
/** Buildings are resolved inside Battle; listed here so data can be validated. */
export const BUILDINGS = [
  'ATKBonusBuilding', 'ATKBonusCards', 'ATKBonusCreatures', 'ATKBonusLandscapes', 'ATKDEFBonusBuilding', 'ATKDEFBonusEmptyLanes',
  'ATKOnFloop', 'ActionOnFloop', 'CreatureDamageOnEntry', 'DEFBonusBuilding', 'DEFBonusCards', 'DEFBonusCreaturesBuilding', 'DEFOnFloop',
  'DamageHeroOnDeath', 'DamageReduction', 'FloopCostMod', 'HealHeroOnDeath', 'HealOnVictory', 'HeroDamageOnEntry', 'RarityGate',
  'ReturnToHandSacrifice', 'StartTurnHealCreature', 'StartTurnHealCreatures', 'SwapATKDEFBuilding',
];
