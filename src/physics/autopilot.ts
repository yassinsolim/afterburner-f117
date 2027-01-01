import { Quaternion, Vector3 } from 'three';
import { clamp, DEG, GRAVITY, lerp, smoothstep, wrapAngle } from '../core/math';
import type { Controls, FlightBody } from './flight';

const local = new Vector3();
const inverse = new Quaternion();

/** How fast a heading error is closed, 1/s. */
const TRACK_GAIN = 2;

/**
 * Sets pitch, roll and yaw so that the nose goes to `dir` (world space, any length). Mouse aim and the
 * enemy pilots both fly with this. Near the nose it banks for the turn that closes the error, as an
 * autopilot does; far from it, it rolls the target into the lift plane and pulls.
 */
export function steerToward(body: FlightBody, dir: Vector3, out: Controls): void {
  local.copy(dir).normalize().applyQuaternion(inverse.copy(body.quat).conjugate());
  const bank = body.bank;
  const speed = Math.max(body.airspeed, 60);
  const off = Math.acos(clamp(-local.z, -1, 1));
  const toTarget = Math.atan2(local.x, local.y);
  const far = smoothstep(0.35, 0.8, off);

  // Error in a frame that has the same nose but level wings.
  const cos = Math.cos(bank);
  const sin = Math.sin(bank);
  const turnRate = TRACK_GAIN * (local.x * cos + local.y * sin);
  const climbRate = TRACK_GAIN * (local.y * cos - local.x * sin);
  const wantedBank = Math.atan2(speed * turnRate, Math.max(speed * climbRate + GRAVITY, 3));
  const rollError = lerp(wrapAngle(wantedBank - bank), toTarget, far);
  out.roll = clamp(rollError * 2.6 - body.rollRate * 0.3, -1, 1);

  const rate = Math.max(body.maxPitchRate, 0.05);
  const near = clamp((turnRate * sin + climbRate * cos) / rate, -1, 1);
  const pull = Math.max(0, Math.cos(toTarget)) ** 2;
  out.pitch = lerp(near, pull, far);
  out.yaw = clamp(Math.atan2(local.x, -local.z) * 3, -1, 1) * (1 - far * 0.8);
}

/** Bank of a full novice turn: about 6 G, enough for the canyon bends at Mach 1. */
const NOVICE_BANK = 80.5 * DEG;

/**
 * Novice controls: left and right ask for a turn instead of a roll, and the wings and the nose go back
 * to level when the stick is let go.
 */
export function noviceAssist(body: FlightBody, out: Controls): void {
  const turn = out.roll;
  const stick = out.pitch;
  const bank = body.bank;
  const pitchAngle = body.pitchAngle;
  // Nose up or down in a turn leans the lift: less bank climbs, past the vertical dives, and the pull stays.
  const bankError = wrapAngle(turn * (NOVICE_BANK - stick * Math.abs(turn) * 20 * DEG) - bank);
  out.roll = clamp(bankError * 2 - body.rollRate * 0.3, -1, 1);
  const rate = Math.max(body.maxPitchRate, 0.05);
  const speed = Math.max(body.airspeed, 60);
  // The pull that keeps a turn at this bank level.
  const tilt = clamp(Math.abs(bank), 0, NOVICE_BANK);
  const hold = (GRAVITY * Math.tan(tilt) * Math.sin(tilt)) / speed / rate;
  const level = stick === 0 ? clamp(-pitchAngle * 0.7, -0.35, 0.35) * Math.cos(tilt) : 0;
  const limited = pitchAngle * stick > 0 ? stick * (1 - smoothstep(55 * DEG, 75 * DEG, Math.abs(pitchAngle))) : stick;
  const push = limited > 0 ? limited : limited * Math.max(0, Math.cos(bank));
  out.pitch = clamp(push + hold * (1 - Math.max(0, stick)) + level, -1, 1);
}
