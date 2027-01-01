import { Euler, Vector3 } from 'three';
import { clamp, damp, DEG, headingOf, KNOTS, wrapAngle } from '../core/math';
import { type Controls, type FlightBody, ON_SPEED_AOA } from '../physics/flight';

/** Carrier deck centre at sea level; it points along -Z. */
export interface CarrierPlace {
  x: number;
  z: number;
}

export const CARRIER = { length: 332, width: 76, deck: 20 };

/** Edge of the flight deck, metres from the centre of the ship. */
export const DECK_OUTLINE: readonly (readonly [x: number, z: number])[] = [
  [-15, -169],
  [17, -169],
  [30, -96],
  [36, -20],
  [36, 136],
  [26, 166],
  [-24, 166],
  [-37, 96],
  [-37, -10],
  [-24, -86],
];

/** Height of the aircraft's reference point over the deck when it stands on its wheels. */
export const GEAR_HEIGHT = 2.3;

/** Bow catapult: track position and the speed at the end of the stroke. */
export const CATAPULT = { x: 8.7, start: -58, stroke: 92, speed: 165 / KNOTS };

/** Constant push that gives the end speed over the stroke, m/s2. */
const SHOT = CATAPULT.speed ** 2 / (2 * CATAPULT.stroke);

/** Landing strip: starts at the stern and runs 9 degrees to port. Distances along it in metres. */
export const STRIP = { x: 4, z: 166, angle: 9 * DEG, length: 184, halfWidth: 12, wires: [48, 60, 72, 84], aim: 66 };
export const GLIDE_SLOPE = 3.5 * DEG;
/** Cable paid out before the aircraft stands still. */
export const RUNOUT = 88;
/** Hook point in body space. */
export const HOOK = new Vector3(0, -GEAR_HEIGHT - 0.25, 5);
/** Hook point behind and below the reference point at approach angle of attack. */
const HOOK_BACK = HOOK.z * Math.cos(ON_SPEED_AOA) + HOOK.y * Math.sin(ON_SPEED_AOA);
const HOOK_DROP = -HOOK.y * Math.cos(ON_SPEED_AOA) + HOOK.z * Math.sin(ON_SPEED_AOA);

/** What the gear survives. */
export const LIMITS = { sink: 8.5, bank: 14 * DEG, noseDown: -5 * DEG };

const ROTATION = 11 * DEG;
const axis = new Vector3(-Math.sin(STRIP.angle), 0, -Math.cos(STRIP.angle));
const across = new Vector3(Math.cos(STRIP.angle), 0, -Math.sin(STRIP.angle));
const tip = new Vector3();
const nose = new Vector3();
const euler = new Euler();

export function onDeck(x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = DECK_OUTLINE.length - 1; i < DECK_OUTLINE.length; j = i++) {
    const [ax, az] = DECK_OUTLINE[i];
    const [bx, bz] = DECK_OUTLINE[j];
    if (az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax) inside = !inside;
  }
  return inside;
}

export interface Approach {
  /** Metres past the stern along the strip, negative on the approach. */
  along: number;
  /** Metres right of the centre line. */
  lineup: number;
  /** Degrees above (+) or below (-) the glide slope, for the hook point. */
  glide: number;
  /** Degrees right (+) or left (-) of the centre line, seen from the aim point. */
  course: number;
}

/** Fresnel lens: five cells span 1.7 degrees. -1 is the bottom cell, 1 the top one. */
export const meatball = (glide: number): number => clamp(glide / 0.7, -1, 1);

export type Speed = 'slow' | 'on speed' | 'fast';

/** Angle of attack bracket: high is slow. */
export function bracket(aoa: number): Speed {
  const off = (aoa - ON_SPEED_AOA) / DEG;
  return off > 1.3 ? 'slow' : off < -1.3 ? 'fast' : 'on speed';
}

/** What the landing signal officer says. */
export function lsoCall(a: Approach, aoa: number): string {
  if (a.glide < -0.9 && a.along > -700) return 'WAVE OFF';
  if (a.glide < -0.35) return 'POWER';
  if (a.course > 1.2) return 'COME LEFT';
  if (a.course < -1.2) return 'RIGHT FOR LINEUP';
  if (a.glide > 0.4) return "YOU'RE HIGH";
  if (bracket(aoa) !== 'on speed') return `YOU'RE ${bracket(aoa).toUpperCase()}`;
  return 'ON THE BALL';
}

export interface Grade {
  mark: string;
  title: string;
  points: number;
}

/** Grade of a pass from the wire and the mean deviations over the last part of the approach. */
export function gradePass(wire: number, glide: number, lineup: number, sink: number): Grade {
  if (wire === 0) return { mark: 'B', title: 'BOLTER', points: 2.5 };
  const steady = glide < 0.35 && lineup < 4 && sink < 6.5;
  if (wire === 3 && steady) return { mark: '_OK_', title: 'PERFECT 3-WIRE TRAP!', points: 5 };
  const fair = glide < 0.8 && lineup < 9;
  if (wire === 1) return { mark: '--', title: '1-WIRE TRAP, LOW', points: 2 };
  if (steady) return { mark: 'OK', title: `${wire}-WIRE TRAP`, points: 4 };
  return fair ? { mark: '(OK)', title: `${wire}-WIRE TRAP`, points: 3 } : { mark: '--', title: `${wire}-WIRE TRAP, ROUGH`, points: 2 };
}

export type DeckState = 'ready' | 'stroke' | 'air' | 'roll' | 'trap' | 'stopped';

export type DeckEvent =
  | { type: 'shot' }
  | { type: 'airborne' }
  | { type: 'touchdown'; sink: number }
  | { type: 'wire'; wire: number; sink: number }
  | { type: 'bolter' }
  | { type: 'stopped' }
  | { type: 'crash'; reason: string };

/** The ship as the aircraft feels it: catapult, wheels on steel, and arresting wires. */
export class FlightDeck {
  state: DeckState = 'ready';
  /** Share of the catapult stroke done, 0..1. */
  stroke = 0;
  /** Wire caught, 1 to 4, or 0. */
  wire = 0;
  private readonly height = CARRIER.deck + GEAR_HEIGHT;
  /** Time left in which the aircraft rotates by itself after the shot. */
  private rotating = 0;
  private entry = 0;
  private payout = 0;
  private bolted = false;
  private missed = false;

  constructor(readonly at: CarrierPlace) {}

  /** Puts the aircraft on the catapult with gear and flaps down. */
  park(body: FlightBody): void {
    body.place(tip.set(this.at.x + CATAPULT.x, this.height, this.at.z + CATAPULT.start), nose.set(0, 0, -1), 0);
    body.gearDown = true;
    body.gear = 1;
    body.spool = 0.3;
    this.state = 'ready';
    this.stroke = 0;
  }

  /** True while the ship holds the aircraft: no weapons, no warnings. */
  get grounded(): boolean {
    return this.state !== 'air';
  }

  approach(p: Vector3): Approach {
    const x = p.x - this.at.x - STRIP.x;
    const z = p.z - this.at.z - STRIP.z;
    const along = x * axis.x + z * axis.z;
    const lineup = x * across.x + z * across.z;
    const left = STRIP.aim - (along - HOOK_BACK);
    const height = p.y - HOOK_DROP - CARRIER.deck;
    const far = Math.max(left, 1);
    return { along, lineup, glide: (Math.atan2(height, far) - GLIDE_SLOPE) / DEG, course: Math.atan2(lineup, far) / DEG };
  }

  /** Point on the glide slope this far before the stern. */
  slopePoint(before: number, out: Vector3): Vector3 {
    out.set(this.at.x + STRIP.x, 0, this.at.z + STRIP.z).addScaledVector(axis, -before);
    out.y = CARRIER.deck + HOOK_DROP + Math.tan(GLIDE_SLOPE) * (STRIP.aim + before + HOOK_BACK);
    return out;
  }

  /** Before the flight model: hands-off rotation after the shot. */
  assist(body: FlightBody, c: Controls, dt: number): void {
    if (this.rotating <= 0) return;
    this.rotating -= dt;
    c.pitch = Math.max(c.pitch, clamp((ROTATION - body.pitchAngle) * 3, -0.2, 1));
  }

  /** After the flight model: what the ship does to the aircraft in this step. */
  step(body: FlightBody, c: Controls, dt: number): DeckEvent | null {
    switch (this.state) {
      case 'ready':
        this.hold(body);
        if (!c.burner || body.burner < 0.85) return null;
        this.state = 'stroke';
        return { type: 'shot' };
      case 'stroke':
        return this.shoot(body, dt);
      case 'stopped':
        this.hold(body);
        return null;
      case 'trap':
        return this.arrest(body, dt);
      default:
        return this.free(body, c, dt);
    }
  }

  private hold(body: FlightBody): void {
    body.pos.copy(body.prevPos);
    body.vel.set(0, 0, 0);
    this.stand(body, 0, headingOf(body.forward(nose)));
  }

  /** Wheels on the deck: wings level, this pitch and heading. */
  private stand(body: FlightBody, pitch: number, heading: number): void {
    body.quat.setFromEuler(euler.set(pitch, -heading, 0, 'YXZ'));
    body.rollRate = body.yawRate = 0;
    if (pitch <= 0) body.pitchRate = 0;
    body.stalled = false;
    body.g = 1;
  }

  private shoot(body: FlightBody, dt: number): DeckEvent | null {
    // The flight model moved the aircraft; the shuttle decides instead.
    const before = Math.sqrt(this.stroke) * CATAPULT.speed;
    const now = Math.min(before + SHOT * dt, CATAPULT.speed);
    body.pos.copy(body.prevPos);
    body.pos.z -= ((before + now) / 2) * dt;
    body.vel.set(0, 0, -now);
    this.stand(body, 0, 0);
    this.stroke = Math.min(1, (now / CATAPULT.speed) ** 2);
    if (this.stroke < 1) return null;
    this.state = 'roll';
    this.rotating = 2.4;
    return { type: 'airborne' };
  }

  private crash(reason: string): DeckEvent {
    return { type: 'crash', reason };
  }

  /** Why the gear or the airframe does not survive this touchdown, or null. */
  private damage(body: FlightBody, sink: number): string | null {
    if (body.gear < 0.95) return 'Landed with the gear up';
    if (sink > LIMITS.sink) return `Hard landing: ${Math.round(sink * 196.85)} feet per minute`;
    if (Math.abs(body.bank) > LIMITS.bank) return 'Wing hit the deck';
    if (body.pitchAngle < LIMITS.noseDown) return 'Nose gear collapsed';
    return null;
  }

  private free(body: FlightBody, c: Controls, dt: number): DeckEvent | null {
    const x = body.pos.x - this.at.x;
    const z = body.pos.z - this.at.z;
    const over = onDeck(x, z);
    if (body.pos.y > this.height + 15) this.missed = this.bolted = false;
    if (over && body.prevPos.y < this.height - 1) {
      return this.crash(z > 100 ? 'Ramp strike: too low at the stern' : 'Hit the ship');
    }
    const sink = Math.max(0, -body.vel.y);

    const wire = over ? this.hooked(body) : 0;
    if (wire > 0) {
      const broken = this.damage(body, sink);
      if (broken) return this.crash(broken);
      this.state = 'trap';
      this.wire = wire;
      this.entry = Math.hypot(body.vel.x, body.vel.z);
      this.payout = 0;
      return { type: 'wire', wire, sink };
    }

    if (!over || body.pos.y > this.height) {
      if (this.state === 'roll' && body.pos.y > this.height + 0.4) this.state = 'air';
      if (!over) this.state = 'air';
      return null;
    }
    let event: DeckEvent | null = null;
    if (this.state === 'air') {
      const broken = this.damage(body, sink);
      if (broken) return this.crash(broken);
      this.state = 'roll';
      this.missed = true;
      event = { type: 'touchdown', sink };
    }
    this.roll(body, c, dt);
    if (!event && this.missed && !this.bolted && this.approach(body.pos).along - HOOK.z > STRIP.wires[3]) {
      this.bolted = true;
      event = { type: 'bolter' };
    }
    return event;
  }

  private roll(body: FlightBody, c: Controls, dt: number): void {
    body.pos.y = this.height;
    body.vel.y = Math.max(0, body.vel.y);
    const speed = Math.hypot(body.vel.x, body.vel.z);
    const steer = clamp(c.yaw + c.roll * 0.5, -1, 1) * 0.35 * clamp(1.4 - speed / 60, 0.1, 1) * Math.min(1, speed / 3);
    const heading = headingOf(body.forward(nose)) + steer * dt;
    // The nose comes down unless the pilot holds it up at flying speed.
    const up = speed > 55 && c.pitch > 0.02;
    this.stand(body, up ? clamp(body.pitchAngle, 0, 14 * DEG) : damp(Math.max(0, body.pitchAngle), 0, 5, dt), heading);
    const slowed = Math.max(0, speed - (0.4 + (c.brake ? 5 : 0)) * dt);
    body.vel.x = Math.sin(heading) * slowed;
    body.vel.z = -Math.cos(heading) * slowed;
  }

  /** The wire the hook crossed on the deck in this step, or 0. */
  private hooked(body: FlightBody): number {
    if (body.gear < 0.95 || Math.abs(wrapAngle(headingOf(body.vel) + STRIP.angle)) > 15 * DEG) return 0;
    tip.copy(HOOK).applyQuaternion(body.quat).add(body.pos);
    if (tip.y > CARRIER.deck + 0.1) return 0;
    const now = this.approach(tip);
    const before = now.along - Math.hypot(body.vel.x, body.vel.z) * (1 / 120);
    if (Math.abs(now.lineup) > STRIP.halfWidth + 2) return 0;
    return STRIP.wires.findIndex((w) => before < w && now.along >= w) + 1;
  }

  /** The cable takes the speed out over the same distance whatever the engines do. */
  private arrest(body: FlightBody, dt: number): DeckEvent | null {
    const limit = this.entry * Math.sqrt(Math.max(0, 1 - (this.payout / RUNOUT) ** 1.25));
    const speed = Math.min(Math.hypot(body.vel.x, body.vel.z), limit);
    this.payout += speed * dt;
    const heading = damp(wrapAngle(headingOf(body.vel)), -STRIP.angle, 3, dt);
    body.pos.copy(body.prevPos);
    body.pos.x += Math.sin(heading) * speed * dt;
    body.pos.z -= Math.cos(heading) * speed * dt;
    body.pos.y = Math.max(this.height, body.pos.y - 5 * dt);
    body.vel.set(Math.sin(heading) * speed, 0, -Math.cos(heading) * speed);
    this.stand(body, damp(Math.max(0, body.pitchAngle), 0, 4, dt), heading);
    if (speed > 1.2) return null;
    this.state = 'stopped';
    return { type: 'stopped' };
  }
}
