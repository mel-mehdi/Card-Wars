/** Small synthesised effects; nothing is loaded until the first sound plays. */
type Note = [freq: number, end: number, start: number, length: number, type?: OscillatorType, gain?: number];
const FX: Record<string, Note[]> = {
  tap: [[520, 620, 0, 0.05, 'triangle', 0.12]],
  card: [[300, 180, 0, 0.09, 'triangle', 0.25]],
  floop: [[330, 660, 0, 0.12, 'square', 0.1], [660, 990, 0.09, 0.14, 'square', 0.08]],
  spell: [[440, 1320, 0, 0.28, 'sine', 0.2], [660, 1760, 0.06, 0.3, 'sine', 0.12]],
  hit: [[180, 60, 0, 0.14, 'sawtooth', 0.25]],
  crit: [[240, 50, 0, 0.24, 'sawtooth', 0.3], [900, 300, 0, 0.12, 'square', 0.1]],
  block: [[700, 500, 0, 0.07, 'square', 0.12], [420, 380, 0.03, 0.1, 'triangle', 0.2]],
  miss: [[260, 140, 0, 0.18, 'sine', 0.18]],
  death: [[300, 70, 0, 0.35, 'triangle', 0.25]],
  land: [[120, 42, 0, 0.2, 'sine', 0.4], [210, 70, 0, 0.07, 'triangle', 0.18]],
  heal: [[523, 784, 0, 0.16, 'sine', 0.12], [784, 1175, 0.09, 0.22, 'sine', 0.09]],
  buff: [[392, 588, 0, 0.13, 'triangle', 0.13]],
  debuff: [[440, 262, 0, 0.18, 'triangle', 0.13]],
  turn: [[494, 494, 0, 0.1, 'triangle', 0.14], [740, 740, 0.09, 0.22, 'triangle', 0.14]],
  foe: [[247, 247, 0, 0.12, 'triangle', 0.16], [185, 185, 0.11, 0.24, 'triangle', 0.16]],
  danger: [[70, 44, 0, 0.16, 'sine', 0.5], [62, 40, 0.2, 0.2, 'sine', 0.4], [70, 44, 0.8, 0.16, 'sine', 0.4], [62, 40, 1, 0.2, 'sine', 0.3]],
  step: [[130, 70, 0, 0.05, 'triangle', 0.05]],
  jump: [[260, 520, 0, 0.13, 'sine', 0.1]],
  stone: [[392, 392, 0, 0.5, 'sine', 0.1], [587, 587, 0.12, 0.5, 'sine', 0.1], [880, 880, 0.24, 0.8, 'sine', 0.1]],
  win: [[523, 523, 0, 0.14, 'square', 0.1], [659, 659, 0.13, 0.14, 'square', 0.1], [784, 784, 0.26, 0.14, 'square', 0.1], [1047, 1047, 0.39, 0.4, 'square', 0.1]],
  lose: [[392, 380, 0, 0.25, 'triangle', 0.2], [330, 320, 0.22, 0.25, 'triangle', 0.2], [262, 200, 0.44, 0.5, 'triangle', 0.2]],
};
export type Fx = keyof typeof FX;
let ctx: AudioContext | null = null;
export const audio = { on: true };
export function sfx(name: string): void {
  if (!audio.on || !FX[name]) return;
  try {
    ctx ??= new AudioContext();
    if (ctx.state === 'suspended') void ctx.resume();
    for (const [f, end, at, len, type = 'sine', gain = 0.2] of FX[name]) {
      const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime + at;
      o.type = type; o.frequency.setValueAtTime(f, t); o.frequency.exponentialRampToValueAtTime(end, t + len);
      g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.001, t + len);
      o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + len);
    }
  } catch { /* audio unavailable */ }
}
