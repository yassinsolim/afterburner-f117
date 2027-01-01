import { Vector3 } from 'three';
import { angleBetween, clamp, GRAVITY, type Random } from '../core/math';
import { steerToward } from '../physics/autopilot';
import { type Controls, type FlightBody, neutralControls, stallSpeed } from '../physics/flight';
import { leadPoint } from '../weapons/guidance';
import { VULCAN } from '../weapons/missile';
import type { HumanFactors } from './human';

export type AiState = 'patrol' | 'pursue' | 'attack' | 'evade' | 'defend' | 'extend' | 'recover';

export interface AiSense {
  /** Distance to the foe, metres. */
  range: number;
  /** Angle from own nose to the foe, radians. */
  offNose: number;
  /** The foe sits behind, pointing at this aircraft. */
  tailed: boolean;
  /** Seconds until the nearest incoming missile arrives, Infinity without one. */
  missileTime: number;
  /** Terrain or sea on the present path. */
  groundDanger: boolean;
}

/** The decision alone, so it can be tested without flying. `time` is the time in `state`. */
export function nextState(state: AiState, s: AiSense, time: number): AiState {
  if (s.groundDanger) return 'recover';
  if (state === 'recover') return time > 1 ? 'pursue' : 'recover';
  if (s.missileTime < 6) return 'defend';
  if (state === 'defend') return s.tailed ? 'evade' : 'pursue';
  if (state !== 'evade' && s.tailed) return 'evade';
  switch (state) {
    case 'patrol':
      return s.range < 12000 ? 'pursue' : 'patrol';
    case 'pursue':
      return s.range < 2200 && s.offNose < 0.4 ? 'attack' : 'pursue';
    case 'attack':
      if (s.range < 260) return 'extend';
      return s.offNose > 0.75 || s.range > 2800 ? 'pursue' : 'attack';
    case 'evade':
      // Long enough to spoil the shot; after that, run rather than bleed speed.
      if (!s.tailed && time > 2.2) return 'pursue';
      return time > 8 ? 'extend' : 'evade';
    case 'extend':
      return time > 4.5 || s.range > 2600 ? 'pursue' : 'extend';
  }
}

/** Foe behind us, within `reach`, and pointing at us. */
export function isTailed(own: FlightBody, foe: FlightBody, reach = 1900): boolean {
  toFoe.subVectors(foe.pos, own.pos);
  const range = toFoe.length();
  if (range > reach) return false;
  const behind = angleBetween(toFoe, own.forward(nose)) > 2;
  return behind && angleBetween(toFoe.negate(), foe.forward(nose)) < 0.45;
}

const toFoe = new Vector3();
const nose = new Vector3();
const aim = new Vector3();
const side = new Vector3();
const probe = new Vector3();

type Evasion = 'break' | 'barrel' | 'scissors' | 'dive';

export interface PilotWorld {
  ground(x: number, z: number): number;
  /** Centre and radius of the area to stay in. */
  arena: number;
}

/** Flies one aircraft against one foe. Skill runs from 0 (recruit) to 1 (ace). */
export class Pilot {
  state: AiState = 'patrol';
  time = 0;
  readonly controls: Controls = neutralControls();
  trigger = false;
  wantMissile = false;
  wantFlares = false;
  /** The move he makes in the state `evade`. */
  evasion: Evasion = 'break';
  private evadeSide = 1;
  private flareTimer = 0;
  /** Whether this pilot thinks of flares for the present missile. */
  private alert = false;
  private burst = 0;
  private sinceDecision = 0;
  /** Time left until a noticed change is acted on, or null when nothing has changed. */
  private reacting: number | null = null;

  /** `human` gives the pilot eyes, reactions and hands; without it he flies like a machine. */
  constructor(
    readonly skill: number,
    private readonly rand: Random,
    readonly human: HumanFactors | null = null,
  ) {
    this.sinceDecision = rand() * 0.1;
  }

  /** True when the path has to change now to stay clear of the ground. */
  private groundDanger(own: FlightBody, world: PilotWorld): boolean {
    // Height lost while pulling out of a dive at this speed.
    const sink = clamp(-own.vel.y / Math.max(own.airspeed, 1), 0, 1);
    const pullOut = (own.airspeed ** 2 / (own.frame.gLimit * 0.6 * GRAVITY)) * (1 - Math.sqrt(1 - sink * sink));
    probe.copy(own.pos).addScaledVector(own.vel, 2);
    if (own.pos.y - pullOut - 160 - sink * own.airspeed * 0.8 < world.ground(probe.x, probe.z)) return true;
    for (const t of [1.2, 2.5, 4]) {
      probe.copy(own.pos).addScaledVector(own.vel, t);
      if (probe.y < world.ground(probe.x, probe.z) + 90 + t * 15) return true;
    }
    return own.pos.y < world.ground(own.pos.x, own.pos.z) + 110;
  }

  update(
    own: FlightBody,
    enemy: FlightBody | null,
    missileTime: number,
    missileFrom: Vector3 | null,
    world: PilotWorld,
    dt: number,
    mayAttack = true,
  ): void {
    const { human } = this;
    const style = human?.persona.style;
    const foe = enemy && human ? human.see(enemy, own, dt) : enemy;
    this.time += dt;
    this.flareTimer -= dt;
    this.trigger = false;
    this.wantMissile = false;
    this.wantFlares = false;
    const c = this.controls;
    c.brake = false;
    c.burner = false;
    c.throttle = 0.9;

    if (foe) toFoe.subVectors(foe.pos, own.pos);
    else toFoe.copy(own.vel).setY(0);
    const range = foe ? toFoe.length() : Infinity;
    const offNose = angleBetween(toFoe, own.forward(nose));

    // Look around at a fixed rate, not every step. A machine acts at once, a person one reaction later.
    this.sinceDecision += dt;
    if (this.reacting !== null) this.reacting -= dt;
    if (this.sinceDecision > (human ? 0.03 : 0.1)) {
      this.sinceDecision = 0;
      const sense: AiSense = {
        range,
        offNose,
        tailed: foe !== null && isTailed(own, foe, human?.persona.wary),
        missileTime: missileTime < 2.5 + this.skill * 4 ? missileTime : Infinity,
        groundDanger: this.groundDanger(own, world),
      };
      let next = nextState(this.state, sense, this.time);
      // Boom and zoom: stay away long enough to get the height back.
      if (style === 'zoom' && this.state === 'extend' && next === 'pursue' && this.time < 8 && range < 4200) next = 'extend';
      if (next === this.state) this.reacting = null;
      // The ground is no surprise: a pilot pulls in time for it.
      else if (!human || next === 'recover' || (this.reacting !== null && this.reacting <= 0)) this.enter(next, own);
      else this.reacting ??= human.newReaction();
    }

    const far = Math.hypot(own.pos.x, own.pos.z) > world.arena;
    switch (this.state) {
      case 'recover': {
        aim.copy(own.vel).setY(0).normalize();
        // Away from rising ground: turn to the lower side.
        side.set(-aim.z, 0, aim.x);
        const ahead = 900;
        const l = world.ground(own.pos.x + (aim.x - side.x) * ahead, own.pos.z + (aim.z - side.z) * ahead);
        const r = world.ground(own.pos.x + (aim.x + side.x) * ahead, own.pos.z + (aim.z + side.z) * ahead);
        if (Math.abs(l - r) > 60) aim.addScaledVector(side, r < l ? 0.5 : -0.5);
        aim.y = 0.75;
        steerToward(own, aim, c);
        c.burner = own.airspeed < 230;
        break;
      }
      case 'patrol':
        aim.copy(own.vel).setY(0).normalize();
        if (foe) aim.lerp(toFoe.normalize(), 0.3);
        aim.y = clamp((1400 - own.pos.y) / 3000, -0.3, 0.3);
        steerToward(own, aim, c);
        break;
      case 'pursue':
      case 'attack': {
        if (!foe) break;
        const time = leadPoint(own.pos, own.vel, foe.pos, foe.vel, VULCAN.muzzle, aim);
        // Lead for guns when close, pure pursuit from afar.
        if (time < 0 || range > 2600) aim.copy(foe.pos);
        aim.sub(own.pos);
        // Trade the distance for height, to come down from above.
        if (style === 'zoom' && range > 2600 && own.pos.y < Math.min(foe.pos.y + 900, 6500)) aim.y += range * 0.35;
        if (far) aim.copy(own.pos).negate().setY(0);
        steerToward(own, aim, c);
        const overtake = own.airspeed - foe.airspeed;
        if (!mayAttack) {
          // Others are on him: stay near and wait for an opening.
          if (range < 2600) {
            aim.negate().setY(0).normalize().addScaledVector(side.copy(own.vel).setY(0).normalize(), 1.2);
            steerToward(own, aim, c);
          }
          c.throttle = 0.8;
          break;
        }
        c.burner = range > 1800 || own.airspeed < 170;
        c.brake = range < 700 && overtake > 45 && own.airspeed > 160;
        c.throttle = range < 900 && overtake > 10 ? 0.45 : 1;
        if (human?.lapse && range < 1500) {
          // Target fixation: the throttle stays forward and he flies past.
          c.brake = false;
          c.throttle = 1;
        }
        const error = angleBetween(aim, own.forward(nose));
        this.burst -= dt;
        if (this.burst < -1.1 - (1 - this.skill) * 1.6) this.burst = 0.5 + this.rand() * 0.7;
        this.trigger = this.burst > 0 && range < 1250 && error < 0.022 + 9 / Math.max(range, 100);
        this.wantMissile = range > 500;
        break;
      }
      case 'evade':
        this.evade(own, far);
        if (this.flareTimer <= 0 && range < 1200 && (style === 'break' || this.skill > 0.6) && this.rand() < dt * (style === 'break' ? 0.7 : 0.25)) {
          this.dropFlares();
        }
        break;
      case 'defend': {
        // Put the missile on the wing and pull, with heat behind.
        if (missileFrom) {
          aim.subVectors(missileFrom, own.pos).setY(0).normalize();
          side.set(-aim.z, 0, aim.x);
          if (side.dot(own.vel) < 0) side.negate();
          aim.copy(side).addScaledVector(aim, -0.35);
          aim.y = own.pos.y > 1200 ? -0.25 : 0.2;
          steerToward(own, aim, c);
          if (Math.abs(c.roll) < 0.3) c.pitch = Math.max(c.pitch, 0.4 + this.skill * 0.5);
        }
        c.throttle = 0.7;
        if (this.alert && this.flareTimer <= 0 && missileTime < 1.2 + this.skill * 2.4) this.dropFlares();
        break;
      }
      case 'extend':
        aim.copy(own.vel).setY(0).normalize();
        if (far) aim.copy(own.pos).negate().setY(0).normalize();
        aim.y = style === 'zoom' && own.pos.y < 6500 && own.airspeed > 170 ? 0.6 : own.pos.y < 900 ? 0.3 : -0.05;
        steerToward(own, aim, c);
        c.burner = true;
        break;
    }
    // Keep flying speed: unload when slow.
    if (own.airspeed < stallSpeed(own.frame, own.pos.y) * 1.5) {
      c.burner = true;
      c.brake = false;
      c.pitch = Math.min(c.pitch, 0.3);
    }
    human?.fly(own, c, dt);
  }

  private dropFlares(): void {
    this.wantFlares = true;
    this.flareTimer = 2.6 - this.skill * 1.4;
  }

  private enter(next: AiState, own: FlightBody): void {
    this.state = next;
    this.time = 0;
    this.reacting = null;
    const style = this.human?.persona.style;
    if (next === 'defend') this.alert = this.rand() < (style === 'break' ? 0.97 : 0.25 + 0.7 * this.skill);
    if (next !== 'evade') return;
    this.evadeSide = this.rand() < 0.5 ? -1 : 1;
    const pick = this.rand();
    // Each style has the move it nearly always makes; the rest of the time he does something else.
    if (style === 'scissors' && pick < 0.8) this.evasion = 'scissors';
    else if (style === 'zoom' && pick < 0.8) this.evasion = own.pos.y > 1800 ? 'dive' : 'break';
    else if (style === 'break' && pick < 0.8) this.evasion = 'break';
    else {
      const other = this.rand();
      this.evasion = own.pos.y > 1800 && other < 0.25 ? 'dive' : other < 0.5 ? 'barrel' : other < 0.72 && this.skill > 0.4 ? 'scissors' : 'break';
    }
  }

  private evade(own: FlightBody, far: boolean): void {
    const c = this.controls;
    c.burner = this.evasion !== 'scissors';
    c.yaw = 0;
    switch (this.evasion) {
      case 'barrel':
        c.roll = this.evadeSide * 0.62;
        c.pitch = 0.62;
        break;
      case 'scissors': {
        const s = Math.floor(this.time / 1.5) % 2 === 0 ? this.evadeSide : -this.evadeSide;
        c.roll = clamp((s * 1.35 - own.bank) * 2, -1, 1);
        c.pitch = Math.abs(s * 1.35 - own.bank) < 0.6 ? 1 : 0.2;
        c.throttle = 0.6;
        break;
      }
      case 'dive':
        aim.copy(own.vel).setY(0).normalize();
        side.set(-aim.z, 0, aim.x);
        aim.addScaledVector(side, this.evadeSide * 0.9);
        aim.y = -0.6;
        steerToward(own, aim, c);
        break;
      case 'break':
        c.roll = clamp((this.evadeSide * 1.38 - own.bank) * 2, -1, 1);
        c.pitch = Math.abs(this.evadeSide * 1.38 - own.bank) < 0.7 ? 0.75 + this.skill * 0.25 : 0.1;
        break;
    }
    if (far) {
      aim.copy(own.pos).negate().setY(0);
      steerToward(own, aim, c);
    }
  }
}
