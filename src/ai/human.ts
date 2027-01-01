import { Vector3 } from 'three';
import { clamp, GRAVITY, type Random } from '../core/math';
import { type Controls, FlightBody, STEP } from '../physics/flight';

export type Style = 'scissors' | 'zoom' | 'break';

/** A named rival: how he fights and how well his body and eyes keep up. */
export interface Persona {
  name: string;
  style: Style;
  /** Load he pulls at most. */
  gLimit: number;
  /** Spread of his aim, radians. */
  aimError: number;
  /** Lapses per minute: he keeps the throttle open too long and flies past. */
  lapses: number;
  /** Distance at which he takes somebody behind him seriously, metres. */
  wary: number;
}

export const RIVALS = {
  /** Aggressive: reverses into scissors. */
  viper: { name: 'VIPER', style: 'scissors', gLimit: 8.2, aimError: 0.011, lapses: 5, wary: 1500 },
  /** Comes down from above, shoots, and leaves. */
  ghost: { name: 'GHOST', style: 'zoom', gLimit: 7, aimError: 0.008, lapses: 2.5, wary: 1900 },
  /** Defends early, with breaks and flares. */
  kestrel: { name: 'KESTREL', style: 'break', gLimit: 7.8, aimError: 0.01, lapses: 3, wary: 2600 },
} satisfies Record<string, Persona>;

/** A pilot without a name: a fighting style at random, and steadier hands with more skill. */
export function recruit(skill: number, rand: Random): Persona {
  const { style } = Object.values(RIVALS)[Math.floor(rand() * 3)];
  return { name: '', style, gLimit: 5.5 + 2 * skill, aimError: 0.02 - 0.01 * skill, lapses: 8 - 4 * skill, wary: 1900 };
}

export const REACTION = { least: 0.18, most: 0.28 };

const normal = (rand: Random): number => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(Math.PI * 2 * rand());

/** Human reaction time in seconds: skewed like the real ones, a long tail to the slow side. */
export function reactionTime(rand: Random): number {
  for (;;) {
    const t = 0.15 + 0.07 * Math.exp(0.35 * normal(rand));
    if (t >= REACTION.least && t <= REACTION.most) return t;
  }
}

/** Arm and stick: a target position is reached on a smooth curve at a limited speed. */
export class Hand {
  value = 0;
  private speed = 0;
  static readonly FASTEST = 7;
  private static readonly STIFFNESS = 20;

  step(target: number, dt: number): number {
    const k = Hand.STIFFNESS;
    this.speed += (k * k * (target - this.value) - 2 * k * this.speed) * dt;
    this.speed = clamp(this.speed, -Hand.FASTEST, Hand.FASTEST);
    this.value = clamp(this.value + this.speed * dt, -1, 1);
    return this.value;
  }
}

const HISTORY = Math.ceil(REACTION.most / STEP) + 1;
const offset = new Vector3();

/** Everything between the cockpit window and the stick that a computer would not have. */
export class HumanFactors {
  /** Delay of the eye and the present decision, seconds. */
  reaction: number;
  /** True during a lapse. */
  lapse = false;
  private readonly seen: FlightBody[] = [];
  private head = -1;
  private count = 0;
  private subject: FlightBody | null = null;
  private view: FlightBody | null = null;
  private lapseTimer: number;
  private readonly wobble = new Vector3();
  private readonly pitch = new Hand();
  private readonly roll = new Hand();
  private readonly yaw = new Hand();

  constructor(
    readonly persona: Persona,
    private readonly rand: Random,
  ) {
    this.reaction = reactionTime(rand);
    this.lapseTimer = this.nextLapse();
  }

  private nextLapse(): number {
    return (-Math.log(1 - this.rand()) * 60) / this.persona.lapses;
  }

  newReaction(): number {
    return (this.reaction = reactionTime(this.rand));
  }

  /**
   * The foe as this pilot knows him: where he was one reaction time ago, carried on in a straight
   * line, with an aim error that drifts. A hard break therefore throws the aim off for a moment.
   */
  see(foe: FlightBody, own: FlightBody, dt: number): FlightBody {
    if (this.subject !== foe) {
      this.subject = foe;
      this.view = new FlightBody(foe.frame);
      this.seen.length = 0;
      for (let i = 0; i < HISTORY; i++) this.seen.push(new FlightBody(foe.frame));
      this.head = -1;
      this.count = 0;
    }
    this.lapseTimer -= dt;
    if (this.lapseTimer <= 0) {
      this.lapse = !this.lapse;
      this.lapseTimer = this.lapse ? 1 + this.rand() * 1.2 : this.nextLapse();
    }
    this.head = (this.head + 1) % HISTORY;
    this.count = Math.min(this.count + 1, HISTORY);
    copyMotion(foe, this.seen[this.head]);
    const back = Math.min(Math.round(this.reaction / dt), this.count - 1);
    const view = this.view!;
    copyMotion(this.seen[(this.head - back + HISTORY) % HISTORY], view);
    view.pos.addScaledVector(view.vel, back * dt);

    // Ornstein-Uhlenbeck drift with a time constant of 0.6 s and unit spread.
    const keep = Math.exp(-dt / 0.6);
    const kick = Math.sqrt(1 - keep * keep);
    const { wobble } = this;
    wobble.multiplyScalar(keep).add(offset.set(normal(this.rand), normal(this.rand), normal(this.rand)).multiplyScalar(kick));
    view.pos.addScaledVector(wobble, this.persona.aimError * view.pos.distanceTo(own.pos));
    return view;
  }

  /** Puts the wanted controls through the arm and within the G this pilot stands. */
  fly(own: FlightBody, c: Controls, dt: number): void {
    const most = (this.persona.gLimit * GRAVITY) / Math.max(own.airspeed, 60) / Math.max(own.maxPitchRate, 0.05);
    c.pitch = Math.min(this.pitch.step(clamp(c.pitch, -0.6, 1), dt), most);
    c.roll = this.roll.step(c.roll, dt);
    c.yaw = this.yaw.step(c.yaw, dt);
  }
}

function copyMotion(from: FlightBody, to: FlightBody): void {
  to.pos.copy(from.pos);
  to.vel.copy(from.vel);
  to.quat.copy(from.quat);
  to.airspeed = from.airspeed;
}
