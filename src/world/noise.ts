/** Repeatable random numbers from 0 to 1. */
export function dice(seed: number): () => number { let a = seed; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const spin = (x: number, z: number): number => { let h = Math.imul(x, 374761393) ^ Math.imul(z, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
/** Smooth noise from -1 to 1. */
export function noise(x: number, z: number): number {
  const i = Math.floor(x), j = Math.floor(z), u = x - i, w = z - j, a = u * u * (3 - 2 * u), b = w * w * (3 - 2 * w);
  const top = spin(i, j) * (1 - a) + spin(i + 1, j) * a, low = spin(i, j + 1) * (1 - a) + spin(i + 1, j + 1) * a;
  return (top * (1 - b) + low * b) * 2 - 1;
}
/** Several layers of noise, each finer and weaker than the last. */
export function fbm(x: number, z: number, layers = 4): number {
  let sum = 0, size = 0.5;
  for (let i = 0; i < layers; i++) { sum += noise(x, z) * size; x = x * 2.03 + 17.1; z = z * 2.03 - 9.7; size *= 0.5; }
  return sum;
}
export const smooth = (a: number, b: number, x: number): number => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
