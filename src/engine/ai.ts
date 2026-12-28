import { Battle, foeOf } from './battle';
import type { Action, Side } from './types';

/** Every fully targeted action the active side could take right now. */
export function legalActions(b: Battle): Action[] {
  const side = b.active, p = b.players[side], out: Action[] = [];
  const add = (a: Action): void => {
    const next = b.nextPicks(a);
    if (!next) out.push(a); else for (const pick of next) add({ ...a, picks: [...a.picks, pick] });
  };
  if (b.winner !== null) return out;
  const seen = new Set<string>();
  for (const card of p.hand) {
    if (seen.has(card.def.id)) continue; // duplicates lead to identical moves
    seen.add(card.def.id);
    for (const lane of b.playableLanes(side, card)) add({ type: 'play', uid: card.uid, lane, picks: [] });
  }
  for (const c of b.creatures(side)) if (b.canFloop(c)) add({ type: 'floop', lane: c.lane, picks: [] });
  if (b.canUseLeader(side)) add({ type: 'leader', picks: [] });
  return out;
}

function sideScore(b: Battle, side: Side): number {
  const p = b.players[side], foe = foeOf(side);
  let score = p.mp + p.bonusMp + 3 * p.hand.length, hp = p.hp;
  for (let i = 0; i < p.lanes.length; i++) {
    const c = b.creatureAt(side, i), rival = b.creatureAt(foe, i), threat = rival ? b.atk(rival) : 0;
    if (c) {
      const left = b.health(c);
      score += b.atk(c) * (c.cantAttack ? 0.5 : 1) + (rival ? Math.max(0, left - threat) + left * 0.25 : left);
    } else if (rival) { score -= threat; hp -= threat; }
    const building = p.lanes[i].building;
    if (building) score += building.def.cost + (c ? 2 : 0);
    if (p.lanes[i].disabled) score -= 3;
    if (c?.floopBlocked) score -= 2;
  }
  for (const type of ['creature', 'building', 'spell'] as const) if (p.blocked[type]) score -= 4;
  score += Math.max(0, hp) + (p.ring.hit + p.ring.crit + p.ring.block + p.ring.counter) * 8;
  for (const d of p.discounts) score += Math.min(3, d.amount);
  return score;
}
export function evaluate(b: Battle, side: Side): number {
  if (b.winner !== null) return b.winner === side ? 1e6 : -1e6;
  return sideScore(b, side) - sideScore(b, foeOf(side));
}

/** Best next move for the active side, or null when passing is better. */
export function chooseAction(b: Battle): Action | null {
  const side = b.active, now = evaluate(b, side);
  let best: Action | null = null, bestScore = now;
  for (const a of legalActions(b)) {
    const trial = b.clone();
    trial.perform(a);
    // A card in hand counts for 3; do not punish the AI for using it.
    let score = evaluate(trial, side) + (a.type === 'play' ? 3 : 0);
    // Gaining magic is only worth it when something can be done with it afterwards.
    if (a.type !== 'floop' && trial.players[side].mp > b.players[side].mp && !legalActions(trial).some((x) => x.type !== 'leader')) score -= 6;
    if (score > bestScore) { best = a; bestScore = score; }
  }
  return best;
}
/** Upper bound on moves per turn, so abilities that refund magic can never loop forever. */
export const MAX_MOVES = 40;
