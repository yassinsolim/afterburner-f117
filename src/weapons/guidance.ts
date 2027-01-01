import { Vector3 } from 'three';
import { angleBetween, clamp, GRAVITY } from '../core/math';

const rel = new Vector3();
const closing = new Vector3();
const spin = new Vector3();
const losDir = new Vector3();

/**
 * Proportional navigation: accelerate across the line of sight in proportion to how fast it turns.
 * When the line stops turning the missile is on a collision course. `gain` is the navigation constant.
 */
export function proportionalNavigation(
  pos: Vector3,
  vel: Vector3,
  targetPos: Vector3,
  targetVel: Vector3,
  gain: number,
  out: Vector3,
): Vector3 {
  rel.subVectors(targetPos, pos);
  const range = rel.length();
  if (range < 1e-3) return out.set(0, 0, 0);
  closing.subVectors(targetVel, vel);
  losDir.copy(rel).divideScalar(range);
  const speed = Math.max(-closing.dot(losDir), 0);
  spin.crossVectors(rel, closing).divideScalar(range * range);
  return out.crossVectors(spin, losDir).multiplyScalar(gain * speed);
}

export type LockState = 'SEARCH' | 'LOCKING' | 'LOCKED';

/** What a seeker needs to know about the thing it looks at. */
export interface Contact {
  readonly pos: Vector3;
  readonly vel: Vector3;
  alive: boolean;
  /** See `JetSpec.signature`. */
  readonly signature: number;
}

export interface SeekerSpec {
  /** Half angle of the acquisition cone, radians. */
  cone: number;
  range: number;
  /** Seconds to lock a target of signature 1. */
  time: number;
}

export const SIDEWINDER: SeekerSpec = { cone: 0.3, range: 6500, time: 1.3 };

/** Range at which a seeker sees a target of this signature. */
export const detectionRange = (spec: SeekerSpec, signature: number): number => spec.range * Math.sqrt(signature);

export function inSeekerCone(spec: SeekerSpec, pos: Vector3, nose: Vector3, target: Contact): boolean {
  rel.subVectors(target.pos, pos);
  const range = detectionRange(spec, target.signature);
  return rel.lengthSq() <= range * range && angleBetween(rel, nose) <= spec.cone;
}

/** SEARCH -> LOCKING -> LOCKED. Progress drains when the target leaves the cone. */
export class SeekerLock {
  progress = 0;
  target: Contact | null = null;

  constructor(readonly spec: SeekerSpec) {}

  get state(): LockState {
    return this.progress >= 1 ? 'LOCKED' : this.progress > 0 ? 'LOCKING' : 'SEARCH';
  }

  reset(): void {
    this.progress = 0;
  }

  update(pos: Vector3, nose: Vector3, target: Contact | null, dt: number): void {
    if (target !== this.target) {
      this.target = target;
      this.progress = 0;
    }
    if (!target?.alive) {
      this.progress = 0;
      return;
    }
    if (inSeekerCone(this.spec, pos, nose, target)) {
      this.progress = Math.min(1, this.progress + dt / (this.spec.time / target.signature));
    } else {
      // A lock drops at once; a partial one fades.
      this.progress = this.progress >= 1 ? 0.6 : Math.max(0, this.progress - dt * 1.5);
    }
  }
}

/**
 * Where to point the gun so that a round fired now meets the target: the lead-computing sight.
 * Returns the flight time, or -1 when no round can get there.
 */
export function leadPoint(
  shooter: Vector3,
  shooterVel: Vector3,
  target: Vector3,
  targetVel: Vector3,
  muzzleSpeed: number,
  out: Vector3,
): number {
  rel.subVectors(target, shooter);
  closing.subVectors(targetVel, shooterVel);
  const a = closing.lengthSq() - muzzleSpeed * muzzleSpeed;
  const b = 2 * rel.dot(closing);
  const c = rel.lengthSq();
  let time: number;
  if (Math.abs(a) < 1e-6) {
    time = b < 0 ? -c / b : -1;
  } else {
    const disc = b * b - 4 * a * c;
    if (disc < 0) return -1;
    const root = Math.sqrt(disc);
    const t1 = (-b - root) / (2 * a);
    const t2 = (-b + root) / (2 * a);
    const first = Math.min(t1, t2);
    time = first > 0 ? first : Math.max(t1, t2);
  }
  if (!(time > 0)) return -1;
  out.copy(target).addScaledVector(closing, time);
  // Aim high by the drop.
  out.y += 0.5 * GRAVITY * time * time;
  return time;
}

export interface Flare {
  readonly pos: Vector3;
  readonly vel: Vector3;
  age: number;
  /** Radiant intensity at ignition, against 1 for a fighter's tailpipe without burner. */
  heat: number;
}

export const FLARE_BURN = 3.4;

export function flareIntensity(f: Flare): number {
  if (f.age >= FLARE_BURN) return 0;
  return f.heat * clamp(1.2 - f.age / FLARE_BURN, 0, 1);
}

const tail = new Vector3();

/** Heat seen by a seeker: strong from behind, weak head on, stronger with the burner lit. */
export function aircraftIntensity(seeker: Vector3, pos: Vector3, forward: Vector3, burner: number): number {
  tail.subVectors(pos, seeker).normalize();
  const aspect = clamp(tail.dot(forward), -1, 1);
  return (0.45 + 0.55 * Math.max(aspect, 0)) * (1 + 1.6 * burner);
}

/**
 * Picks the flare that pulls the seeker off its target, if any: it has to burn inside the track gate
 * (half angle `gate`) and look brighter than the target from where the missile is. A flare dropped while the missile is
 * far away sits well inside the gate; close in, the jet and the flare separate too fast.
 */
export function spoofingFlare(
  seeker: Vector3,
  targetPos: Vector3,
  targetIntensity: number,
  flares: readonly Flare[],
  gate: number,
): Flare | null {
  rel.subVectors(targetPos, seeker);
  const range = rel.lengthSq();
  let best: Flare | null = null;
  let brightest = targetIntensity / Math.max(range, 1);
  for (const f of flares) {
    tail.subVectors(f.pos, seeker);
    if (angleBetween(rel, tail) > gate) continue;
    const seen = flareIntensity(f) / Math.max(tail.lengthSq(), 1);
    if (seen > brightest) {
      brightest = seen;
      best = f;
    }
  }
  return best;
}
