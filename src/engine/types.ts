export type Faction = 'Corn' | 'Plains' | 'Swamp' | 'Cotton' | 'Sand' | 'Universal';
export type Land = Exclude<Faction, 'Universal'>;
export type CardType = 'creature' | 'building' | 'spell';
export type Side = 0 | 1;
/** Order matters: card data refers to factions and card types by index. */
export const FACTIONS: Faction[] = ['Corn', 'Plains', 'Swamp', 'Cotton', 'Sand', 'Universal'];
export const CARD_TYPES: CardType[] = ['creature', 'building', 'spell'];
export const LANES = 4;
export const MAX_HAND = 7;

export interface CardDef {
  id: string; name: string; type: CardType; faction: Faction; rarity: number; quality: string;
  cost: number; script: string; v1: number; v2: number; desc: string; art: string; sale: number;
  atk?: number; def?: number; floop?: number;
}
export interface LeaderDef {
  id: string; name: string; desc: string; hp: number; script: string; cooldown: number;
  v1: number; v2: number; faction: Faction | null; cardType: CardType | null; art: string;
  xp: number; startLevel: number; fc: boolean;
  /** attack hit, attack crit, defend block, defend counter, min spin, max spin, crit multiplier */
  ring: number[];
}
export interface Rule {
  desc: string; maxTurns?: number; minCreaturesDefeated?: number; maxActionPointsPerCard?: number;
  maxActionPointsTotal?: number; maxHPLost?: number; maxNumCreaturesLost?: number; minLandscapesUsed?: number;
  maxDeckCost?: number; maxFloopsUsed?: number; allowedTypes?: string[]; allowedFactions?: string[];
}
export interface QuestDef {
  id: number; leader: string; level: number; deck: string; place: string; placeName: string;
  xp: [number, number]; coins: [number, number]; spin: number; ring: number[]; award: string | null;
  reshuffle: boolean; maxDrops: number; conditions: string[]; drops: string[]; dropChance: number[]; dropWeight: number[];
}
export interface DeckDef { lands: Land[]; cards: Record<string, number> }
export interface GameData {
  atlases: string[]; sprites: Record<string, [number, number, number, number, number]>;
  cards: CardDef[]; leaders: LeaderDef[]; quests: QuestDef[]; decks: Record<string, DeckDef>;
  conditions: Record<string, Rule>; chests: Record<'Normal' | 'Premium', Record<string, number>>;
  recipes: { card: string; quest: number; cost: number; parts: [string, number][] }[];
  costs: Record<string, number>; deckSize: number[]; params: Record<string, number>;
}

/** A physical copy of a card. The uid survives moves between deck, hand, board and discard. */
export interface Card { uid: number; def: CardDef }

export interface Creature extends Card {
  side: Side; lane: number;
  damage: number; damageLastTurn: number; atkMod: number; defMod: number; defFactor: number;
  flooped: boolean; floopBlocked: boolean; cantAttack: boolean; helpless: boolean; floops: number;
  /** uid of a creature that joins our hand if it dies from our ability */
  claims: number;
}
export interface Building extends Card { side: Side; lane: number }
export interface Lane { land: Land; creature: Creature | null; building: Building | null; disabled: boolean }

export interface Player {
  leader: LeaderDef; level: number; hp: number; maxHp: number; mp: number; bonusMp: number; extraMp: number;
  hand: Card[]; deck: Card[]; discard: Card[]; lanes: Lane[]; cooldown: number;
  discounts: { type: CardType | null; faction: Faction | null; amount: number }[];
  floopMod: number; flatFloop: number; floopCount: number; blocked: Record<CardType, boolean>;
  /** temporary battle-ring boosts: attack hit/crit, defend block/counter */
  ring: { hit: number; crit: number; block: number; counter: number };
}

export type Pick = { kind: 'lane'; side: Side; lane: number } | { kind: 'discard'; uid: number };
export type Action =
  | { type: 'play'; uid: number; lane: number; picks: Pick[] }
  | { type: 'floop'; lane: number; picks: Pick[] }
  | { type: 'leader'; picks: Pick[] };
export type RingResult = 'hit' | 'crit' | 'miss';

export type GameEvent =
  | { t: 'summon' | 'death' | 'floop' | 'buff' | 'debuff' | 'block'; side: Side; lane: number; n?: number; text?: string; card?: CardDef }
  | { t: 'damage' | 'heal'; side: Side; lane: number; n: number }
  | { t: 'hero'; side: Side; n: number }
  | { t: 'spell'; side: Side; card: CardDef }
  | { t: 'leader'; side: Side }
  | { t: 'draw'; side: Side }
  | { t: 'mp'; side: Side; n: number };

export interface Stats {
  turns: number; defeated: number; lost: number; hpLost: number; floops: number; points: number; maxPoints: number;
  types: Set<string>; factions: Set<string>;
}
