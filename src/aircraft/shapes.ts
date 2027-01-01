import { BufferAttribute, BufferGeometry, Vector3 } from 'three';
import { mergeGeometries, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { lerp } from '../core/math';

/** Small kit for building aircraft from cross-sections, flat facets and aerofoils. */

export type Point = [x: number, y: number, z: number];

const a = new Vector3();
const b = new Vector3();
const c = new Vector3();
const normal = new Vector3();
const middle = new Vector3();

/** Collects triangles and turns each one to face away from a point inside the shape. */
class Shell {
  private readonly data: number[] = [];

  add(p: Point, q: Point, r: Point, inside: Point): void {
    a.fromArray(p);
    b.fromArray(q);
    c.fromArray(r);
    middle.copy(a).add(b).add(c).divideScalar(3);
    normal.subVectors(b, a).cross(c.sub(a));
    if (normal.lengthSq() < 1e-12) return;
    const outward = normal.dot(middle.sub(c.fromArray(inside))) >= 0;
    this.data.push(...p, ...(outward ? q : r), ...(outward ? r : q));
  }

  /** `crease` is the angle in radians above which an edge stays sharp. */
  build(crease: number): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(Float32Array.from(this.data), 3));
    g.computeVertexNormals();
    return crease > 0 ? toCreasedNormals(g, crease) : g;
  }
}

/** Flat triangles by point name, mirrored to the left side. Each one faces away from `inside`. */
export function facets(points: Record<string, Point>, triangles: string[], inside: (p: Point) => Point): BufferGeometry {
  const shell = new Shell();
  for (const t of triangles) {
    const [p, q, r] = t.split(' ').map((n) => points[n]);
    const mid: Point = [(p[0] + q[0] + r[0]) / 3, (p[1] + q[1] + r[1]) / 3, (p[2] + q[2] + r[2]) / 3];
    const core = inside(mid);
    shell.add(p, q, r, core);
    const flip = (v: Point): Point => [-v[0], v[1], v[2]];
    shell.add(flip(p), flip(q), flip(r), flip(core));
  }
  return shell.build(0);
}

/** Skin over a row of closed rings with the same number of points. */
export function loft(rings: Point[][], crease = 0.6): BufferGeometry {
  const shell = new Shell();
  const centres = rings.map((ring): Point => {
    const sum = ring.reduce((s, p): Point => [s[0] + p[0], s[1] + p[1], s[2] + p[2]], [0, 0, 0]);
    return [sum[0] / ring.length, sum[1] / ring.length, sum[2] / ring.length];
  });
  for (let i = 0; i + 1 < rings.length; i++) {
    const r0 = rings[i];
    const r1 = rings[i + 1];
    const core: Point = [
      (centres[i][0] + centres[i + 1][0]) / 2,
      (centres[i][1] + centres[i + 1][1]) / 2,
      (centres[i][2] + centres[i + 1][2]) / 2,
    ];
    for (let k = 0; k < r0.length; k++) {
      const n = (k + 1) % r0.length;
      shell.add(r0[k], r0[n], r1[k], core);
      shell.add(r0[n], r1[n], r1[k], core);
    }
  }
  const middleRing = centres[Math.floor(centres.length / 2)];
  for (const i of [0, rings.length - 1]) {
    for (let k = 0; k < rings[i].length; k++) shell.add(centres[i], rings[i][k], rings[i][(k + 1) % rings[i].length], middleRing);
  }
  return shell.build(crease);
}

/** Rounded box outline; `power` 2 is an ellipse, higher is squarer. */
export function ring(z: number, x: number, y: number, width: number, top: number, bottom: number, power = 2.4, n = 20): Point[] {
  return Array.from({ length: n }, (_, i) => {
    const t = (i / n) * Math.PI * 2;
    const cos = Math.cos(t);
    const sin = Math.sin(t);
    const px = Math.sign(cos) * Math.abs(cos) ** (2 / power) * width;
    const py = Math.sign(sin) * Math.abs(sin) ** (2 / power) * (sin > 0 ? top : bottom);
    return [x + px, y + py, z];
  });
}

/** Stealth fuselage outline with a sharp chine on each side. */
export function chined(z: number, width: number, top: number, chine: number, bottom: number): Point[] {
  const half: [number, number][] = [
    [0, top],
    [0.3, lerp(chine, top, 0.94)],
    [0.58, lerp(chine, top, 0.66)],
    [0.82, lerp(chine, top, 0.24)],
    [1, chine],
    [0.88, lerp(chine, bottom, 0.62)],
    [0.6, lerp(chine, bottom, 0.97)],
    [0, bottom],
  ];
  const right = half.map(([x, y]): Point => [x * width, y, z]);
  const left = half.slice(1, -1).reverse().map(([x, y]): Point => [-x * width, y, z]);
  return [...right, ...left];
}

export interface Station {
  /** Leading edge. */
  at: Point;
  chord: number;
  thickness: number;
}

const PROFILE: [number, number][] = [
  [0, 0],
  [0.03, 0.34],
  [0.14, 0.78],
  [0.38, 1],
  [0.7, 0.66],
  [1, 0.05],
];

/** Wing, tail or fin through two or more stations; the chord runs along +Z. */
export function aerofoil(stations: Station[]): BufferGeometry {
  const first = stations[0].at;
  const last = stations[stations.length - 1].at;
  const span = Math.hypot(last[0] - first[0], last[1] - first[1]);
  const nx = -(last[1] - first[1]) / span;
  const ny = (last[0] - first[0]) / span;
  const rings = stations.map((s) => {
    const side = (sign: number): Point[] =>
      PROFILE.map(([t, h]) => {
        const off = (sign * h * s.thickness) / 2;
        return [s.at[0] + nx * off, s.at[1] + ny * off, s.at[2] + t * s.chord];
      });
    return [...side(1), ...side(-1).slice(1).reverse()];
  });
  return loft(rings, 0.5);
}

export const mirrorX = (g: BufferGeometry): BufferGeometry => {
  const m = g.clone().scale(-1, 1, 1);
  // A mirror turns triangles inside out; swap two corners of each.
  for (const name of ['position', 'normal']) {
    const v = m.getAttribute(name) as BufferAttribute;
    const d = v.array;
    for (let i = 0; i < d.length; i += 9) {
      for (let k = 0; k < 3; k++) {
        const keep = d[i + 3 + k];
        d[i + 3 + k] = d[i + 6 + k];
        d[i + 6 + k] = keep;
      }
    }
  }
  return m;
};

export function merge(parts: BufferGeometry[]): BufferGeometry {
  const plain = parts.map((p) => {
    const g = p.index ? p.toNonIndexed() : p;
    for (const name of Object.keys(g.attributes)) if (name !== 'position' && name !== 'normal') g.deleteAttribute(name);
    return g;
  });
  return mergeGeometries(plain);
}
