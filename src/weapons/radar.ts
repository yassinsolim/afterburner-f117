import type { Vector3 } from 'three';
import type { JetSpec } from '../aircraft/specs';
import { DEG, wrapAngle } from '../core/math';

/** Search radar that turns: a fan of this half width and height, with this reach against an ordinary fighter. */
export const SWEEP = { range: 5200, halfWidth: 12 * DEG, top: 38 * DEG, rate: 0.55 };
/** Time in the beam that raises the alarm, and how long the alarm lasts, seconds. */
export const EXPOSURE = 0.5;
export const ALARM = 14;

/** Distance at which a search radar sees this aircraft. */
export const radarRange = (jet: JetSpec): number => SWEEP.range * jet.radarProfile;

/** True when `p` is inside the beam that points at compass angle `azimuth`. */
export function inBeam(radar: Vector3, azimuth: number, range: number, p: Vector3): boolean {
  const dx = p.x - radar.x;
  const dz = p.z - radar.z;
  const flat = Math.hypot(dx, dz);
  const dy = p.y - radar.y;
  if (flat * flat + dy * dy > range * range) return false;
  if (Math.atan2(dy, flat) > SWEEP.top) return false;
  return Math.abs(wrapAngle(Math.atan2(dx, -dz) - azimuth)) <= SWEEP.halfWidth;
}
