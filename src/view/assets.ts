import type { CardDef, Faction, GameData } from '../engine/types';
import type { FileSet } from './game-files';

export const FONT = '"Arial Rounded MT Bold", "Baloo 2", "Trebuchet MS", system-ui, sans-serif';
export const INK = '#1a1420';
export const TINT: Record<Faction, string> = { Corn: '#ffe34d', Plains: '#6ccdf0', Swamp: '#8cc152', Cotton: '#f58abb', Sand: '#e9bf78', Universal: '#cbb8f0' };
export const LAND_NAME: Record<Faction, string> = { Corn: 'Corn Fields', Plains: 'Blue Plains', Swamp: 'Useless Swamp', Cotton: 'Nice Lands', Sand: 'Sandy Lands', Universal: 'Rainbow' };
export const ICON: Record<Faction, string> = { Corn: 'UI_CornIcon', Plains: 'UI_PlainsIcon', Swamp: 'UI_SwampIcon', Cotton: 'UI_CottonIcon', Sand: 'UI_SandIcon', Universal: 'UI_ColorlessIcon' };
type G = CanvasRenderingContext2D;

export const dpr = (): number => Math.min(2, Math.max(1, window.devicePixelRatio || 1));
export function makeCanvas(w: number, h: number): [HTMLCanvasElement, G] {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  return [c, c.getContext('2d')!];
}
export function roundRect(g: G, x: number, y: number, w: number, h: number, r: number): void { g.beginPath(); g.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2)); }

/** Text with the game's thick ink outline. */
export function label(g: G, text: string, x: number, y: number, size: number, fill = '#fff', align: CanvasTextAlign = 'center', stroke = size * 0.22, maxW?: number): void {
  g.font = `700 ${size}px ${FONT}`; g.textAlign = align; g.textBaseline = 'middle';
  if (stroke) { g.lineJoin = 'round'; g.lineWidth = stroke; g.strokeStyle = INK; g.strokeText(text, x, y, maxW); }
  g.fillStyle = fill; g.fillText(text, x, y, maxW);
}

export class Assets {
  private pages: HTMLImageElement[] = [];
  private cache = new Map<string, HTMLCanvasElement>();
  /** `local` is true when the art came from the player's own files instead of the server. */
  constructor(readonly data: GameData, readonly local: boolean) {}

  /** Data published next to the site, or null when this copy ships without it. */
  static async published(base: string): Promise<GameData | null> {
    const res = await fetch(`${base}data.json`);
    if (res.status >= 500) throw new Error(`The server answered with error ${res.status}.`);
    // Hosts often answer unknown paths with the start page, so check the type as well.
    return res.ok && res.headers.get('content-type')?.includes('json') ? ((await res.json()) as GameData) : null;
  }
  static async load(data: GameData, source: string | FileSet, progress: (done: number, total: number) => void): Promise<Assets> {
    const a = new Assets(data, typeof source !== 'string');
    let done = 0;
    const total = a.data.atlases.length;
    progress(0, total);
    a.pages = await Promise.all(a.data.atlases.map(async (name) => {
      const img = new Image();
      const url = typeof source === 'string' ? `${source}${name}.webp` : URL.createObjectURL(source.get(`${name}.webp`)!);
      img.src = url;
      try { await img.decode(); } catch { throw new Error(`${name}.webp could not be read.`); }
      if (typeof source !== 'string') URL.revokeObjectURL(url);
      progress(++done, total);
      return img;
    }));
    return a;
  }

  draw(g: G, name: string, x: number, y: number, w: number, h: number): void {
    const s = this.data.sprites[name];
    if (s) g.drawImage(this.pages[s[0]], s[1], s[2], s[3], s[4], x, y, w, h);
  }
  /** Draws a sprite inside a box without distorting it. */
  fit(g: G, name: string, x: number, y: number, w: number, h: number): void {
    const s = this.data.sprites[name];
    if (!s) return;
    const k = Math.min(w / s[3], h / s[4]), dw = s[3] * k, dh = s[4] * k;
    this.draw(g, name, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
  }
  /** Fills a box completely, cropping the overflow. */
  cover(g: G, name: string, x: number, y: number, w: number, h: number): void {
    const s = this.data.sprites[name];
    if (!s) return;
    const k = Math.max(w / s[3], h / s[4]), sw = w / k, sh = h / k;
    g.drawImage(this.pages[s[0]], s[1] + (s[3] - sw) / 2, s[2] + (s[4] - sh) / 2, sw, sh, x, y, w, h);
  }

  private cached(key: string, w: number, h: number, paint: (g: G) => void): HTMLCanvasElement {
    let c = this.cache.get(key);
    if (c) this.cache.delete(key); // re-insert to keep recently used entries last
    else {
      const [canvas, g] = makeCanvas(w, h);
      g.imageSmoothingQuality = 'high';
      paint(g);
      c = canvas;
      if (this.cache.size > 220) this.cache.delete(this.cache.keys().next().value!);
    }
    this.cache.set(key, c);
    return c;
  }

  /**
   * A complete card, painted once per size and then reused as a bitmap.
   * `board` leaves the stat row empty so live values can be drawn over it.
   */
  card(def: CardDef, cssWidth: number, board = false): HTMLCanvasElement {
    const w = Math.round(cssWidth * dpr()), k = w / 338;
    return this.cached(`${def.id}|${w}|${board ? 1 : 0}`, w, 479 * k, (g) => {
      g.scale(k, k);
      const tint = TINT[def.faction];
      g.fillStyle = INK; roundRect(g, 4, 4, 330, 471, 18); g.fill();
      this.draw(g, def.art, 14, 12, 310, 312);
      const paper = g.createLinearGradient(0, 312, 0, 470);
      paper.addColorStop(0, '#fffdf2'); paper.addColorStop(1, tint);
      g.fillStyle = paper; g.fillRect(14, 316, 310, 150);
      g.fillStyle = INK; g.fillRect(14, 313, 310, 5);
      const frame = this.frameName(def);
      if (frame === 'Frame_White') g.drawImage(this.tintedFrame(tint), 0, 0, 338, 479);
      else this.draw(g, frame, 0, 0, 338, 479);
      // Cost gem and landscape badge
      g.beginPath(); g.arc(54, 54, 41, 0, 7); g.fillStyle = '#5b2a9d'; g.fill(); g.lineWidth = 7; g.strokeStyle = INK; g.stroke();
      label(g, String(def.cost), 54, 58, 60);
      g.beginPath(); g.arc(288, 50, 34, 0, 7); g.fillStyle = '#fffdf2'; g.fill(); g.lineWidth = 6; g.stroke();
      this.fit(g, ICON[def.faction], 264, 26, 48, 48);
      this.cardName(g, def.name);
      if (def.type === 'creature') { if (!board) this.stats(g, def.atk!, def.def!); }
      else label(g, def.type === 'spell' ? 'SPELL' : 'BUILDING', 169, 436, 34, '#3a2b45', 'center', 0);
    });
  }
  private frameName(def: CardDef): string {
    const special: Record<string, string> = { Gold: 'Frame_Gold', Obsidian: 'Frame_Obsidian', Halloween: 'Frame_Halloween', Christmas: 'Frame_Christmas', FionnaCake: 'Frame_FC' };
    return special[def.quality] ?? 'Frame_White';
  }
  private tintedFrame(color: string): HTMLCanvasElement {
    return this.cached(`frame|${color}`, 338, 479, (g) => {
      // Only the border is wanted: the middle would cover the art and text.
      g.beginPath(); g.rect(0, 0, 338, 479); g.rect(16, 16, 306, 447); g.clip('evenodd');
      this.draw(g, 'Frame_White', 0, 0, 338, 479);
      g.globalCompositeOperation = 'source-atop'; g.globalAlpha = 0.99;
      const [t, tg] = makeCanvas(338, 479);
      this.draw(tg, 'Frame_White', 0, 0, 338, 479);
      tg.globalCompositeOperation = 'multiply'; tg.fillStyle = color; tg.fillRect(0, 0, 338, 479);
      g.drawImage(t, 0, 0);
    });
  }
  private cardName(g: G, name: string): void {
    const words = name.split(' ');
    let lines = [name];
    g.font = `700 38px ${FONT}`;
    if (g.measureText(name).width > 292 && words.length > 1) {
      let cut = 1, best = Infinity;
      for (let i = 1; i < words.length; i++) {
        const worst = Math.max(g.measureText(words.slice(0, i).join(' ')).width, g.measureText(words.slice(i).join(' ')).width);
        if (worst < best) { best = worst; cut = i; }
      }
      lines = [words.slice(0, cut).join(' '), words.slice(cut).join(' ')];
    }
    lines.forEach((l, i) => label(g, l, 169, (lines.length > 1 ? 341 : 357) + i * 36, 36, INK, 'center', 0, 296));
  }
  /** Attack and defense row in card coordinates (338 wide). */
  stats(g: G, atk: number, def: number, atkColor = '#fff', defColor = '#fff'): void {
    this.fit(g, 'Combat_Icon_ATK', 22, 396, 46, 70);
    label(g, String(atk), 108, 434, 58, atkColor);
    this.fit(g, 'Combat_Icon_DEF', 174, 402, 54, 62);
    label(g, String(def), 272, 434, 58, defColor);
  }

  // ---- DOM helpers ----
  private observer = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { this.observer.unobserve(e.target); (e.target as HTMLCanvasElement & { paint?: () => void }).paint?.(); }
  }, { rootMargin: '200px' });
  /** Card as an element. Painted only once it scrolls into view. */
  cardEl(def: CardDef, width: number): HTMLCanvasElement {
    const k = dpr(), [c, g] = makeCanvas(width * k, (width * k * 479) / 338);
    c.className = 'card-art'; c.style.width = `${width}px`; c.setAttribute('role', 'img'); c.setAttribute('aria-label', def.name);
    (c as HTMLCanvasElement & { paint?: () => void }).paint = () => g.drawImage(this.card(def, width), 0, 0, c.width, c.height);
    this.observer.observe(c);
    return c;
  }
  spriteEl(name: string, w: number, h = w, cover = false): HTMLCanvasElement {
    const k = dpr(), [c, g] = makeCanvas(w * k, h * k);
    c.className = 'sprite'; c.style.width = `${w}px`; c.style.height = `${h}px`; c.setAttribute('aria-hidden', 'true');
    g.imageSmoothingQuality = 'high';
    if (cover) this.cover(g, name, 0, 0, w * k, h * k); else this.fit(g, name, 0, 0, w * k, h * k);
    return c;
  }
}
