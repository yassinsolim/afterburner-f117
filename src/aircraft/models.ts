import { BoxGeometry, type BufferGeometry, CylinderGeometry, Shape, ShapeGeometry, SphereGeometry, TorusGeometry } from 'three';
import type { JetId } from './specs';
import { aerofoil, chined, facets, loft, merge, mirrorX, type Point, ring, type Station } from './shapes';

/** A hinged surface: geometry relative to `pivot`, turned around `axis` by a mix of the stick inputs. */
export interface FlapShape {
  geometry: BufferGeometry;
  pivot: Point;
  axis: Point;
  /** Radians at full deflection of each input. */
  pitch: number;
  roll: number;
  yaw: number;
  brake: number;
}

export interface Nozzle {
  at: Point;
  width: number;
  height: number;
  /** Turns with pitch input. */
  vectoring: boolean;
}

export interface JetShape {
  hull: BufferGeometry;
  /** Bare metal and dark openings. */
  metal: BufferGeometry;
  dark: BufferGeometry;
  glass: BufferGeometry;
  flaps: FlapShape[];
  nozzles: Nozzle[];
  /** Red, green and white navigation lights. */
  lights: [Point, Point, Point];
}

/** Two flaps, one per side; `roll` has opposite signs on the two sides. */
function pair(stations: Station[], pivot: Point, axis: Point, gain: Omit<FlapShape, 'geometry' | 'pivot' | 'axis'>): FlapShape[] {
  const geometry = aerofoil(
    stations.map((s) => ({ ...s, at: [s.at[0] - pivot[0], s.at[1] - pivot[1], s.at[2] - pivot[2]] as Point })),
  );
  return [
    { geometry, pivot, axis, ...gain },
    {
      geometry: mirrorX(geometry),
      pivot: [-pivot[0], pivot[1], pivot[2]],
      // Mirrored hinge, turning the same way for pitch.
      axis: [axis[0], -axis[1], -axis[2]],
      ...gain,
      roll: -gain.roll,
    },
  ];
}

const both = (g: BufferGeometry): BufferGeometry[] => [g, mirrorX(g)];

function box(w: number, h: number, d: number, x: number, y: number, z: number): BufferGeometry {
  return new BoxGeometry(w, h, d).translate(x, y, z);
}

function nighthawk(): JetShape {
  const p: Record<string, Point> = {
    N: [0, -0.05, -10.3],
    C1: [0, 0.72, -6.9],
    C2: [0, 1.95, -4.1],
    S1: [0, 1.72, 0.6],
    S2: [0, 0.34, 6.6],
    E1: [1.85, -0.02, -5.9],
    E2: [4.05, 0, -0.7],
    M1: [1.3, 0.88, -4.4],
    M2: [2.0, 1.02, -0.8],
    M3: [1.95, 0.72, 3.0],
    R1: [2.9, 0.5, 0.7],
    R2: [2.9, 0.26, 3.9],
    F: [6.55, 0.03, 5.3],
    T: [6.75, 0.03, 6.9],
    W: [2.9, 0.03, 4.3],
    K: [1.9, 0.06, 6.9],
    B0: [0, -0.62, -5.6],
    B1: [1.35, -0.72, -2.6],
    B2: [1.5, -0.68, 3],
    B3: [0, -0.05, 6.6],
    BC: [0, -0.74, -2.6],
    BD: [0, -0.7, 3],
  };
  const upper = [
    'N E1 C1', 'C1 E1 M1', 'C1 M1 C2', 'C2 M1 M2', 'C2 M2 S1', 'S1 M2 M3', 'S1 M3 S2',
    'M1 E1 E2', 'M1 E2 M2', 'M2 E2 R1', 'M2 R1 M3', 'M3 R1 R2', 'R1 E2 F', 'R1 F T', 'R1 T R2', 'R2 T W',
    'M3 R2 K', 'R2 W K', 'M3 K S2',
  ];
  const lower = [
    'N E1 B0', 'E1 B1 B0', 'E1 E2 B1', 'E2 F B1', 'F T B2', 'F B2 B1', 'T W B2', 'W K B2', 'K B3 B2',
    'B0 B1 BC', 'BC B1 B2', 'BC B2 BD', 'BD B2 B3', 'K S2 B3',
  ];
  const hull = facets(p, [...upper, ...lower], ([x, , z]) => [x * 0.55, 0.02, z * 0.9]);

  // Windows sit in the facets around the canopy peak, a little proud of them.
  const inset = (names: string, shrink: number): Record<string, Point> => {
    const list = names.split(' ').map((n) => p[n]);
    const mid = [0, 1, 2].map((k) => list.reduce((s, v) => s + v[k], 0) / list.length);
    return Object.fromEntries(
      list.map((v, i) => [
        `p${i}`,
        v.map((value, k) => mid[k] + (value - mid[k]) * shrink + (k === 2 ? 0 : k === 1 ? 0.035 : 0.03)) as Point,
      ]),
    );
  };
  const window = (names: string, shrink: number): BufferGeometry =>
    facets(inset(names, shrink), ['p0 p1 p2'], ([x, , z]) => [x * 0.5, 0, z]);
  const glass = merge([window('C1 M1 C2', 0.74), window('C2 M1 M2', 0.5)]);

  const grille = (sx: number): BufferGeometry => box(0.95, 0.34, 0.5, sx * 1.72, 0.94, -1.5).rotateZ(0);
  return {
    hull,
    glass,
    metal: merge([
      new CylinderGeometry(0.02, 0.05, 1.6, 6).rotateX(Math.PI / 2).translate(0.55, 0.02, -10),
      new CylinderGeometry(0.02, 0.05, 1.6, 6).rotateX(Math.PI / 2).translate(-0.55, 0.02, -10),
    ]),
    dark: merge([
      grille(1),
      grille(-1),
      ...both(box(1.55, 0.09, 0.9, 1.05, 0.34, 6.35).rotateX(0.02)),
      box(1.1, 0.04, 4.4, 0.62, -0.735, 0.2),
      box(1.1, 0.04, 4.4, -0.62, -0.735, 0.2),
    ]),
    flaps: [
      // V-tail, all-moving.
      ...pair(
        [
          { at: [0.75, 0.55, 4.4], chord: 3.1, thickness: 0.2 },
          { at: [3.15, 3.0, 7.5], chord: 1.5, thickness: 0.07 },
        ],
        [0.75, 0.55, 5.6],
        [0.7, 0.71, 0],
        { pitch: -0.22, roll: 0, yaw: 0.26, brake: 0 },
      ),
      // Elevons.
      ...pair(
        [
          { at: [3.0, 0.03, 4.15], chord: 1.15, thickness: 0.12 },
          { at: [6.5, 0.03, 6.55], chord: 0.9, thickness: 0.06 },
        ],
        [3.0, 0.03, 4.15],
        [0.825, 0, 0.565],
        { pitch: -0.3, roll: -0.35, yaw: 0, brake: 0.25 },
      ),
    ],
    nozzles: [
      { at: [-1.05, 0.3, 6.8], width: 0.72, height: 0.1, vectoring: false },
      { at: [1.05, 0.3, 6.8], width: 0.72, height: 0.1, vectoring: false },
    ],
    lights: [[-6.7, 0.08, 6], [6.7, 0.08, 6], [0, 0.45, 6.4]],
  };
}

function bubble(x: number, y: number, z: number, w: number, h: number, l: number): BufferGeometry {
  return new SphereGeometry(1, 28, 14, 0, Math.PI * 2, 0, Math.PI / 2).scale(w, h, l).translate(x, y, z);
}

function raptor(): JetShape {
  const body = loft(
    [
      chined(-9.9, 0.03, 0.02, 0, -0.03),
      chined(-9, 0.32, 0.19, 0, -0.26),
      chined(-7.8, 0.6, 0.42, 0.02, -0.5),
      chined(-6.2, 0.86, 0.66, 0.05, -0.7),
      chined(-4.2, 1.06, 0.84, 0.1, -0.82),
      chined(-3.1, 1.25, 0.9, 0.14, -0.86),
      chined(-2.9, 1.98, 0.9, 0.2, -0.9),
      chined(0, 2.15, 0.94, 0.2, -0.9),
      chined(3.2, 2.1, 0.82, 0.16, -0.76),
      chined(5.6, 1.85, 0.62, 0.1, -0.56),
      chined(7.1, 1.55, 0.44, 0.05, -0.42),
    ],
    0.42,
  );
  const wing = aerofoil([
    { at: [1.7, 0.16, -2.5], chord: 8, thickness: 0.46 },
    { at: [5.95, 0.11, 2], chord: 2.55, thickness: 0.13 },
    { at: [6.78, 0.1, 3.1], chord: 1.1, thickness: 0.06 },
  ]);
  const fin = aerofoil([
    { at: [1.45, 0.5, 2.5], chord: 3.3, thickness: 0.24 },
    { at: [2.9, 3.35, 4.7], chord: 1.5, thickness: 0.07 },
  ]);
  const intake = loft([
    [[1.02, 0.5, -3.55], [1.92, 0.32, -3.2], [1.9, -0.62, -3.05], [1.12, -0.78, -3.3]],
    [[1.0, 0.6, -2.4], [2.02, 0.35, -2.4], [2.02, -0.7, -2.4], [1.1, -0.88, -2.4]],
  ], 0.3);
  const mouth = loft([
    [[1.1, 0.42, -3.57], [1.85, 0.27, -3.24], [1.83, -0.55, -3.1], [1.18, -0.68, -3.34]],
    [[1.1, 0.42, -3.3], [1.85, 0.27, -3.0], [1.83, -0.55, -2.9], [1.18, -0.68, -3.1]],
  ], 0.3);
  return {
    hull: merge([body, ...both(wing), ...both(fin), ...both(intake)]),
    glass: bubble(0, 0.52, -4.9, 0.5, 0.74, 2.05),
    metal: merge([
      ...both(loft([ring(6.7, 0.78, 0, 0.72, 0.4, 0.4, 5), ring(8.1, 0.78, 0, 0.6, 0.3, 0.3, 6)], 0.5)),
    ]),
    dark: merge([
      ...both(mouth),
      box(1.3, 0.03, 4.6, 0, -0.9, 0.4),
      box(0.04, 0.02, 4.6, 0.5, -0.91, 0.4),
      ...both(new CylinderGeometry(0.03, 0.03, 0.5, 6).rotateX(Math.PI / 2).translate(1.5, 0.5, -2.9)),
    ]),
    flaps: [
      // Stabilators.
      ...pair(
        [
          { at: [1.75, 0.05, 5.2], chord: 3.5, thickness: 0.18 },
          { at: [4.55, 0.03, 7.6], chord: 1.35, thickness: 0.06 },
        ],
        [1.75, 0.05, 6.8],
        [1, 0, 0],
        { pitch: -0.4, roll: -0.22, yaw: 0, brake: 0 },
      ),
      // Flaperons.
      ...pair(
        [
          { at: [2.2, 0.15, 5.0], chord: 1.05, thickness: 0.15 },
          { at: [5.9, 0.11, 4.2], chord: 0.62, thickness: 0.07 },
        ],
        [2.2, 0.15, 5.0],
        [0.977, 0, -0.211],
        { pitch: 0, roll: -0.42, yaw: 0, brake: 0.5 },
      ),
      // Rudders.
      ...pair(
        [
          { at: [1.55, 0.7, 5.5], chord: 0.95, thickness: 0.1 },
          { at: [2.8, 3.15, 6.05], chord: 0.55, thickness: 0.05 },
        ],
        [1.55, 0.7, 5.5],
        [0.446, 0.874, 0.196],
        { pitch: 0, roll: 0, yaw: 0.45, brake: 0.35 },
      ),
    ],
    nozzles: [
      { at: [-0.78, 0, 8.1], width: 0.52, height: 0.24, vectoring: true },
      { at: [0.78, 0, 8.1], width: 0.52, height: 0.24, vectoring: true },
    ],
    lights: [[-6.8, 0.1, 3.6], [6.8, 0.1, 3.6], [0, 0.5, 7]],
  };
}

function felon(): JetShape {
  const nose = loft(
    [
      ring(-10.9, 0, -0.08, 0.03, 0.02, 0.02),
      ring(-9.8, 0, -0.06, 0.34, 0.24, 0.26),
      ring(-8.2, 0, 0, 0.66, 0.5, 0.48),
      ring(-6.4, 0, 0.04, 0.86, 0.74, 0.62),
      ring(-4, 0, 0.06, 1.0, 0.9, 0.64),
      ring(-1, 0, 0.06, 1.1, 0.78, 0.52),
      ring(3, 0, 0.05, 1.0, 0.56, 0.4),
      ring(6.5, 0, 0.04, 0.68, 0.36, 0.3),
      ring(9.2, 0, 0.02, 0.3, 0.2, 0.18),
      ring(10.9, 0, 0, 0.08, 0.06, 0.06),
    ],
    0.5,
  );
  const nacelle = loft(
    [
      ring(-4.4, 1.85, -0.38, 0.74, 0.42, 0.6, 6),
      ring(-2, 1.9, -0.36, 0.84, 0.6, 0.64, 5),
      ring(2, 1.92, -0.26, 0.88, 0.66, 0.62, 4),
      ring(5.5, 1.85, -0.12, 0.8, 0.6, 0.54, 3),
      ring(7.4, 1.8, 0, 0.66, 0.6, 0.6, 2),
    ],
    0.5,
  );
  // Blended centre: leading-edge extension into the wide lifting body.
  const blend = aerofoil([
    { at: [0.5, 0.2, -7.4], chord: 13.4, thickness: 0.85 },
    { at: [1.9, 0.14, -4.6], chord: 11.2, thickness: 0.66 },
    { at: [3.1, 0.08, -2.5], chord: 8.6, thickness: 0.44 },
  ]);
  const wing = aerofoil([
    { at: [3.0, 0.08, -2.7], chord: 8.2, thickness: 0.42 },
    { at: [6.3, 0.05, 2.1], chord: 2.9, thickness: 0.14 },
    { at: [7.08, 0.05, 3.5], chord: 1.25, thickness: 0.06 },
  ]);
  const mouth = loft(
    [ring(-4.46, 1.85, -0.38, 0.62, 0.31, 0.49, 6), ring(-4.2, 1.85, -0.38, 0.62, 0.31, 0.49, 6)],
    0.5,
  );
  return {
    hull: merge([nose, ...both(nacelle), ...both(blend), ...both(wing)]),
    glass: bubble(0, 0.5, -5.9, 0.52, 0.82, 1.9),
    metal: merge([
      ...both(
        loft([ring(7.3, 1.8, 0, 0.64, 0.64, 0.64, 2), ring(8, 1.8, 0, 0.62, 0.62, 0.62, 2), ring(8.9, 1.8, 0, 0.48, 0.48, 0.48, 2)], 0.3),
      ),
      new SphereGeometry(0.11, 12, 8).translate(0.42, 0.72, -7.9),
    ]),
    dark: merge([
      ...both(mouth),
      box(0.9, 0.03, 4, 0, -0.55, -1.6),
      box(0.9, 0.03, 3.6, 0, -0.42, 2.8),
      ...both(new TorusGeometry(0.58, 0.05, 6, 24).translate(1.8, 0, 8.05)),
    ]),
    flaps: [
      ...pair(
        [
          { at: [2.5, 0.05, 5.4], chord: 3.6, thickness: 0.2 },
          { at: [5.5, 0.03, 8.3], chord: 1.3, thickness: 0.06 },
        ],
        [2.5, 0.05, 7.2],
        [1, 0, 0],
        { pitch: -0.5, roll: -0.25, yaw: 0, brake: 0 },
      ),
      ...pair(
        [
          { at: [3.2, 0.07, 5.0], chord: 1.1, thickness: 0.14 },
          { at: [6.2, 0.05, 4.5], chord: 0.65, thickness: 0.06 },
        ],
        [3.2, 0.07, 5.0],
        [0.986, 0, -0.164],
        { pitch: 0, roll: -0.42, yaw: 0, brake: 0.4 },
      ),
      // Small all-moving fins.
      ...pair(
        [
          { at: [2.3, 0.35, 4.3], chord: 2.9, thickness: 0.18 },
          { at: [3.55, 2.75, 6.3], chord: 1.3, thickness: 0.06 },
        ],
        [2.3, 0.35, 5.8],
        [0.462, 0.887, 0],
        { pitch: 0, roll: 0, yaw: 0.4, brake: 0.35 },
      ),
      // Movable leading-edge roots.
      ...pair(
        [
          { at: [1.0, 0.24, -6.6], chord: 2.3, thickness: 0.22 },
          { at: [2.35, 0.17, -4.1], chord: 1.0, thickness: 0.08 },
        ],
        [1.0, 0.24, -4.6],
        [1, 0, 0],
        { pitch: 0.3, roll: 0, yaw: 0, brake: 0 },
      ),
    ],
    nozzles: [
      { at: [-1.8, 0, 8.9], width: 0.44, height: 0.44, vectoring: true },
      { at: [1.8, 0, 8.9], width: 0.44, height: 0.44, vectoring: true },
    ],
    lights: [[-7.1, 0.06, 4], [7.1, 0.06, 4], [0, 0.1, 10.9]],
  };
}

const cache = new Map<JetId, JetShape>();

/** Geometry is shared by every aircraft of a type. */
export function jetShape(id: JetId): JetShape {
  let shape = cache.get(id);
  if (!shape) {
    shape = { nighthawk, raptor, felon }[id]();
    cache.set(id, shape);
  }
  return shape;
}

/** Air-to-air missile along -Z, about 3 m long. */
export function missileGeometry(): BufferGeometry {
  const parts: BufferGeometry[] = [
    new CylinderGeometry(0.075, 0.075, 2.7, 10).rotateX(Math.PI / 2),
    new SphereGeometry(0.075, 10, 6).translate(0, 0, -1.35),
  ];
  const fin = (chord: number, span: number): Shape =>
    new Shape().moveTo(0, 0).lineTo(span, chord * 0.55).lineTo(span, chord).lineTo(0, chord) as Shape;
  for (let i = 0; i < 4; i++) {
    for (const [chord, span, z] of [[0.5, 0.36, 0.85], [0.3, 0.24, -0.95]]) {
      for (const flip of [1, -1]) {
        parts.push(
          new ShapeGeometry(fin(chord, span))
            .rotateX((Math.PI / 2) * flip)
            .scale(1, 1, flip)
            .translate(0, 0, z)
            .rotateZ((i * Math.PI) / 2 + Math.PI / 4),
        );
      }
    }
  }
  return merge(parts);
}
