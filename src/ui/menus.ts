import type { CardDef, Land, QuestDef } from '../engine/types';
import { leaderHp } from '../engine/battle';
import type { Profile, Rewards, SavedDeck } from '../meta/save';
import { ICON, LAND_NAME, TINT, type Assets } from '../view/assets';
import { audio, sfx } from '../view/sound';
import { dialog, h, toast } from './dom';

const LANDS: Land[] = ['Corn', 'Plains', 'Swamp', 'Cotton', 'Sand'];
const TABS = { map: 'Map', deck: 'Deck', shop: 'Shop', forge: 'Forge', settings: 'Settings' } as const;
type Tab = keyof typeof TABS;

export class Menus {
  readonly root = h('div', { class: 'menus' });
  private tab: Tab = 'map';
  private filter = { faction: 'All', type: 'All' };
  constructor(private art: Assets, private profile: Profile, private fight: (q: QuestDef) => void, private changeFiles: () => void) {}

  render(tab: Tab = this.tab): void {
    const keep = tab === this.tab ? this.root.querySelector('main')?.scrollTop ?? 0 : 0;
    this.tab = tab;
    const s = this.profile.save;
    const purse = (icon: string, n: number, name: string) => h('span', { class: 'purse', title: name }, this.art.spriteEl(icon, 24), h('b', {}, n.toLocaleString()), h('span', { class: 'sr' }, name));
    const main = h('main', {}, ...this[tab]());
    this.root.replaceChildren(
      h('header', {},
        h('nav', { 'aria-label': 'Sections' }, ...(Object.keys(TABS) as Tab[]).map((t) => h('button', { class: 'tab', 'aria-current': t === tab ? 'page' : undefined, onclick: () => { sfx('tap'); this.render(t); } }, TABS[t]))),
        h('div', { class: 'purses' }, purse('UI_Coin_Icon', s.coins, 'coins'), purse('UI_Gem_Icon', s.gems, 'gems'))),
      main);
    main.scrollTop = keep;
  }
  /** Scrolls to the next unbeaten duel, for use once the screen is attached. */
  focusCurrent(): void { this.root.querySelector('.quest.next')?.scrollIntoView({ block: 'center' }); }
  private stars(n: number, size: number): HTMLElement { return h('span', { class: 'stars', role: 'img', 'aria-label': `${n} of 3 stars` }, ...[0, 1, 2].map((i) => this.art.spriteEl(i < n ? 'UI_Star_Full' : 'UI_Star_Empty', size))); }
  private grid(cards: CardDef[], width = 108): HTMLElement { return h('div', { class: 'cards' }, ...cards.map((c) => h('button', { class: 'card-btn', onclick: () => void this.inspect(c) }, this.art.cardEl(c, width)))); }

  // ---- campaign ----
  private map(): Node[] {
    const { data } = this.profile, out: Node[] = [], groups: QuestDef[][] = [];
    for (const q of data.quests) { const last = groups.at(-1); if (last && last[0].placeName === q.placeName) last.push(q); else groups.push([q]); }
    for (const g of groups) out.push(h('section', { class: 'place' }, h('h2', {}, g[0].placeName), h('div', { class: 'quests' }, ...g.map((q) => {
      const open = this.profile.unlocked(q), n = this.profile.stars(q), foe = this.profile.leaderById.get(q.leader)!;
      return h('button', { class: `quest${open ? '' : ' locked'}${open && !n ? ' next' : ''}`, disabled: !open, 'aria-label': `Duel ${q.id}, ${foe.name}${open ? `, ${n} of 3 stars` : ', locked'}`, onclick: () => void this.questDialog(q) },
        this.art.spriteEl(foe.art, 76, 76, true), h('span', { class: 'num' }, String(q.id)), open ? this.stars(n, 20) : h('span', { class: 'lock' }, 'Locked'));
    }))));
    return out;
  }
  private async questDialog(q: QuestDef): Promise<void> {
    sfx('tap');
    const p = this.profile, foe = p.leaderById.get(q.leader)!, best = p.stars(q), problem = p.deckProblem(), award = q.award && !(q.award in p.save.leaders) ? p.leaderById.get(q.award) : null;
    const go = await dialog<boolean>(`Duel ${q.id}: ${foe.name}`, (close) => [
      h('div', { class: 'versus' }, this.art.spriteEl(foe.art, 120, 120, true), h('div', {},
        h('p', {}, `Level ${q.level}, ${leaderHp(foe, q.level)} health`), h('p', {}, foe.desc),
        h('p', { class: 'meta' }, `Wins ${q.coins[0]} to ${q.coins[1]} coins and ${Math.floor(q.xp[0])} to ${Math.floor(q.xp[1])} XP.${award ? ` First win also unlocks ${award.name}.` : ''}`))),
      h('h3', {}, 'Star goals'), h('ul', { class: 'goals' }, ...q.conditions.map((id) => h('li', {}, p.data.conditions[id]?.desc ?? id))),
      h('p', { class: 'meta' }, best ? `Best so far: ${best} of 3 stars.` : 'Stars count goals met in a single win.'),
      problem ? h('p', { class: 'note' }, problem) : null,
      h('div', { class: 'row' }, h('button', { class: 'btn green', disabled: !!problem, onclick: () => close(true) }, `Fight with ${p.deck.name}`), h('button', { class: 'btn grey', onclick: () => close(false) }, 'Back')),
    ]);
    if (go) this.fight(q);
  }
  async result(q: QuestDef, r: Rewards): Promise<'again' | 'map'> {
    const p = this.profile;
    return (await dialog<'again' | 'map'>(r.won ? 'You win!' : 'You lose', (close) => [
      this.art.spriteEl(r.won ? 'WinBanner_Text' : 'LoseBanner_Straight', 300, 70),
      ...(r.won ? [
        this.stars(r.stars, 44),
        h('ul', { class: 'goals' }, ...q.conditions.map((id, i) => h('li', { class: r.met[i] ? 'met' : 'unmet' }, `${r.met[i] ? 'Done' : 'Missed'}: ${p.data.conditions[id]?.desc ?? id}`))),
        h('p', {}, `+${r.coins} coins, +${r.xp} XP${r.gems ? `, +${r.gems} gem${r.gems > 1 ? 's' : ''}` : ''}`),
        r.level[1] > r.level[0] ? h('p', { class: 'note ok' }, `${p.leaderById.get(p.deck.leader)!.name} reached level ${r.level[1]}!`) : null,
        r.leader ? h('p', { class: 'note ok' }, `New hero: ${r.leader.name}. Choose them on the Deck screen.`) : null,
        r.cards.length ? h('div', {}, h('h3', {}, 'Cards won'), this.grid(r.cards, 96)) : null,
      ] : [h('p', {}, 'No rewards this time. Try matching your landscapes to your cards, or buy a chest in the shop.')]),
      h('div', { class: 'row' }, h('button', { class: 'btn green', onclick: () => close('map') }, 'Continue'), h('button', { class: 'btn', onclick: () => close('again') }, 'Play again')),
    ])) ?? 'map';
  }

  // ---- deck building ----
  private deck(): Node[] {
    const p = this.profile, s = p.save, d = p.deck, cards = p.expand(d.cards), leader = p.leaderById.get(d.leader)!, problem = p.deckProblem();
    const lands = new Set<string>([...d.lands, 'Universal']), stuck = cards.filter((c) => !lands.has(c.faction)).length;
    const owned = Object.keys(s.cards).flatMap((id) => p.cardById.get(id) ?? [])
      .filter((c) => (this.filter.faction === 'All' || c.faction === this.filter.faction) && (this.filter.type === 'All' || c.type === this.filter.type))
      .sort((a, b) => a.faction.localeCompare(b.faction) || a.cost - b.cost || a.name.localeCompare(b.name));
    const tint = (v: string) => (v in TINT ? `--tint: ${TINT[v as Land]}` : undefined);
    const pick = (name: string, value: string, options: [string, string][], set: (v: string) => void) => h('label', { class: 'field' }, h('span', {}, name),
      h('select', { style: tint(value), onchange: (e: Event) => { set((e.target as HTMLSelectElement).value); this.render(); } }, ...options.map(([v, t]) => h('option', { value: v, style: tint(v), selected: v === value }, t))));
    return [
      h('div', { class: 'deckbar' },
        h('div', { class: 'row' }, ...s.decks.map((x, i) => h('button', { class: 'mini', 'aria-pressed': String(i === s.deck), onclick: () => { s.deck = i; p.persist(); this.render(); } }, x.name)),
          s.decks.length < 5 ? h('button', { class: 'mini', onclick: () => { s.decks.push({ ...structuredClone(d), name: `Deck ${s.decks.length + 1}` } as SavedDeck); s.deck = s.decks.length - 1; p.persist(); this.render(); } }, 'Copy to new deck') : null),
        h('div', { class: 'hero' }, this.art.spriteEl(leader.art, 96, 96, true), h('div', {}, h('h2', {}, leader.name), h('p', { class: 'meta' }, `Level ${p.level(d.leader)}, ${leaderHp(leader, p.level(d.leader))} health`), h('p', {}, leader.desc),
          h('button', { class: 'btn', onclick: () => void this.chooseHero() }, 'Change hero'))),
        h('div', { class: 'lands' }, ...d.lands.map((l, i) => pick(`Lane ${i + 1}`, l, LANDS.map((x) => [x, LAND_NAME[x]]), (v) => { d.lands[i] = v as Land; p.persist(); })))),
      problem ? h('p', { class: 'note' }, problem) : null,
      stuck ? h('p', { class: 'note' }, `${stuck} card${stuck > 1 ? 's have' : ' has'} no matching landscape in this deck.`) : null,
      h('h2', {}, `In deck: ${cards.length} of ${p.maxDeck()}`),
      cards.length ? h('div', { class: 'cards' }, ...Object.entries(d.cards).flatMap(([id, n]) => { const c = p.cardById.get(id); return c ? [this.deckCard(c, `${n} in deck`, () => p.adjust(d, id, -1), 'Remove')] : []; })) : h('p', {}, 'This deck is empty. Add cards from your collection below.'),
      h('div', { class: 'collection-head' }, h('h2', {}, 'Collection'),
        pick('Landscape', this.filter.faction, [['All', 'All'], ...[...LANDS, 'Universal' as const].map((x) => [x, LAND_NAME[x]] as [string, string])], (v) => (this.filter.faction = v)),
        pick('Type', this.filter.type, [['All', 'All'], ['creature', 'Creatures'], ['building', 'Buildings'], ['spell', 'Spells']], (v) => (this.filter.type = v))),
      owned.length ? h('div', { class: 'cards' }, ...owned.map((c) => this.deckCard(c, `${d.cards[c.id] ?? 0} of ${s.cards[c.id]} used`, () => p.adjust(d, c.id, 1), 'Add', (d.cards[c.id] ?? 0) >= s.cards[c.id]))) : h('p', {}, 'No cards match these filters.'),
    ].filter((n) => n !== null);
  }
  private deckCard(c: CardDef, note: string, act: () => boolean, verb: string, off = false): HTMLElement {
    return h('div', { class: 'slot' }, h('button', { class: 'card-btn', 'aria-label': `Details for ${c.name}`, onclick: () => void this.inspect(c) }, this.art.cardEl(c, 108)), h('span', { class: 'meta' }, note),
      h('button', { class: 'mini', disabled: off, 'aria-label': `${verb} ${c.name}`, onclick: () => { if (act()) { sfx('card'); this.render(); } else toast('The deck is full, or it already holds the maximum copies.'); } }, verb));
  }
  private async chooseHero(): Promise<void> {
    const p = this.profile, id = await dialog<string>('Choose a hero', (close) => [h('div', { class: 'heroes' }, ...Object.keys(p.save.leaders).map((x) => { const l = p.leaderById.get(x)!; return h('button', { class: 'hero-btn', onclick: () => close(x) }, this.art.spriteEl(l.art, 72, 72, true), h('span', {}, h('b', {}, `${l.name}, level ${p.level(x)}`), h('br'), l.desc)); })), h('p', { class: 'meta' }, 'Win duels on the map to unlock more heroes.')]);
    if (id) { p.deck.leader = id; p.persist(); this.render(); }
  }
  private async inspect(c: CardDef): Promise<void> {
    const p = this.profile, spare = p.spare(c.id);
    const sold = await dialog<boolean>(c.name, (close) => [h('div', { class: 'versus' }, this.art.cardEl(c, 180), h('div', {},
      h('p', { class: 'meta' }, `${LAND_NAME[c.faction]} ${c.type}, rarity ${c.rarity}, costs ${c.cost} magic`), c.type === 'creature' ? h('p', { class: 'meta' }, `Attack ${c.atk}, defense ${c.def}, floop costs ${c.floop}`) : null, h('p', {}, c.desc),
      h('p', { class: 'meta' }, `You own ${p.save.cards[c.id] ?? 0}; ${Math.max(0, spare)} not used by a deck.`))),
      h('div', { class: 'row' }, h('button', { class: 'btn grey', onclick: () => close(false) }, 'Close'), spare > 0 ? h('button', { class: 'btn gold', onclick: () => close(true) }, `Sell one for ${c.sale} coins`) : null)]);
    if (sold && p.sell(c.id)) { toast(`Sold ${c.name} for ${c.sale} coins`); this.render(); }
  }

  // ---- shop and forge ----
  private shop(): Node[] {
    const p = this.profile;
    const chest = (kind: 'Normal' | 'Premium', art: string, name: string, text: string) => {
      const price = p.chestPrice(kind), unit = kind === 'Normal' ? 'coins' : 'gems', short = price - p.save[unit];
      return h('article', { class: 'chest' }, this.art.spriteEl(art, 150), h('h2', {}, name), h('p', {}, text),
        h('button', { class: 'btn gold', disabled: short > 0, onclick: () => { const c = p.openChest(kind); if (c) { sfx('win'); this.render(); void dialog('You got a card!', (close) => [this.art.cardEl(c, 200), h('p', {}, c.desc), h('div', { class: 'row' }, h('button', { class: 'btn green', onclick: () => close(true) }, 'Nice'))]); } } }, `Open for ${price} ${unit}`),
        short > 0 ? h('p', { class: 'meta' }, `You need ${short} more ${unit}.`) : null);
    };
    return [h('div', { class: 'chests' }, chest('Normal', 'Prize_Chest_Gold', 'Card chest', 'One random card. Win duels or sell spare cards for coins.'), chest('Premium', 'Prize_Chest_Gems', 'Gem chest', 'One random card with better odds for rare ones. Each new star earns a gem.'))];
  }
  private forge(): Node[] {
    const p = this.profile, open = p.data.recipes.filter((r) => p.recipeOpen(r) && p.cardById.has(r.card)).sort((a, b) => Number(p.canForge(b)) - Number(p.canForge(a)));
    const locked = p.data.recipes.length - open.length;
    return [h('p', {}, `Combine spare cards into new ones. ${locked ? `${locked} more recipes unlock as you win duels.` : ''}`),
      h('div', { class: 'recipes' }, ...open.map((r) => { const c = p.cardById.get(r.card)!; return h('article', { class: 'recipe' }, h('button', { class: 'card-btn', onclick: () => void this.inspect(c) }, this.art.cardEl(c, 96)), h('div', {}, h('h3', {}, c.name),
        h('ul', {}, ...r.parts.map(([id, n]) => { const have = Math.max(0, p.spare(id)); return h('li', { class: have >= n ? 'met' : 'unmet' }, `${p.cardById.get(id)?.name ?? id}: ${have} of ${n}`); })),
        h('button', { class: 'btn gold', disabled: !p.canForge(r), onclick: () => { if (p.forge(r)) { sfx('win'); toast(`Forged ${c.name}`); this.render(); } } }, `Forge for ${r.cost} coins`))); }))];
  }

  private settings(): Node[] {
    const p = this.profile, s = p.save.settings;
    const toggle = (key: keyof typeof s, name: string, text: string) => h('label', { class: 'toggle' }, h('input', { type: 'checkbox', checked: s[key], onchange: (e: Event) => { s[key] = (e.target as HTMLInputElement).checked; audio.on = s.sound; p.persist(); } }), h('span', {}, h('b', {}, name), h('br'), text));
    return [h('div', { class: 'settings' }, toggle('board3d', '3D board', 'Turn off for the flat 2D board, which uses less battery and data.'), toggle('sound', 'Sound effects', 'Short synthesised sounds during duels.'), toggle('relaxed', 'Relaxed battle ring', 'Spins 3.5 times slower than in the original game.'), toggle('auto', 'Auto battle', 'Skips the ring: your attacks always hit, and you never block.'),
      this.art.local ? h('button', { class: 'btn', onclick: () => this.changeFiles() }, 'Replace game files') : null,
      h('button', { class: 'btn red', onclick: async () => { if (await dialog<boolean>('Erase all progress?', (close) => [h('p', {}, 'This deletes your cards, decks, heroes and stars in this browser. It cannot be undone.'), h('div', { class: 'row' }, h('button', { class: 'btn red', onclick: () => close(true) }, 'Erase progress'), h('button', { class: 'btn grey', onclick: () => close(false) }, 'Keep it'))])) { p.reset(); audio.on = true; toast('Progress erased'); this.render(); } } }, 'Erase progress'))];
  }
}
export { ICON };
