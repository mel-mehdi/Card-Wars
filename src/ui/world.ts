import type { CardDef, QuestDef } from '../engine/types';
import type { Profile } from '../meta/save';
import { CHESTS, HALF, island, N, SIZE, type Spot } from '../world/land';
import { DAY, foeAt, foes, offer, placeName, REST, suggested, SULK, tableOf, wildAt, type Foe } from '../world/life';
import { dpr, INK, label, makeCanvas, type Assets } from '../view/assets';
import { sfx } from '../view/sound';
import type { World3D } from '../view/world3d';
import { dialog, h, toast } from './dom';

export interface Host { duel(q: QuestDef): void; go(tab: 'shop' | 'forge' | 'deck'): void; /** Coins, gems or cards changed. */ purse(): void; flat(why: string): void }
const GEMS = 5;
/** Half the width of the world map, which leaves out most of the open sea. */
const VIEW = 588;
/** A brass ring with the four directions, around the small map. */
function compassRing(): SVGSVGElement {
  const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg'), add = (tag: string, a: Record<string, string>, text = '') => { const e = document.createElementNS(NS, tag); for (const k in a) e.setAttribute(k, a[k]); e.textContent = text; svg.append(e); };
  svg.setAttribute('viewBox', '-100 -100 200 200'); svg.setAttribute('class', 'w-ring'); svg.setAttribute('aria-hidden', 'true');
  for (let k = 0; k < 8; k++) add('path', { d: k % 2 ? 'M-5 -80L0 -92L5 -80Z' : 'M-13 -76L0 -99L13 -76Z', transform: `rotate(${k * 45})`, fill: k % 2 ? '#c79a5b' : '#e3bd7c', stroke: INK, 'stroke-width': '3', 'stroke-linejoin': 'round' });
  add('circle', { r: '76', fill: 'none', stroke: INK, 'stroke-width': '17' }); add('circle', { r: '76', fill: 'none', stroke: '#d6ab6a', 'stroke-width': '11' });
  ['N', 'E', 'S', 'W'].forEach((c, i) => { const a = (i * Math.PI) / 2; add('circle', { cx: String(Math.sin(a) * 78), cy: String(-Math.cos(a) * 78), r: '12', fill: '#fff3d6', stroke: INK, 'stroke-width': '3' }); add('text', { x: String(Math.sin(a) * 78), y: String(-Math.cos(a) * 78 + 5.4), 'text-anchor': 'middle', 'font-size': '15', 'font-weight': '700', fill: INK }, c); });
  return svg;
}
const touch = matchMedia('(pointer: coarse)');

/** The open world page: the 3D island with its prompts, small map, goal marker, world map and the game for befriending creatures. */
export class WorldPage {
  readonly root = h('div', { class: 'world' });
  private world: World3D | null = null; private starting = false; private awake = false; private paintGround: typeof import('../view/world3d')['groundPicture'] | null = null;
  private prompt = h('button', { class: 'btn gold w-prompt', hidden: true, onclick: () => this.act() });
  private title = h('div', { class: 'w-title', role: 'status' });
  private goalChip = h('button', { class: 'w-goal', onclick: () => void this.map() });
  private mini = h('canvas', { class: 'w-mini', 'aria-hidden': 'true' }); private clock = h('span', { class: 'w-clock' });
  private miniBox = h('button', { class: 'w-minibox', title: 'World map (M)', 'aria-label': 'Open the world map', onclick: () => void this.map() }, this.mini, compassRing(), this.clock);
  private badge = h('button', { class: 'w-badge', title: 'Your hero and deck', onclick: () => this.host.go('deck') });
  private stick = h('div', { class: 'w-stick', hidden: true }, h('i'));
  private hint = h('p', { class: 'w-hint' });
  private jump = h('button', { class: 'btn w-jump', onclick: () => this.world?.jump() }, 'Jump');
  private game: { stop(): void; hit(): void } | null = null; private chart: { key: string; canvas: HTMLCanvasElement } | null = null; private mapOpen = false;

  constructor(private art: Assets, private profile: Profile, private host: Host) {}
  private get save() { return this.profile.save.world; }

  // ---- life cycle ----
  async show(): Promise<void> {
    this.awake = true;
    if (this.world) { this.world.refresh(); return; }
    if (this.starting) return;
    this.starting = true;
    this.root.replaceChildren(h('p', { class: 'wait' }, 'Loading the world'));
    try {
      const { World3D, groundPicture, timeOfDay } = await import('../view/world3d');
      await new Promise((r) => setTimeout(r)); // lets the message appear before the island is built
      if (!this.awake) return;
      this.paintGround = groundPicture;
      const world: World3D = new World3D(this.art, this.profile, {
        near: () => this.ask(), region: (i) => this.enter(i), act: () => this.act(), map: () => void this.map(), lost: () => this.host.flat('The open world stopped working, so the flat pages are shown.'),
        tick: () => { this.compass(); this.clock.textContent = { dawn: 'Dawn', day: 'Day', dusk: 'Dusk', night: 'Night' }[timeOfDay(this.save.clock)]; if (world.near?.kind === 'stone') this.wake(world.near); },
        stick: (s) => { this.stick.hidden = !s; if (s) { this.stick.style.transform = `translate(${s.x}px, ${s.y}px)`; (this.stick.firstChild as HTMLElement).style.transform = `translate(${s.dx}px, ${s.dy}px)`; } },
      });
      this.world = world;
      if (import.meta.env.DEV) Object.assign(window, { world_: world });
      await world.open();
      if (this.world !== world) return;
      const first = !this.save.at || (!this.save.chests.length && !this.save.friends && !Object.keys(this.profile.save.stars).length);
      this.hint.textContent = touch.matches ? 'Drag on the left to walk, on the right to look around.' : 'Walk with WASD or the arrow keys, hold Shift to run and press Space to jump. Drag to look around, E to use things, M for the map.';
      this.hint.hidden = !first; if (first) setTimeout(() => { this.hint.hidden = true; }, 16000);
      this.jump.hidden = !touch.matches;
      this.root.replaceChildren(world.canvas, this.title, this.hint, h('div', { class: 'w-corner' }, this.badge, this.goalChip), this.miniBox, this.stick, this.jump, this.prompt);
      this.hero(); this.reward();
    } catch (e) {
      console.warn('Open world unavailable', e);
      this.world?.destroy(); this.world = null;
      if (this.awake) this.host.flat('This device could not show the open world, so the flat pages are shown.');
    } finally { this.starting = false; if (this.awake && !this.world && this.root.isConnected && this.root.querySelector('.wait')) void this.show(); }
  }
  sleep(): void { this.awake = false; this.game?.stop(); this.world?.destroy(); this.world = null; }

  /** Level of the deck's hero and the way to the next one. */
  private hero(): void {
    const p = this.profile, id = p.deck.leader, l = p.leaderById.get(id)!, level = p.level(id), xp = p.save.leaders[id] ?? 0, from = level > 1 ? p.xpFor(l, level - 1) : 0, to = p.xpFor(l, level), part = Math.max(0, Math.min(1, (xp - from) / (to - from || 1)));
    this.badge.replaceChildren(h('b', {}, String(level)), h('span', {}, h('strong', {}, l.name), h('i', { role: 'img', 'aria-label': `${Math.round(part * 100)}% of the way to level ${level + 1}` }, h('u', { style: `width:${part * 100}%` }))));
  }
  // ---- places ----
  private enter(i: number): void {
    const { place } = island().regions[i], fresh = !this.save.seen.includes(place), name = placeName(this.profile.data, place);
    if (fresh) { this.save.seen.push(place); this.profile.persist(); }
    this.title.replaceChildren(h('b', {}, name), fresh ? h('span', {}, 'New place discovered') : '');
    this.title.classList.remove('show'); void this.title.offsetWidth; this.title.classList.add('show');
  }
  private wake(s: Spot): void {
    if (this.save.stones.includes(s.id)) return;
    this.save.stones.push(s.id); this.profile.persist(); sfx('stone');
    this.world!.refresh(); this.world!.celebrate(s, '#8ff3ff');
    toast('The waystone lights up. You can now travel here from the world map.');
    this.reward();
  }
  private state(i: number): { stone: boolean; heroes: number; chests: number } {
    const { place } = island().regions[i], p = this.profile, here = foes(p.data).filter((f) => f[0].place === place);
    return { stone: this.save.stones.some((s) => s.startsWith(`stone:${place}:`)), heroes: here.filter((f) => f.every((q) => p.stars(q))).length, chests: this.save.chests.filter((c) => c.startsWith(`chest:${place}:`)).length };
  }
  /** Gems for a place where nothing is left to find. */
  private reward(): void {
    island().regions.forEach(({ place }, i) => {
      const s = this.state(i);
      if (!s.stone || s.chests < CHESTS || s.heroes < 5 || this.save.explored.includes(place)) return;
      this.profile.explore(place, GEMS); sfx('win'); toast(`${placeName(this.profile.data, place)} is complete! You get ${GEMS} gems.`); this.host.purse();
    });
  }

  // ---- using things ----
  private wild(s: Spot): CardDef { return wildAt(this.profile.data, s, this.save.homes[s.id]?.[0] ?? 0); }
  private ask(): void {
    const s = this.world?.near, p = this.profile; let text = '', more = '';
    if (s && !this.game) {
      if (s.kind === 'duel') { const f = foeAt(p.data, s); if (f) { const q = offer(p, f); text = `${p.stars(q) ? 'Rematch' : 'Challenge'} ${p.leaderById.get(q.leader)!.name}`; more = `Level ${q.level}`; } }
      if (s.kind === 'chest') text = 'Open the chest';
      if (s.kind === 'stone') text = 'Travel by waystone';
      if (s.kind === 'shop') text = 'Visit the shop';
      if (s.kind === 'forge') text = 'Use the forge';
      if (s.kind === 'wild') { const c = this.wild(s); text = `Befriend ${c.name}`; more = `Rarity ${c.rarity}`; }
    }
    this.prompt.hidden = !text;
    this.prompt.replaceChildren(touch.matches ? '' : h('kbd', {}, 'E'), h('span', {}, text), more ? h('small', {}, more) : '');
  }
  private act(): void {
    if (this.game) { this.game.hit(); return; }
    const { world, profile: p } = this, s = world?.near;
    if (!world || !s) return;
    if (s.kind === 'duel') { const f = foeAt(p.data, s); if (f) this.host.duel(offer(p, f)); }
    if (s.kind === 'stone') void this.map();
    if (s.kind === 'shop' || s.kind === 'forge') { sfx('tap'); this.host.go(s.kind); }
    if (s.kind === 'chest') void this.open(s);
    if (s.kind === 'wild') this.befriend(s);
  }
  private async open(s: Spot): Promise<void> {
    const got = this.profile.loot(s.id, s.region), world = this.world!;
    if (!got) return;
    world.refresh(); world.celebrate(s); sfx('win'); this.host.purse(); this.reward();
    const text = `You found ${got.coins} coins${got.gems ? ' and a gem' : ''}.`;
    if (!got.card) { toast(text); return; }
    const { card } = got;
    await new Promise((r) => setTimeout(r, 900));
    if (this.world === world) await dialog('A card was hidden here!', (close) => [h('div', { class: 'versus' }, this.art.cardEl(card, 170), h('div', {}, h('h3', {}, card.name), h('p', {}, card.desc), h('p', { class: 'meta' }, text))), h('div', { class: 'row' }, h('button', { class: 'btn green', onclick: () => close(true) }, 'Take it'))]);
  }

  /** Three well-timed stops on a turning dial win a creature's trust. Two misses and it hides for a while. */
  private befriend(s: Spot): void {
    const world = this.world!, card = this.wild(s), slow = this.profile.save.settings.relaxed ? 1.7 : 1, [canvas, g] = makeCanvas(220 * dpr(), 220 * dpr());
    let angle = -Math.PI / 2, way = 1, at = Math.random() * 6.283, wide = 1.35 - card.rarity * 0.1, speed = (2.5 + card.rarity * 0.22) / slow, hits = 0, miss = 0, last = performance.now(), frame = 0, flash = 0, color = '#fff';
    canvas.className = 'w-dial';
    const note = h('p', { 'aria-live': 'polite' }, 'Stop the pointer in the green part, three times.'), box = h('div', { class: 'w-game', role: 'group', 'aria-label': `Befriend ${card.name}`, onpointerdown: (e: Event) => { if (e.target === quit) return; e.preventDefault(); hit(); } }), quit = h('button', { class: 'mini', onclick: () => stop() }, 'Leave it');
    const draw = (now: number): void => {
      const dt = Math.min(0.05, (now - last) / 1000); last = now; angle += way * speed * dt; flash = Math.max(0, flash - dt * 3);
      const k = dpr(); g.setTransform(k, 0, 0, k, 110 * k, 110 * k); g.clearRect(-110, -110, 220, 220);
      g.beginPath(); g.arc(0, 0, 84, 0, 7); g.lineWidth = 38; g.strokeStyle = INK; g.stroke(); g.lineWidth = 28; g.strokeStyle = '#f7ebc8'; g.stroke();
      g.beginPath(); g.arc(0, 0, 84, at - wide / 2, at + wide / 2); g.strokeStyle = '#4fae3c'; g.stroke();
      if (flash) { g.globalAlpha = flash * 0.7; g.beginPath(); g.arc(0, 0, 84, 0, 7); g.strokeStyle = color; g.stroke(); g.globalAlpha = 1; }
      g.save(); g.rotate(angle); g.beginPath(); g.moveTo(40, -9); g.lineTo(104, 0); g.lineTo(40, 9); g.closePath(); g.fillStyle = '#d6402f'; g.fill(); g.lineWidth = 4; g.strokeStyle = INK; g.stroke(); g.restore();
      g.beginPath(); g.arc(0, 0, 44, 0, 7); g.fillStyle = '#33223d'; g.fill(); for (let i = 0; i < 3; i++) label(g, '♥', (i - 1) * 24, 2, 26, i < hits ? '#ff6f91' : '#75697f', 'center', 4);
      frame = requestAnimationFrame(draw);
    };
    const stop = (): void => { cancelAnimationFrame(frame); this.game = null; box.remove(); world.hold = false; this.ask(); };
    const hit = (): void => {
      const off = Math.abs(Math.atan2(Math.sin(angle - at), Math.cos(angle - at)));
      flash = 1;
      if (off < wide / 2 + 0.04) {
        hits++; color = '#8df07f'; sfx('heal'); note.textContent = `${3 - hits} more`; way = -way; speed *= 1.16; wide *= 0.86; at = angle + way * (1.6 + Math.random() * 2.4);
        if (hits < 3) return;
        stop(); this.profile.befriend(s.id, card, REST); world.celebrate(s, '#ff8fb0'); sfx('win'); this.host.purse(); toast(`${card.name} is your friend now! It walks with you, and its card is in your collection.`);
        setTimeout(() => { if (this.world === world) world.refresh(); }, 900); return;
      }
      miss++; color = '#d6402f'; sfx('miss');
      if (miss < 2) { note.textContent = `Missed. ${card.name} is getting nervous.`; return; }
      stop(); this.profile.scare(s.id, SULK); world.refresh(); toast(`${card.name} ran off. Come back in a little while.`);
    };
    box.append(h('h2', {}, card.name), canvas, note, quit);
    world.swing(0.9, 0); world.hold = true; this.game = { stop, hit }; this.ask(); this.root.append(box); frame = requestAnimationFrame(draw);
  }

  // ---- finding the way ----
  private target(): { foe: Foe; spot: Spot } | null {
    const p = this.profile, chosen = island().spots.find((s) => s.id === this.save.goal), own = chosen && foeAt(p.data, chosen), foe = own && own.some((q) => !p.stars(q)) ? own : suggested(p), spot = foe && tableOf(p.data, foe);
    return foe && spot ? { foe, spot } : null;
  }
  private known(s: Spot): boolean { const { place } = island().regions[s.region]; return this.save.seen.includes(place); }
  private compass(): void {
    const w = this.world!, k = dpr(), D = 132, R = 105, { mini } = this, goal = this.target();
    if (mini.width !== D * k) { mini.width = mini.height = D * k; }
    const g = mini.getContext('2d')!, map = this.sheet(), s = map.width / SIZE, z = D / (R * 2);
    g.setTransform(k, 0, 0, k, 0, 0); g.save(); g.beginPath(); g.arc(D / 2, D / 2, D / 2, 0, 7); g.clip(); g.fillStyle = '#2f6f96'; g.fillRect(0, 0, D, D);
    g.drawImage(map, (w.at.x + HALF - R) * s, (w.at.z + HALF - R) * s, R * 2 * s, R * 2 * s, 0, 0, D, D);
    const dot = (x: number, y: number, r: number, c: string) => { g.beginPath(); g.arc(x, y, r, 0, 7); g.fillStyle = c; g.fill(); g.lineWidth = 2; g.strokeStyle = INK; g.stroke(); };
    for (const p of w.land.spots) {
      const x = D / 2 + (p.x - w.at.x) * z, y = D / 2 + (p.z - w.at.z) * z, c = { duel: '#ffd23f', stone: this.save.stones.includes(p.id) ? '#8ff3ff' : '#a79f94', shop: '#ff6f5a', forge: '#a06ee0' }[p.kind as string];
      if (c && x > -6 && y > -6 && x < D + 6 && y < D + 6) dot(x, y, p.kind === 'duel' ? 3.6 : 4.6, p.kind === 'duel' && foeAt(this.profile.data, p)?.every((q) => this.profile.stars(q)) ? '#fffaf0' : c);
    }
    if (goal) { const dx = (goal.spot.x - w.at.x) * z, dy = (goal.spot.z - w.at.z) * z, d = Math.hypot(dx, dy), m = Math.min(1, (D / 2 - 9) / (d || 1)); dot(D / 2 + dx * m, D / 2 + dy * m, 6, '#ff4d3a'); }
    g.translate(D / 2, D / 2); g.rotate(Math.PI - w.turn); g.beginPath(); g.moveTo(0, -9); g.lineTo(6.5, 7); g.lineTo(0, 3.5); g.lineTo(-6.5, 7); g.closePath(); g.fillStyle = '#fff'; g.fill(); g.lineWidth = 2.5; g.strokeStyle = INK; g.stroke(); g.restore();
    if (!goal) { this.goalChip.hidden = true; return; }
    const dx = goal.spot.x - w.at.x, dz = goal.spot.z - w.at.z, far = Math.round(Math.hypot(dx, dz)), q = offer(this.profile, goal.foe), text = `${this.profile.leaderById.get(q.leader)!.name}, level ${q.level}`;
    this.goalChip.hidden = far < 9;
    if (!this.goalChip.firstChild) this.goalChip.append(h('i', { 'aria-hidden': 'true' }), h('span'), h('b'));
    const [arrow, name, way] = this.goalChip.children as unknown as HTMLElement[];
    arrow.style.transform = `rotate(${w.yaw + Math.PI - Math.atan2(dx, dz)}rad)`; if (name.textContent !== text) name.textContent = text; if (way.textContent !== `${far} m`) way.textContent = `${far} m`;
  }
  /** The island from above, with the sea and with clouds of paper over places not visited yet. */
  private sheet(): HTMLCanvasElement {
    const key = this.save.seen.join();
    if (this.chart?.key === key) return this.chart.canvas;
    const land = island(), P = 1024, [c, g] = makeCanvas(P, P), [v, vg] = makeCanvas(N, N), veil = vg.createImageData(N, N), seen = land.regions.map((r) => this.save.seen.includes(r.place));
    for (let k = 0; k < land.h.length; k++) {
      const y = land.h[k], shade = k % N && k % N < N - 1 ? (land.h[k - 1] - land.h[k + 1]) * 13 : 0, d = veil.data, o = k * 4;
      if (y < 0) { const deep = Math.min(1, -y / 7); d[o] = 70 - 36 * deep; d[o + 1] = 160 - 62 * deep; d[o + 2] = 186 - 46 * deep; d[o + 3] = 170 + 80 * deep; }
      else if (!seen[land.zone[k]]) { d[o] = 226; d[o + 1] = 205; d[o + 2] = 160; d[o + 3] = 246; }
      else { d[o] = d[o + 1] = d[o + 2] = shade > 0 ? 0 : 255; d[o + 3] = Math.min(80, Math.abs(shade)); }
    }
    vg.putImageData(veil, 0, 0); g.imageSmoothingQuality = 'high';
    g.drawImage(this.paintGround!(land), 0, 0, P, P); g.drawImage(v, 0, 0, P, P);
    this.chart = { key, canvas: c };
    return c;
  }
  private async map(): Promise<void> {
    const { world, profile: p } = this;
    if (!world || this.mapOpen || this.game) return;
    this.mapOpen = true; sfx('tap');
    const land = world.land, spot = (x: number, z: number) => `left:${((x + VIEW) / VIEW) * 50}%;top:${((z + VIEW) / VIEW) * 50}%`, goal = this.target()?.spot, [c, g] = makeCanvas(1024, 1024);
    c.className = 'w-sheet'; { const s = this.sheet(), k = s.width / SIZE; g.drawImage(s, (HALF - VIEW) * k, (HALF - VIEW) * k, VIEW * 2 * k, VIEW * 2 * k, 0, 0, 1024, 1024); }
    const chosen = await dialog<Spot>('World map', (close) => [
      h('div', { class: 'atlas' }, h('div', { class: 'atlas-map' }, c,
        ...land.regions.map((r) => (this.save.seen.includes(r.place) ? h('span', { class: 'at-name', style: spot(r.x, r.z - 122) }, placeName(p.data, r.place)) : h('span', { class: 'at-name off', style: spot(r.x, r.z) }, '?'))),
        ...land.spots.filter((s) => s.kind === 'duel' && this.known(s)).map((s) => { const f = foeAt(p.data, s)!, q = offer(p, f), done = f.every((x) => p.stars(x)), name = p.leaderById.get(q.leader)!.name; return h('button', { class: `at-pin${done ? ' done' : ''}${s === goal ? ' goal' : ''}`, style: spot(s.x, s.z), title: `${name}, level ${q.level}${done ? ', beaten' : ''}`, 'aria-label': `Mark ${name}, level ${q.level}${done ? ', beaten' : ''}`, onclick: () => close(s) }, this.art.spriteEl(p.leaderById.get(q.leader)!.art, 24, 24, true)); }),
        ...land.spots.filter((s) => s.kind === 'stone').map((s) => { const on = this.save.stones.includes(s.id), name = placeName(p.data, land.regions[s.region].place); return on || this.known(s) ? h('button', { class: `at-stone${on ? ' on' : ''}`, style: spot(s.x, s.z), disabled: !on, title: on ? `Travel to ${name}` : 'Waystone not found yet', 'aria-label': on ? `Travel to ${name}` : `Waystone in ${name}, not found yet`, onclick: () => close(s) }) : null; }),
        h('i', { class: 'at-me', style: `${spot(world.at.x, world.at.z)};--turn:${Math.PI - world.turn}rad` })),
      h('div', { class: 'atlas-list' }, h('p', { class: 'meta' }, 'Choose a lit waystone to travel there, or a hero to mark the way.'),
        h('ul', {}, ...land.regions.map((r, i) => { const s = this.state(i), seen = this.save.seen.includes(r.place); return h('li', { class: this.save.explored.includes(r.place) ? 'full' : undefined }, h('b', {}, seen ? placeName(p.data, r.place) : 'Undiscovered'), h('span', {}, seen ? `Heroes ${s.heroes} of 5, chests ${s.chests} of ${CHESTS}` : 'Follow the roads to find it')); })),
        h('p', { class: 'meta' }, `Friends made: ${this.save.friends}. Day ${Math.floor(this.save.clock / DAY) + 1}. Completing a place earns ${GEMS} gems.`),
        h('div', { class: 'row', role: 'group', 'aria-label': 'Rest until' }, h('span', { class: 'w-rest' }, 'Rest until'), ...([['morning', 0.1], ['sunset', 0.58], ['night', 0.74]] as const).map(([name, at]) => h('button', { class: 'mini', onclick: () => { p.rest(at, DAY); (document.querySelector('dialog[open]') as HTMLDialogElement).close(); toast(`You rested until ${name}.`); } }, name))),
        h('button', { class: 'btn grey', onclick: () => (document.querySelector('dialog[open]') as HTMLDialogElement).close() }, 'Close'))),
    ]);
    this.mapOpen = false;
    if (!chosen || this.world !== world) return;
    if (chosen.kind === 'duel') { this.save.goal = chosen.id; p.persist(); this.compass(); toast(`The red dot now leads to ${p.leaderById.get(foeAt(p.data, chosen)![0].leader)!.name}.`); return; }
    sfx('stone'); this.root.classList.add('fade');
    await new Promise((r) => setTimeout(r, 260));
    if (this.world === world) { world.visit(chosen); world.celebrate(chosen, '#8ff3ff'); }
    this.root.classList.remove('fade');
  }
}
