import { Vector3 } from 'three';
import { clamp, GRAVITY, smoothstep } from '../core/math';
import { surface, type Terrain } from '../world/terrain';

/** Glide bomb: its wings carry part of the weight, so it falls slower than a stone. */
export const GLIDE_BOMB = { fall: GRAVITY * 0.62, drag: 0.00009, steer: 9, capture: 110, damage: 260, core: 16, blast: 45 };

const accel = new Vector3();

function fall(pos: Vector3, vel: Vector3, dt: number): void {
  accel.copy(vel).multiplyScalar(-GLIDE_BOMB.drag * vel.length());
  accel.y -= GLIDE_BOMB.fall;
  pos.addScaledVector(vel, dt).addScaledVector(accel, (dt * dt) / 2);
  vel.addScaledVector(accel, dt);
}

/** Velocity of a bomb at the moment it leaves the bay. */
export const releaseVelocity = (vel: Vector3, up: Vector3, out: Vector3): Vector3 => out.copy(vel).addScaledVector(up, -3);

const p = new Vector3();
const v = new Vector3();
const last = new Vector3();

/**
 * Continuously computed impact point: where an unguided bomb with this position and velocity meets
 * the ground. Returns the time of fall in seconds, or -1 when that is more than 45 s away.
 */
export function impactPoint(pos: Vector3, vel: Vector3, terrain: Terrain, out: Vector3): number {
  const dt = 0.1;
  p.copy(pos);
  v.copy(vel);
  let above = p.y - surface(terrain, p.x, p.z);
  if (above <= 0) return -1;
  for (let t = dt; t < 45; t += dt) {
    last.copy(p);
    fall(p, v, dt);
    const now = p.y - surface(terrain, p.x, p.z);
    if (now <= 0) {
      const k = above / (above - now);
      out.lerpVectors(last, p, k);
      return t - dt + k * dt;
    }
    above = now;
  }
  return -1;
}

export const blastDamage = (distance: number): number =>
  GLIDE_BOMB.damage * (1 - smoothstep(GLIDE_BOMB.core, GLIDE_BOMB.blast, distance));

export class Bomb {
  readonly prevPos = new Vector3();

  /** `aim` is the designated point, or null for a free fall. */
  constructor(
    readonly pos: Vector3,
    readonly vel: Vector3,
    readonly aim: Vector3 | null,
  ) {
    this.prevPos.copy(pos);
  }

  step(dt: number): void {
    this.prevPos.copy(this.pos);
    if (this.aim) {
      // Time left to the height of the aim point, then the push that closes the miss by then.
      const height = Math.max(this.pos.y - this.aim.y, 0);
      const time = (this.vel.y + Math.sqrt(this.vel.y ** 2 + 2 * GLIDE_BOMB.fall * height)) / GLIDE_BOMB.fall;
      if (time > 0.15) {
        const gain = 3 / (time * time);
        v.set(this.aim.x - this.pos.x - this.vel.x * time, 0, this.aim.z - this.pos.z - this.vel.z * time).multiplyScalar(gain);
        this.vel.addScaledVector(v, dt * clamp(GLIDE_BOMB.steer / Math.max(v.length(), 1e-6), 0, 1));
      }
    }
    fall(this.pos, this.vel, dt);
  }
}
