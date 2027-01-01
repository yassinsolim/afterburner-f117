import { Vector3 } from 'three';
import { Canyon } from '../world/terrain';

export interface Gate {
  readonly pos: Vector3;
  /** Unit vector along the course. */
  readonly normal: Vector3;
  readonly radius: number;
}

export type GateResult = 'none' | 'pass' | 'miss';

const hit = new Vector3();

/**
 * What a move from `a` to `b` did at a gate. Only crossing the plane in the direction of the course
 * counts, so a fast jet cannot skip a gate between two steps and flying back does not trigger it.
 */
export function crossGate(gate: Gate, a: Vector3, b: Vector3): GateResult {
  const da = hit.subVectors(a, gate.pos).dot(gate.normal);
  const db = hit.subVectors(b, gate.pos).dot(gate.normal);
  if (da >= 0 || db < 0) return 'none';
  hit.lerpVectors(a, b, da / (da - db));
  return hit.distanceTo(gate.pos) <= gate.radius ? 'pass' : 'miss';
}

export const GATE_COUNT = 18;
const FIRST = -1700;
const SPACING = 1120;

export function canyonGates(canyon: Canyon): Gate[] {
  return Array.from({ length: GATE_COUNT }, (_, i) => {
    const z = FIRST - i * SPACING;
    const slope = canyon.slope(z);
    const normal = new Vector3(-slope, 0, -1).normalize();
    const side = 30 * Math.sin(i * 2.3 + 0.6);
    const y = 150 + 52 * Math.sin(i * 1.15) + 16 * Math.sin(i * 2.9);
    // Across the course, so the gate stays clear of both walls in a bend.
    const pos = new Vector3(canyon.centre(z) - normal.z * side, y, z + normal.x * side);
    return { pos, normal, radius: 62 };
  });
}
