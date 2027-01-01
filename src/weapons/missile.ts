import { Vector3 } from 'three';
import { GRAVITY } from '../core/math';
import { density, SEA_DENSITY } from '../physics/atmosphere';
import {
  aircraftIntensity,
  type Contact,
  type Flare,
  FLARE_BURN,
  flareIntensity,
  proportionalNavigation,
  spoofingFlare,
} from './guidance';

export interface MissileSpec {
  boost: number;
  /** Seconds of motor burn. */
  burn: number;
  life: number;
  /** Turn limit in G. */
  maxG: number;
  /** How far off its nose the seeker can look, radians. */
  gimbal: number;
  fuse: number;
  gain: number;
  /** Half angle of the gate the seeker keeps around the thing it tracks; wider is easier to fool. */
  gate: number;
}

export const FOX2: MissileSpec = { boost: 255, burn: 2.6, life: 13, maxG: 42, gimbal: 1.05, fuse: 11, gain: 4, gate: 0.045 };
export const ENEMY_MISSILE: MissileSpec = {
  boost: 220,
  burn: 2.6,
  life: 12,
  maxG: 30,
  gimbal: 0.8,
  fuse: 11,
  gain: 3.6,
  gate: 0.085,
};
export const SAM: MissileSpec = { boost: 260, burn: 3.6, life: 15, maxG: 27, gimbal: 0.95, fuse: 13, gain: 3.6, gate: 0.085 };

const accel = new Vector3();
const dir = new Vector3();
const los = new Vector3();
const nose = new Vector3();
const before = new Vector3();
const gap = new Vector3();
const moved = new Vector3();

/** A target that can also say how hot it is. */
export interface HeatSource extends Contact {
  forward?(out: Vector3): Vector3;
  readonly heat: number;
}

export type MissileStep = 'fly' | 'hit' | 'flare' | 'spent';

export class Missile {
  readonly pos = new Vector3();
  readonly vel = new Vector3();
  readonly prevPos = new Vector3();
  age = 0;
  decoy: Flare | null = null;
  /** Ever fooled by a flare; for messages and scoring. */
  spoofed = false;

  constructor(
    readonly spec: MissileSpec,
    pos: Vector3,
    vel: Vector3,
    public target: HeatSource | null,
  ) {
    this.pos.copy(pos);
    this.prevPos.copy(pos);
    this.vel.copy(vel);
  }

  get burning(): boolean {
    return this.age < this.spec.burn;
  }

  /** Seconds to impact at the present closing speed, Infinity when it is not closing on its target. */
  timeToTarget(): number {
    if (!this.target || this.decoy) return Infinity;
    los.subVectors(this.target.pos, this.pos);
    const range = los.length();
    gap.subVectors(this.vel, this.target.vel);
    const speed = gap.dot(los) / Math.max(range, 1);
    return speed > 1 ? range / speed : Infinity;
  }

  step(flares: readonly Flare[], dt: number): MissileStep {
    this.age += dt;
    if (this.age > this.spec.life) return 'spent';
    dir.copy(this.vel).normalize();

    const target = this.target;
    if (target && !target.alive) this.target = null;
    if (this.decoy && flareIntensity(this.decoy) <= 0) this.decoy = null;
    if (this.target && !this.decoy) {
      const t = this.target;
      const heat = t.forward ? aircraftIntensity(this.pos, t.pos, t.forward(nose), t.heat) : t.heat;
      this.decoy = spoofingFlare(this.pos, t.pos, heat, flares, this.spec.gate);
      if (this.decoy) this.spoofed = true;
    }
    const aimPos = this.decoy?.pos ?? this.target?.pos;
    const aimVel = this.decoy?.vel ?? this.target?.vel;

    accel.set(0, 0, 0);
    if (aimPos && aimVel) {
      los.subVectors(aimPos, this.pos).normalize();
      if (Math.acos(Math.min(1, Math.max(-1, los.dot(dir)))) > this.spec.gimbal) {
        // Out of the seeker's sight for good.
        this.target = null;
        this.decoy = null;
      } else {
        proportionalNavigation(this.pos, this.vel, aimPos, aimVel, this.spec.gain, accel);
        accel.y += GRAVITY;
        accel.addScaledVector(dir, -accel.dot(dir));
        accel.clampLength(0, this.spec.maxG * GRAVITY);
      }
    }
    const speed = this.vel.length();
    const drag = 0.00021 * speed * speed * (density(this.pos.y) / SEA_DENSITY);
    accel.addScaledVector(dir, (this.burning ? this.spec.boost : 0) - drag);
    accel.y -= GRAVITY;
    this.vel.addScaledVector(accel, dt);
    before.copy(this.pos);
    this.prevPos.copy(before);
    this.pos.addScaledVector(this.vel, dt);

    if (!aimPos || !aimVel) return 'fly';
    return closestApproach(before, this.pos, aimPos, aimVel, dt) < this.spec.fuse ? (this.decoy ? 'flare' : 'hit') : 'fly';
  }
}

/** Smallest distance during one step between a point moving a -> b and one at `target` moving with `vel`. */
function closestApproach(a: Vector3, b: Vector3, target: Vector3, vel: Vector3, dt: number): number {
  moved.subVectors(b, a).addScaledVector(vel, -dt);
  gap.subVectors(target, a);
  const len = moved.lengthSq();
  const t = len > 0 ? Math.min(1, Math.max(0, gap.dot(moved) / len)) : 0;
  return gap.addScaledVector(moved, -t).length();
}

/** Distance from a point to the segment a-b. */
export function segmentDistance(a: Vector3, b: Vector3, p: Vector3): number {
  return closestApproach(a, b, p, still, 0);
}

const still = new Vector3();

export function stepFlare(f: Flare, dt: number): boolean {
  f.age += dt;
  const slow = Math.exp(-0.9 * dt);
  f.vel.multiplyScalar(slow);
  f.vel.y -= GRAVITY * 0.6 * dt;
  f.pos.addScaledVector(f.vel, dt);
  return f.age < FLARE_BURN;
}

export const VULCAN = { muzzle: 1050, life: 1.7, interval: 1 / 60, damage: 7, spread: 0.0022 };
