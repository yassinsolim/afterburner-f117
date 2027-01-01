import { Vector3 } from 'three';

export const DEG = Math.PI / 180;
export const GRAVITY = 9.80665;
/** Metres per second to knots. */
export const KNOTS = 1.943844;
/** Metres to feet. */
export const FEET = 3.28084;

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
/** Frame-rate independent approach of `a` to `b`; `rate` is in 1/s. */
export const damp = (a: number, b: number, rate: number, dt: number): number => b + (a - b) * Math.exp(-rate * dt);

export function smoothstep(lo: number, hi: number, v: number): number {
  const t = clamp((v - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Angle to add to `a` to reach `b`, in -PI..PI. */
export function wrapAngle(a: number): number {
  return a - Math.PI * 2 * Math.round(a / (Math.PI * 2));
}

/** Angle between two vectors of any length; 0 when either is zero. */
export function angleBetween(a: Vector3, b: Vector3): number {
  const l = a.length() * b.length();
  return l > 1e-9 ? Math.acos(clamp(a.dot(b) / l, -1, 1)) : 0;
}

/** Compass heading of a direction in radians, 0 = north (-Z), clockwise. */
export function headingOf(d: Vector3): number {
  const h = Math.atan2(d.x, -d.z);
  return h < 0 ? h + Math.PI * 2 : h;
}

export type Random = () => number;

/** Seeded generator (mulberry32), so every world and mission is the same on each run. */
export function seeded(seed: number): Random {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(x: number, y: number): number {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Value noise, 0..1. */
export function noise2(x: number, y: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  return lerp(
    lerp(hash2(xi, yi), hash2(xi + 1, yi), u),
    lerp(hash2(xi, yi + 1), hash2(xi + 1, yi + 1), u),
    v,
  );
}

/** Fractal noise, 0..1. */
export function fbm2(x: number, y: number, octaves: number): number {
  let sum = 0;
  let amp = 0.5;
  let total = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise2(x, y);
    total += amp;
    // Rotating each octave hides the lattice.
    const nx = 1.6 * x + 1.2 * y + 17.3;
    y = -1.2 * x + 1.6 * y + 9.1;
    x = nx;
    amp *= 0.5;
  }
  return sum / total;
}

/** Ridged fractal noise, 0..1, for mountain crests. */
export function ridged2(x: number, y: number, octaves: number): number {
  let sum = 0;
  let amp = 0.5;
  let total = 0;
  for (let i = 0; i < octaves; i++) {
    const r = 1 - Math.abs(noise2(x, y) * 2 - 1);
    sum += amp * r * r;
    total += amp;
    const nx = 1.6 * x + 1.2 * y + 31.7;
    y = -1.2 * x + 1.6 * y + 3.3;
    x = nx;
    amp *= 0.5;
  }
  return sum / total;
}
