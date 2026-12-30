import type { CardDef, Land, QuestDef } from '../engine/types';
import { leaderHp } from '../engine/battle';
import type { Profile, Rewards, SavedDeck } from '../meta/save';
import { ICON, LAND_NAME, TINT, type Assets } from '../view/assets';
import { audio, sfx } from '../view/sound';
import type { ChestKind, Pin, Stage3D, Turntable, View } from '../view/stage3d';
import { dialog, h, toast } from './dom';
import { OnlinePage } from './online';
import { WorldPage } from './world';

const LANDS: Land[] = ['Corn', 'Plains', 'Swamp', 'Cotton', 'Sand'];
const TABS = { world: 'World', map: 'Duels', online: 'Online', deck: 'Deck', shop: 'Shop', forge: 'Forge', settings: 'Settings' } as const;
type Tab = keyof typeof TABS;

export class Menus {
  readonly root = h('div', { class: 'menus' });
  private tab: Tab = 'map';
  private filter = { faction: 'All', type: 'All' };
  // 3D pages
  private stage: Stage3D | null = null;
  private starting = false; private awake = false; private failed = false;
  private slot = h('div'); private pins: Pin[] = [];
  private featured = ''; private opening = false;
  readonly war: OnlinePage; private globe: WorldPage;
  constructor(private art: Assets, private profile: Profile, private fight: (q: QuestDef) => void, private changeFiles: () => void) {
    this.war = new OnlinePage(art, profile);
    this.globe = new WorldPage(art, profile, { duel: (q) => void this.questDialog(q), go: (tab) => this.render(tab), purse: () => this.render(), flat: (why) => this.flatten(why) });
    if (this.solid) this.tab = 'world';
    this.war.redraw = () => { if (this.awake && this.tab === 'online') this.render(); };
  }

  render(tab: Tab = this.tab): void {
    const scroller = () => this.root.querySelector('.pane') ?? this.root.querySelector('main'), keep = tab === this.tab ? scroller()?.scrollTop ?? 0 : 0, { solid } = this;
    if (this.tab === 'online' && tab !== 'online' && this.war.stop()) toast('You stopped waiting for an opponent.');
    this.tab = tab; this.awake = true;
    const s = this.profile.save;
    const purse = (icon: string, n: number, name: string) => h('span', { class: 'purse', title: name }, this.art.spriteEl(icon, 24), h('b', {}, n.toLocaleString()), h('span', { class: 'sr' }, name));
    const roam = solid && tab === 'world';
    if (roam) { this.stage?.destroy(); this.stage = null; } else this.globe.sleep();
    const main = h('main', { class: solid ? `solid at-${tab}` : undefined }, ...(roam ? [this.globe.root] : solid ? this.solidPage(tab) : this[tab]()));
    this.root.classList.toggle('deep', solid);
    this.root.replaceChildren(
      ...(solid && this.stage ? [this.stage.canvas] : []),
      h('header', {},
        h('nav', { 'aria-label': 'Sections' }, ...(Object.keys(TABS) as Tab[]).map((t) => h('button', { class: 'tab', 'aria-current': t === tab ? 'page' : undefined, onclick: () => { sfx('tap'); this.render(t); if (t === 'map') this.focusCurrent(); } }, TABS[t]))),
        h('div', { class: 'purses' }, purse('UI_Coin_Icon', s.coins, 'coins'), purse('UI_Gem_Icon', s.gems, 'gems'))),
      main);
    scroller()!.scrollTop = keep;
    if (roam) void this.globe.show(); else if (solid) void this.showStage(); else this.sleep(true);
  }
  /** Scrolls to the next unbeaten duel, for use once the screen is attached. */
  focusCurrent(): void { const next = this.pins.find((p) => p.next); if (this.solid && next) this.stage?.travel(next.id); this.root.querySelector('.quest.next')?.scrollIntoView({ block: 'center' }); }
  private stars(n: number, size: number): HTMLElement { return h('span', { class: 'stars', role: 'img', 'aria-label': `${n} of 3 stars` }, ...[0, 1, 2].map((i) => this.art.spriteEl(i < n ? 'UI_Star_Full' : 'UI_Star_Empty', size))); }
  private grid(cards: CardDef[], width = 108): HTMLElement { return h('div', { class: 'cards' }, ...cards.map((c) => h('button', { class: 'card-btn', onclick: () => void this.inspect(c) }, this.art.cardEl(c, width)))); }

  // ---- 3D pages ----
  private get solid(): boolean { return this.profile.save.settings.board3d && !this.failed; }
  /** Stops the 3D scene, for example during a duel, so only one runs at a time. */
  sleep(awake = false): void { this.awake = awake; this.globe.sleep(); this.stage?.destroy(); this.stage = null; }
  /** The same content as the flat page, arranged around an open area for the scene. */
  private solidPage(tab: Tab): Node[] {
    this.slot = h('div', { class: 'slot3d' }, this.stage ? null : h('p', { class: 'wait' }, 'Loading the 3D view'));
    if (tab !== 'map') return [this.slot, h('div', { class: 'pane' }, ...this[tab]())];
    const p = this.profile, places = [...new Map(p.data.quests.map((q) => [q.place, q.placeName]))];
    this.pins = p.data.quests.map((q) => {
      const open = p.unlocked(q), stars = p.stars(q), foe = p.leaderById.get(q.leader)!;
      const button = h('button', { class: 'pin', disabled: !open, title: `Duel ${q.id}: ${foe.name}`, 'aria-label': `Duel ${q.id}, ${foe.name}${open ? `, ${stars} of 3 stars` : ', locked'}`, onclick: () => void this.questDialog(q),
        onfocus: () => { if (button.matches(':focus-visible')) this.stage?.travel(q.id); } });
      return { id: q.id, art: foe.art, open, stars, next: open && !stars, place: q.place, button };
    });
    this.slot.append(...this.pins.map((x) => x.button));
    return [this.slot,
      h('div', { class: 'places', role: 'group', 'aria-label': 'Places' }, ...places.map(([place, name]) => h('button', { class: 'mini', 'data-place': place, onclick: () => { const here = this.pins.filter((x) => x.place === place); this.stage?.travel((here.find((x) => x.next) ?? here[0]).id); } }, name))),
      h('div', { class: 'zoom' }, h('button', { class: 'mini', 'aria-label': 'Zoom in', onclick: () => this.stage?.scale(0.8) }, '+'), h('button', { class: 'mini', 'aria-label': 'Zoom out', onclick: () => this.stage?.scale(1.25) }, '−'))];
  }
  private view(): View {
    const p = this.profile, card = (id: string) => p.cardById.get(id);
    if (this.tab === 'map') return { page: 'map', pins: this.pins };
    if (this.tab === 'deck') {
      // Each lane shows the strongest creature of the deck that can stand there.
      const left = [...new Set(p.expand(p.deck.cards))].filter((c) => c.type === 'creature').sort((a, b) => b.rarity - a.rarity || b.cost - a.cost);
      const cast = p.deck.lands.map((land) => { const i = left.findIndex((c) => c.faction === land || c.faction === 'Universal'); return i < 0 ? null : left.splice(i, 1)[0]; });
      return { page: 'deck', leader: p.deck.leader, lands: [...p.deck.lands], cast };
    }
    if (this.tab === 'forge') {
      const r = p.data.recipes.find((x) => x.card === this.featured && p.recipeOpen(x));
      return { page: 'forge', card: r ? card(r.card) ?? null : null, parts: r ? r.parts.flatMap(([id, n]) => (n && card(id)) || []) : [] };
    }
    if (this.tab === 'online') return { page: 'online', leader: p.deck.leader, rival: this.war.rival };
    return this.tab === 'shop' ? { page: 'shop' } : { page: 'settings', leader: p.deck.leader };
  }
  private async showStage(): Promise<void> {
    try {
      if (!this.stage) {
        if (this.starting) return;
        this.starting = true;
        const { Stage3D } = await import('../view/stage3d'), stage = new Stage3D(this.art);
        await stage.open();
        if (!this.awake || !this.solid) { stage.destroy(); return; }
        this.stage = stage;
        stage.onLost = () => this.flatten('The 3D pages stopped working, so the flat pages are shown.');
        stage.onPlace = (place) => { for (const b of this.root.querySelectorAll<HTMLElement>('.places button')) { const on = b.dataset.place === place; b.setAttribute('aria-pressed', String(on)); if (on) b.parentElement!.scrollTo({ left: b.offsetLeft - b.parentElement!.clientWidth / 2 + b.offsetWidth / 2 }); } };
        this.root.prepend(stage.canvas);
      }
      const { slot } = this;
      await this.stage.show(this.view(), slot);
      slot.querySelector('.wait')?.remove();
    } catch (e) {
      console.warn('3D pages unavailable', e);
      this.flatten('This device could not show the 3D pages, so the flat pages are shown.');
    } finally { this.starting = false; }
  }
  /** Falls back to the flat pages until the next visit, without changing the setting. */
  private flatten(why: string): void {
    if (this.failed) return;
    this.failed = true; this.sleep(this.awake); if (this.tab === 'world') this.tab = 'map';
    if (this.awake) { toast(why); this.render(); }
  }
  /** A turntable that replaces a flat picture as soon as its model is ready. */
  private figure(size: number, flat: HTMLElement, load: (t: Turntable) => Promise<boolean | void>): HTMLElement {
    if (!this.solid) return flat;
    const box = h('div', { class: 'figure', style: `width:${size}px;height:${size}px` }, flat);
    void import('../view/stage3d').then(async ({ Turntable }) => {
      if (!box.isConnected) return;
      const t = new Turntable(this.art, size);
      if ((await load(t)) !== false && box.isConnected) box.replaceChildren(t.canvas); else t.destroy();
    }).catch(() => undefined);
    return box;
  }

  /** Shown instead of the open world when 3D is off. */
  private world(): Node[] {
    return [h('h2', {}, 'Open world'), h('p', {}, 'The open world needs 3D graphics, which are turned off. All duels are also on the Duels page.'),
      h('div', { class: 'row' }, h('button', { class: 'btn green', onclick: () => { this.profile.save.settings.board3d = true; this.failed = false; this.profile.persist(); this.render(); } }, 'Turn on 3D'), h('button', { class: 'btn', onclick: () => this.render('map') }, 'Go to Duels'))];
  }
  private online(): Node[] { return this.solid ? this.war.render() : [h('div', { class: 'online' }, ...this.war.render())]; }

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
    const p = this.profile, foe = p.leaderById.get(q.leader)!, best = p.stars(q), problem = p.deckProblem(), mine = p.level(p.deck.leader), award = q.award && !(q.award in p.save.leaders) ? p.leaderById.get(q.award) : null;
    const go = await dialog<boolean>(`Duel ${q.id}: ${foe.name}`, (close) => [
      h('div', { class: 'versus' }, this.figure(170, this.art.spriteEl(foe.art, 120, 120, true), (t) => t.leader(q.leader)), h('div', {},
        h('p', {}, `Level ${q.level}, ${leaderHp(foe, q.level)} health`), h('p', {}, foe.desc),
        h('p', { class: 'meta' }, `Wins ${q.coins[0]} to ${q.coins[1]} coins and ${Math.floor(q.xp[0])} to ${Math.floor(q.xp[1])} XP.${award ? ` First win also unlocks ${award.name}.` : ''}`))),
      h('h3', {}, 'Star goals'), h('ul', { class: 'goals' }, ...q.conditions.map((id) => h('li', {}, p.data.conditions[id]?.desc ?? id))),
      h('p', { class: 'meta' }, best ? `Best so far: ${best} of 3 stars.` : 'Stars count goals met in a single win.'),
      problem ? h('p', { class: 'note' }, problem) : q.level > mine + 3 ? h('p', { class: 'note' }, `This hero is ${q.level - mine} levels above yours. Expect a hard duel.`) : null,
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
    const p = this.profile, id = await dialog<string>('Choose a hero', (close) => [h('div', { class: 'heroes' }, ...Object.keys(p.save.leaders).map((x) => { const l = p.leaderById.get(x)!; return h('button', { class: 'hero-btn', onclick: () => close(x) }, this.art.spriteEl(l.art, 72, 72, true), h('span', {}, h('b', {}, `${l.name}, level ${p.level(x)}`), h('br'), l.desc)); })), h('p', { class: 'meta' }, 'Win duels to unlock more heroes.')]);
    if (id) { p.deck.leader = id; p.persist(); this.render(); }
  }
  private async inspect(c: CardDef): Promise<void> {
    const p = this.profile, spare = p.spare(c.id);
    const sold = await dialog<boolean>(c.name, (close) => [h('div', { class: 'versus' }, this.art.cardEl(c, this.solid ? 140 : 180), this.solid && c.type !== 'spell' ? this.figure(170, h('span'), (t) => t.card(c)) : null, h('div', {},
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
      return h('article', { class: 'chest' }, this.solid ? null : this.art.spriteEl(art, 150), h('h2', {}, name), h('p', {}, text),
        h('button', { class: 'btn gold', disabled: short > 0 || this.opening, onclick: () => void this.openChest(kind) }, `Open for ${price} ${unit}`),
        short > 0 ? h('p', { class: 'meta' }, `You need ${short} more ${unit}.`) : null);
    };
    return [h('div', { class: 'chests' }, chest('Normal', 'Prize_Chest_Gold', 'Card chest', 'One random card. Win duels or sell spare cards for coins.'), chest('Premium', 'Prize_Chest_Gems', 'Gem chest', 'One random card with better odds for rare ones. Each new star earns a gem.'))];
  }
  private async openChest(kind: ChestKind): Promise<void> {
    const c = this.profile.openChest(kind);
    if (!c) return;
    this.opening = true; this.render();
    try { await this.stage?.openChest(kind); } finally { this.opening = false; }
    sfx('win');
    await dialog('You got a card!', (close) => [h('div', { class: 'versus' }, this.art.cardEl(c, this.solid ? 160 : 200), this.solid && c.type !== 'spell' ? this.figure(200, h('span'), (t) => t.card(c)) : null), h('p', {}, c.desc), h('div', { class: 'row' }, h('button', { class: 'btn green', onclick: () => close(true) }, 'Nice'))]);
    this.stage?.closeChests();
    if (this.awake) this.render();
  }
  private forge(): Node[] {
    const p = this.profile, open = p.data.recipes.filter((r) => p.recipeOpen(r) && p.cardById.has(r.card)).sort((a, b) => Number(p.canForge(b)) - Number(p.canForge(a)));
    const locked = p.data.recipes.length - open.length, feature = (id: string) => { if (this.solid && id !== this.featured) { this.featured = id; void this.showStage(); } };
    if (!open.some((r) => r.card === this.featured)) this.featured = open[0]?.card ?? '';
    return [h('p', {}, `Combine spare cards into new ones. ${locked ? `${locked} more recipes unlock as you win duels.` : ''}`),
      h('div', { class: 'recipes' }, ...open.map((r) => { const c = p.cardById.get(r.card)!; return h('article', { class: 'recipe', onpointerenter: () => feature(r.card), onfocusin: () => feature(r.card), onclick: () => feature(r.card) }, h('button', { class: 'card-btn', onclick: () => void this.inspect(c) }, this.art.cardEl(c, 96)), h('div', {}, h('h3', {}, c.name),
        h('ul', {}, ...r.parts.filter(([, n]) => n).map(([id, n]) => { const have = Math.max(0, p.spare(id)); return h('li', { class: have >= n ? 'met' : 'unmet' }, `${p.cardById.get(id)?.name ?? id}: ${have} of ${n}`); })),
        h('button', { class: 'btn gold', disabled: !p.canForge(r), onclick: () => { if (p.forge(r)) { sfx('win'); toast(`Forged ${c.name}`); this.render(); this.stage?.forged(); } } }, `Forge for ${r.cost} coins`))); }))];
  }

  private settings(): Node[] {
    const p = this.profile, s = p.save.settings;
    const toggle = (key: keyof typeof s, name: string, text: string) => h('label', { class: 'toggle' }, h('input', { type: 'checkbox', checked: s[key], onchange: (e: Event) => { s[key] = (e.target as HTMLInputElement).checked; audio.on = s.sound; p.persist(); if (key === 'board3d') { this.failed = false; this.render(); } } }), h('span', {}, h('b', {}, name), h('br'), text));
    return [h('div', { class: 'settings' }, toggle('board3d', '3D graphics', 'Pages and duels in 3D. Turn off for flat ones, which use less battery and data.'), toggle('sound', 'Sound effects', 'Short synthesised sounds during duels.'), toggle('relaxed', 'Relaxed battle ring', 'Spins 3.5 times slower than in the original game.'), toggle('auto', 'Auto battle', 'Skips the ring: your attacks always hit, and you never block.'),
      this.art.local ? h('button', { class: 'btn', onclick: () => this.changeFiles() }, 'Replace game files') : null,
      h('button', { class: 'btn red', onclick: async () => { if (await dialog<boolean>('Erase all progress?', (close) => [h('p', {}, 'This deletes your cards, decks, heroes and stars in this browser. It cannot be undone.'), h('div', { class: 'row' }, h('button', { class: 'btn red', onclick: () => close(true) }, 'Erase progress'), h('button', { class: 'btn grey', onclick: () => close(false) }, 'Keep it'))])) { p.reset(); audio.on = true; toast('Progress erased'); this.render(); } } }, 'Erase progress'),
      h('p', { class: 'credit' }, 'Created by el_mehdi_m'))];
  }
}
export { ICON };
