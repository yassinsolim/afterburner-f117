import { clamp, fbm2, lerp, noise2, ridged2, seeded, smoothstep } from '../core/math';

/** Ground height in metres; below 0 is under water. */
export interface Terrain {
  height(x: number, z: number): number;
}

/** Height of whatever an aircraft would hit: land or the sea surface. */
export const surface = (t: Terrain, x: number, z: number): number => Math.max(0, t.height(x, z));

/** True when nothing but air lies between two points. */
export function lineOfSight(
  t: Terrain,
  a: { x: number; y: number; z: number },
  b: { x: number; y: number; z: number },
): boolean {
  const steps = clamp(Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 120), 2, 80);
  for (let i = 1; i < steps; i++) {
    const k = i / steps;
    if (t.height(lerp(a.x, b.x, k), lerp(a.z, b.z, k)) > lerp(a.y, b.y, k)) return false;
  }
  return true;
}

export interface Island {
  x: number;
  z: number;
  /** Distance from the centre to the mean shoreline. */
  radius: number;
  peak: number;
}

/** A levelled spot for a building. */
export interface Pad {
  x: number;
  z: number;
  y: number;
  radius: number;
}

const SEABED = -45;

export class Archipelago implements Terrain {
  constructor(
    readonly islands: Island[],
    readonly pads: Pad[] = [],
  ) {}

  islandHeight(s: Island, x: number, z: number): number {
    const dx = x - s.x;
    const dz = z - s.z;
    const reach = s.radius * 1.45;
    const sq = dx * dx + dz * dz;
    if (sq > reach * reach) return SEABED;
    const coast = (fbm2(x * 0.0011 + s.x, z * 0.0011, 4) - 0.5) * 0.75;
    const d = Math.sqrt(sq) / s.radius + coast;
    if (d >= 1.18) return SEABED;
    const body = 1 - smoothstep(0, 1, d);
    const ridge = ridged2(x * 0.00125 + 7.1, z * 0.00125 + s.radius, 6);
    const rocky = body ** 1.25 * (0.3 + 1.05 * ridge);
    const shelf = lerp(SEABED, 7, smoothstep(1.18, 0.9, d));
    return shelf + s.peak * rocky + body * 14 * fbm2(x * 0.01, z * 0.01, 3);
  }

  height(x: number, z: number): number {
    let h = SEABED;
    for (const s of this.islands) h = Math.max(h, this.islandHeight(s, x, z));
    for (const p of this.pads) {
      const d = Math.hypot(x - p.x, z - p.z);
      if (d < p.radius * 2.2) h = lerp(p.y, h, smoothstep(p.radius, p.radius * 2.2, d));
    }
    return h;
  }
}

/** Islands scattered over a disc, none closer than they are wide. */
export function scatterIslands(seed: number, count: number, extent: number, keepOut: number): Island[] {
  const rand = seeded(seed);
  const list: Island[] = [];
  for (let tries = 0; list.length < count && tries < 2000; tries++) {
    const angle = rand() * Math.PI * 2;
    const dist = keepOut + Math.sqrt(rand()) * (extent - keepOut);
    const radius = 500 + rand() ** 2 * 1700;
    const s = { x: Math.sin(angle) * dist, z: Math.cos(angle) * dist, radius, peak: radius * (0.32 + rand() * 0.26) };
    if (dist - radius * 1.45 < keepOut * 0.35) continue;
    if (list.every((o) => Math.hypot(o.x - s.x, o.z - s.z) > (o.radius + s.radius) * 1.25)) list.push(s);
  }
  return list;
}

/** A winding desert canyon that runs towards -Z, with a river on its floor. */
export class Canyon implements Terrain {
  static readonly RIM = 500;

  centre(z: number): number {
    return 560 * Math.sin(z / 1900) + 50 * Math.sin(z / 760 + 1.3);
  }

  /** d(centre)/dz */
  slope(z: number): number {
    return (560 / 1900) * Math.cos(z / 1900) + (50 / 760) * Math.cos(z / 760 + 1.3);
  }

  /** Signed distance from the centre line, positive to +X. */
  offset(x: number, z: number): number {
    return (x - this.centre(z)) / Math.hypot(1, this.slope(z));
  }

  height(x: number, z: number): number {
    const signed = this.offset(x, z);
    const d = Math.abs(signed);
    const side = signed > 0 ? 50 : 0;
    const inner = 150 + 46 * noise2(z * 0.0023 + side, side);
    const rough = (fbm2(x * 0.012, z * 0.012, 4) - 0.5) * 46;
    const river = 30 + 9 * noise2(z * 0.006, 4.2);
    const floor = -9 + 19 * smoothstep(river - 8, river + 16, d) + 20 * smoothstep(60, inner, d);
    const t = clamp((d + rough - inner) / 175, 0, 1);
    // Cliffs and ledges: most of each step's rise happens over a small part of it.
    const bands = 4;
    const band = Math.min(Math.floor(t * bands), bands - 1);
    const within = t * bands - band;
    const wall = (band + smoothstep(0.12, 0.62, within) * 0.88 + within * 0.12) / bands;
    const rim = Canyon.RIM + 110 * (fbm2(x * 0.0016, z * 0.0016, 3) - 0.5);
    const far = smoothstep(300, 900, d);
    const plateau = far * (fbm2(x * 0.0011 + 3, z * 0.0011, 5) - 0.35) * 260;
    const mesa = far * smoothstep(0.6, 0.66, noise2(x * 0.00065 + 9, z * 0.00065)) * 260;
    return floor + wall * (rim + plateau + mesa - floor);
  }
}
