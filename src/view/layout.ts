import type { Side } from '../engine/types';
export interface Rect { x: number; y: number; w: number; h: number }
export const CARD_RATIO = 479 / 338;
export const inside = (r: Rect, x: number, y: number): boolean => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
export interface Layout { portrait: boolean; tiles: [Rect[], Rect[]]; heroes: [Rect, Rect]; hand: Rect; panel: Rect; cardW: number }

/** Places everything for any screen size. Index 0 is the player (bottom), 1 the opponent (top). */
export function layout(w: number, h: number): Layout {
  const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
  const gap = clamp(w * 0.006, 3, 8);
  const tiles = (x: number, y: number, bw: number, bh: number): [Rect[], Rect[]] => {
    const tw = (bw - gap * 5) / 4, th = (bh - gap * 3) / 2;
    const row = (top: number) => [0, 1, 2, 3].map((i) => ({ x: x + gap + i * (tw + gap), y: top, w: tw, h: th }));
    return [row(y + gap * 2 + th), row(y + gap)];
  };
  if (h > w * 0.95) {
    const bar = clamp(h * 0.068, 44, 74), panelH = clamp(h * 0.19, 128, 210), handH = clamp(h * 0.145, 84, 190);
    const boardH = h - bar * 2 - panelH - handH;
    return {
      portrait: true, tiles: tiles(0, bar, w, boardH), heroes: [{ x: 0, y: bar + boardH, w, h: bar }, { x: 0, y: 0, w, h: bar }],
      hand: { x: 0, y: h - panelH - handH, w, h: handH }, panel: { x: 0, y: h - panelH, w, h: panelH }, cardW: (handH - 16) / CARD_RATIO,
    };
  }
  const side = clamp(w * 0.145, 104, 210), panelW = clamp(w * 0.215, 176, 310), handH = clamp(h * 0.25, 88, 210);
  const bw = w - side - panelW, bh = h - handH;
  return {
    portrait: false, tiles: tiles(side, 0, bw, bh),
    heroes: [{ x: 0, y: h / 2, w: side, h: h / 2 }, { x: 0, y: 0, w: side, h: h / 2 }],
    hand: { x: side, y: bh, w: bw, h: handH }, panel: { x: w - panelW, y: 0, w: panelW, h }, cardW: (handH - 20) / CARD_RATIO,
  };
}

/** Where the creature card and the building strip sit on a landscape tile. */
export function slots(t: Rect, side: Side): { creature: Rect; building: Rect } {
  const strip = Math.min(t.h * 0.24, 64), pad = 4;
  const ch = Math.min(t.h - strip - pad * 3, (t.w - pad * 2) * CARD_RATIO), cw = ch / CARD_RATIO, x = t.x + (t.w - cw) / 2;
  const free = t.h - strip - pad - ch;
  return side === 0
    ? { creature: { x, y: t.y + free / 2, w: cw, h: ch }, building: { x: t.x + pad, y: t.y + t.h - strip - pad, w: t.w - pad * 2, h: strip } }
    : { creature: { x, y: t.y + strip + pad + free / 2, w: cw, h: ch }, building: { x: t.x + pad, y: t.y + pad, w: t.w - pad * 2, h: strip } };
}

/** Hand cards, overlapping when space runs out. */
export function handRects(l: Layout, n: number): Rect[] {
  const h = l.cardW * CARD_RATIO, room = l.hand.w - 16, step = n > 1 ? Math.min(l.cardW + 6, (room - l.cardW) / (n - 1)) : 0;
  const x0 = l.hand.x + (l.hand.w - (step * (n - 1) + l.cardW)) / 2;
  return Array.from({ length: n }, (_, i) => ({ x: x0 + i * step, y: l.hand.y + l.hand.h - h - 5, w: l.cardW, h }));
}
