import { Matrix4, Quaternion, Vector3 } from 'three';
import { clamp, damp, GRAVITY, smoothstep } from '../core/math';
import { density, SEA_DENSITY, speedOfSound } from './atmosphere';

/** Body axes: -Z forward, +X right wing, +Y up. World: +Y up, -Z north, metres. */

export const STEP = 1 / 120;

export interface Airframe {
  mass: number;
  wingArea: number;
  /** Lift slope per radian. */
  liftSlope: number;
  /** Angle of attack where lift peaks, radians. */
  stallAngle: number;
  /** Zero-lift, induced and transonic drag. */
  drag0: number;
  dragInduced: number;
  dragWave: number;
  /** Sea level thrust in newtons. */
  militaryThrust: number;
  burnerThrust: number;
  /** Rates in rad/s at full control power. */
  pitchRate: number;
  rollRate: number;
  yawRate: number;
  gLimit: number;
  /** Angle of attack allowed with airbrake and full back stick; 0 when the airframe cannot do it. */
  cobraAngle: number;
  /** Share of pitch control that stays with no airflow, from thrust vectoring. */
  vectoring: number;
}

export interface Controls {
  /** -1..1, positive nose up. */
  pitch: number;
  /** -1..1, positive right wing down. */
  roll: number;
  /** -1..1, positive nose right. */
  yaw: number;
  /** 0..1 */
  throttle: number;
  burner: boolean;
  brake: boolean;
}

export const neutralControls = (): Controls => ({
  pitch: 0,
  roll: 0,
  yaw: 0,
  throttle: 0.8,
  burner: false,
  brake: false,
});

/** Lift coefficient: linear up to the stall angle, then a drop to flat-plate lift. */
export function liftCoefficient(frame: Airframe, aoa: number): number {
  const a = Math.abs(aoa);
  const attached = frame.liftSlope * Math.min(a, frame.stallAngle);
  const plate = 0.95 * Math.sin(2 * a);
  const lost = smoothstep(frame.stallAngle, frame.stallAngle + 0.16, a);
  return Math.sign(aoa) * (attached * (1 - lost) + plate * lost);
}

export function dragCoefficient(frame: Airframe, aoa: number, mach: number, brake: number): number {
  const cl = liftCoefficient(frame, aoa);
  const s = Math.sin(aoa);
  const separated = smoothstep(frame.stallAngle * 0.9, frame.stallAngle + 0.2, Math.abs(aoa));
  // The transonic rise stays partly in place above Mach 1.2.
  const rise = smoothstep(0.88, 1.05, mach) * (1 - 0.45 * smoothstep(1.1, 1.7, mach));
  return (
    frame.drag0 + frame.dragInduced * cl * cl + frame.dragWave * rise + separated * 1.5 * s * s + brake * 0.075
  );
}

/** Speed below which the wing cannot carry the weight in level flight, m/s. */
export function stallSpeed(frame: Airframe, altitude: number): number {
  const peak = frame.liftSlope * frame.stallAngle;
  return Math.sqrt((2 * frame.mass * GRAVITY) / (density(altitude) * frame.wingArea * peak));
}

const bodyVel = new Vector3();
const flow = new Vector3();
const force = new Vector3();
const right = new Vector3();
const up = new Vector3();
const forward = new Vector3();
const lift = new Vector3();
const turn = new Quaternion();
const basis = new Matrix4();

/**
 * Six degree of freedom aircraft. Attitude is a quaternion driven by body rates, so there is no
 * attitude where it loses an axis. The stick commands rates through a fly-by-wire law that holds the
 * G and angle of attack limits; the flight path itself comes only from lift, drag, thrust and weight.
 */
export class FlightBody {
  readonly pos = new Vector3();
  readonly vel = new Vector3();
  readonly quat = new Quaternion();
  readonly prevPos = new Vector3();
  readonly prevQuat = new Quaternion();
  /** Body rates in rad/s with the signs of `Controls`. */
  pitchRate = 0;
  rollRate = 0;
  yawRate = 0;
  /** Engine spool 0..1, burner light-up 0..1, airbrake travel 0..1. */
  spool = 0.8;
  burner = 0;
  brake = 0;
  aoa = 0;
  slip = 0;
  /** Load along the pilot's spine in G; 1 in level flight. */
  g = 1;
  airspeed = 0;
  mach = 0;
  stalled = false;
  /** Pitch rate that full back stick commands right now, rad/s. */
  maxPitchRate = 1;

  constructor(readonly frame: Airframe) {}

  place(pos: Vector3, direction: Vector3, speed: number): void {
    this.pos.copy(pos);
    forward.copy(direction).normalize();
    right.crossVectors(forward, up.set(0, 1, 0)).normalize();
    up.crossVectors(right, forward);
    this.quat.setFromRotationMatrix(basis.makeBasis(right, up, forward.clone().negate()));
    this.vel.copy(direction).normalize().multiplyScalar(speed);
    this.airspeed = speed;
    this.pitchRate = this.rollRate = this.yawRate = 0;
    this.prevPos.copy(this.pos);
    this.prevQuat.copy(this.quat);
  }

  forward(out: Vector3): Vector3 {
    return out.set(0, 0, -1).applyQuaternion(this.quat);
  }

  up(out: Vector3): Vector3 {
    return out.set(0, 1, 0).applyQuaternion(this.quat);
  }

  right(out: Vector3): Vector3 {
    return out.set(1, 0, 0).applyQuaternion(this.quat);
  }

  /** Bank angle in radians, positive right wing down. */
  get bank(): number {
    this.right(right);
    this.up(up);
    return Math.atan2(-right.y, up.y);
  }

  /** Nose angle above the horizon in radians. */
  get pitchAngle(): number {
    return Math.asin(clamp(this.forward(forward).y, -1, 1));
  }

  step(input: Controls, dt: number): void {
    const f = this.frame;
    this.prevPos.copy(this.pos);
    this.prevQuat.copy(this.quat);

    const pitch = clamp(input.pitch, -1, 1);
    const altitude = this.pos.y;
    const rho = density(altitude);
    const speed = this.vel.length();
    const pressure = 0.5 * rho * speed * speed;
    this.airspeed = speed;
    this.mach = speed / speedOfSound(altitude);

    this.spool = damp(this.spool, input.burner ? 1 : clamp(input.throttle, 0, 1), 1.6, dt);
    this.burner = damp(this.burner, input.burner && this.spool > 0.85 ? 1 : 0, 4, dt);
    this.brake = damp(this.brake, input.brake ? 1 : 0, 6, dt);

    bodyVel.copy(this.vel).applyQuaternion(turn.copy(this.quat).conjugate());
    this.aoa = speed > 1 ? Math.atan2(-bodyVel.y, -bodyVel.z) : 0;
    this.slip = speed > 1 ? Math.asin(clamp(bodyVel.x / speed, -1, 1)) : 0;

    this.forward(forward);
    this.up(up);
    this.right(right);

    // Forces.
    const qs = pressure * f.wingArea;
    const liftForce = qs * liftCoefficient(f, this.aoa);
    const dragForce = qs * dragCoefficient(f, this.aoa, this.mach, this.brake);
    force.set(0, 0, 0);
    if (speed > 1) {
      flow.copy(this.vel).divideScalar(speed);
      lift.crossVectors(right, flow).normalize();
      force.addScaledVector(lift, liftForce).addScaledVector(flow, -dragForce);
      force.addScaledVector(right, -qs * 1.1 * this.slip);
    }
    const thin = (rho / SEA_DENSITY) ** 0.7;
    const thrust = (f.militaryThrust * this.spool + (f.burnerThrust - f.militaryThrust) * this.burner) * thin;
    force.addScaledVector(forward, thrust);
    this.g = force.dot(up) / (f.mass * GRAVITY);

    // Fly-by-wire.
    const cobra = f.cobraAngle > 0 && input.brake && pitch > 0.8 && speed < 290;
    const authority = clamp(pressure / 5200, 0, 1);
    const pitchPower = Math.max(authority, f.vectoring * Math.max(this.spool, 0.5));
    const gRate = (f.gLimit * GRAVITY) / Math.max(speed, 60);
    this.maxPitchRate = (cobra ? f.pitchRate * 1.5 : Math.min(f.pitchRate, gRate)) * pitchPower;
    const angleLimit = cobra ? f.cobraAngle : f.stallAngle * 1.06;
    const pathRate = liftForce / (f.mass * Math.max(speed, 40));
    let pitchCommand = pitch * this.maxPitchRate * (pitch < 0 ? 0.5 : 1);
    // Above the limit this pushes the nose back to the airflow: the stall break.
    const ceiling = clamp((angleLimit - this.aoa) * 4, -1.1, 4) + Math.max(pathRate, 0);
    const floor = clamp((-0.6 * f.stallAngle - this.aoa) * 4, -4, 1.1) + Math.min(pathRate, 0);
    pitchCommand = clamp(pitchCommand, Math.min(floor, ceiling), Math.max(ceiling, floor));
    const rollCommand = clamp(input.roll, -1, 1) * f.rollRate * Math.sqrt(authority);
    const yawCommand = clamp(input.yaw, -1, 1) * f.yawRate * authority + this.slip * 2.4 * Math.sqrt(authority);
    this.pitchRate = damp(this.pitchRate, pitchCommand, 7, dt);
    this.rollRate = damp(this.rollRate, rollCommand, 8, dt);
    this.yawRate = damp(this.yawRate, yawCommand, 5, dt);
    this.stalled = !cobra && (Math.abs(this.aoa) > f.stallAngle * 1.1 || speed < stallSpeed(f, altitude));

    // Integrate: velocity first, then position with the new velocity.
    force.divideScalar(f.mass);
    force.y -= GRAVITY;
    this.vel.addScaledVector(force, dt);
    this.pos.addScaledVector(this.vel, dt);

    const wx = this.pitchRate;
    const wy = -this.yawRate;
    const wz = -this.rollRate;
    const w = Math.hypot(wx, wy, wz);
    if (w > 1e-9) {
      const s = Math.sin((w * dt) / 2) / w;
      turn.set(wx * s, wy * s, wz * s, Math.cos((w * dt) / 2));
      this.quat.multiply(turn).normalize();
    }
  }
}

/** How hard the pilot is greying out (positive G) or redding out (negative G), 0..1 each. */
export class PilotStrain {
  blackout = 0;
  redout = 0;

  step(g: number, dt: number): void {
    const dark = smoothstep(6, 10, g);
    const red = smoothstep(1.8, 4, -g);
    this.blackout = damp(this.blackout, dark, dark > this.blackout ? 0.7 : 1.6, dt);
    this.redout = damp(this.redout, red, red > this.redout ? 1.4 : 1.8, dt);
  }
}
