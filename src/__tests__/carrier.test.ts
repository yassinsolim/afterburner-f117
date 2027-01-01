import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { JET_IDS, JETS } from '../aircraft/specs';
import {
  bracket,
  CARRIER,
  CATAPULT,
  type DeckEvent,
  FlightDeck,
  GEAR_HEIGHT,
  GLIDE_SLOPE,
  gradePass,
  HOOK,
  LIMITS,
  lsoCall,
  meatball,
  onDeck,
  RUNOUT,
  STRIP,
} from '../carrier/deck';
import { DEG, KNOTS } from '../core/math';
import { CarrierMission } from '../missions/missions';
import { approachAssist } from '../physics/autopilot';
import { type Controls, FlightBody, neutralControls, ON_SPEED_AOA, onSpeed, STEP } from '../physics/flight';
import { playCarrier } from './bot';

const AXIS = new Vector3(-Math.sin(STRIP.angle), 0, -Math.cos(STRIP.angle));
const DECK = CARRIER.deck + GEAR_HEIGHT;

interface Pass {
  /** Where the hook meets the deck, metres past the stern. */
  touch: number;
  lineup?: number;
  sink?: number;
  gear?: number;
  bank?: number;
}

/** A jet at approach speed half a second before its hook touches the deck. */
function pass({ touch, lineup = 0, sink = 3.5, gear = 1, bank = 0 }: Pass): { body: FlightBody; deck: FlightDeck } {
  const body = new FlightBody(JETS.raptor.frame);
  const deck = new FlightDeck({ x: 0, z: 0 });
  deck.state = 'air';
  const speed = onSpeed(body.frame, 20);
  const at = new Vector3(STRIP.x, CARRIER.deck + sink * 0.5, STRIP.z).addScaledVector(AXIS, touch - speed * 0.5);
  at.x += lineup * Math.cos(STRIP.angle);
  at.z -= lineup * Math.sin(STRIP.angle);
  body.gearDown = gear > 0;
  body.place(at, AXIS.clone().setY(Math.tan(ON_SPEED_AOA - GLIDE_SLOPE)), speed);
  body.pos.sub(HOOK.clone().applyQuaternion(body.quat));
  body.gear = gear;
  if (bank) body.quat.multiply(body.quat.clone().identity().setFromAxisAngle(new Vector3(0, 0, -1), bank));
  body.vel.copy(AXIS).multiplyScalar(speed).setY(-sink);
  return { body, deck };
}

/** Lets the jet coast on a straight line, so that only the deck acts on it. */
function coast(body: FlightBody, deck: FlightDeck, seconds: number, c: Controls = neutralControls()): DeckEvent[] {
  const events: DeckEvent[] = [];
  for (let t = 0; t < seconds; t += STEP) {
    body.prevPos.copy(body.pos);
    body.pos.addScaledVector(body.vel, STEP);
    const e = deck.step(body, c, STEP);
    if (!e) continue;
    events.push(e);
    if (e.type === 'crash') break;
  }
  return events;
}

describe('catapult', () => {
  it.each(JET_IDS)('holds %s until the burner is lit, then throws it to 165 knots', (jet) => {
    const m = new CarrierMission(jet);
    const { sim, deck } = m;
    const { body } = sim.player;
    const idle = { gun: false, missile: false, flares: false, bomb: false };
    const from = body.pos.clone();
    const fly = (burner: boolean): void => {
      sim.step({ ...neutralControls(), throttle: 1, burner }, idle);
      m.update();
    };
    for (let t = 0; t < 4; t += STEP) fly(false);
    expect(body.pos.distanceTo(from)).toBeLessThan(0.01);

    while (deck.state === 'ready' && sim.time < 10) fly(true);
    const start = sim.time;
    let last = 0;
    while (deck.state === 'stroke') {
      fly(true);
      expect(body.airspeed).toBeGreaterThanOrEqual(last);
      last = body.airspeed;
    }
    expect(Math.hypot(body.vel.x, body.vel.z) * KNOTS).toBeCloseTo(165, 0);
    expect(Math.abs(from.z - body.pos.z - CATAPULT.stroke)).toBeLessThan(CATAPULT.speed * STEP * 1.5);
    // Constant push over 92 m: two strokes at the mean speed.
    expect(sim.time - start).toBeCloseTo((2 * CATAPULT.stroke) / CATAPULT.speed, 1);

    let lowest = Infinity;
    for (let t = 0; t < 8; t += STEP) {
      fly(true);
      lowest = Math.min(lowest, body.pos.y);
    }
    expect(sim.player.alive).toBe(true);
    expect(lowest).toBeGreaterThan(CARRIER.deck - 6);
    expect(body.pos.y).toBeGreaterThan(CARRIER.deck + 40);
  });
});

describe('landing', () => {
  it.each([
    [44, 1],
    [56, 2],
    [68, 3],
    [80, 4],
  ])('a hook that comes down %i m past the stern takes wire %i', (hook, wire) => {
    const { body, deck } = pass({ touch: hook });
    const events = coast(body, deck, 8);
    expect(events.map((e) => e.type)).toContain('wire');
    expect(deck.wire).toBe(wire);
    expect(events.at(-1)!.type).toBe('stopped');
    expect(body.vel.length()).toBe(0);
    expect(onDeck(body.pos.x, body.pos.z)).toBe(true);
  });

  it('pays the cable out over the same distance from any speed, with a pull a pilot survives', () => {
    for (const faster of [1, 1.15]) {
      const { body, deck } = pass({ touch: 68 });
      body.vel.x *= faster;
      body.vel.z *= faster;
      let caught: Vector3 | null = null;
      let hardest = 0;
      let before = Math.hypot(body.vel.x, body.vel.z);
      for (let t = 0; t < 8 && deck.state !== 'stopped'; t += STEP) {
        coast(body, deck, STEP / 2);
        if (deck.state === 'trap') caught ??= body.pos.clone();
        const now = Math.hypot(body.vel.x, body.vel.z);
        if (deck.state === 'trap') hardest = Math.max(hardest, (before - now) / STEP);
        before = now;
      }
      // Straight down the strip, without a swing to the side.
      expect(body.forward(new Vector3()).angleTo(AXIS)).toBeLessThan(2 * DEG);
      expect(deck.state).toBe('stopped');
      expect(Math.abs(caught!.distanceTo(body.pos) - RUNOUT)).toBeLessThan(6);
      expect(hardest / 9.81).toBeGreaterThan(2);
      expect(hardest / 9.81).toBeLessThan(8);
    }
  });

  it('bolters past the last wire and keeps its speed', () => {
    const { body, deck } = pass({ touch: 100 });
    const speed = body.vel.length();
    const events = coast(body, deck, 1.5);
    expect(events.map((e) => e.type)).toEqual(['touchdown', 'bolter']);
    expect(deck.wire).toBe(0);
    expect(body.vel.length()).toBeGreaterThan(speed * 0.95);
  });

  it('misses the wires beside the strip', () => {
    const { body, deck } = pass({ touch: 68, lineup: STRIP.halfWidth + 6 });
    expect(coast(body, deck, 1).some((e) => e.type === 'wire')).toBe(false);
  });

  it.each<[string, Partial<Pass>, RegExp]>([
    ['too fast down', { sink: LIMITS.sink + 1 }, /Hard landing/],
    ['gear up', { gear: 0 }, /gear up/],
    ['a wing low', { bank: LIMITS.bank + 4 * DEG }, /Wing/],
  ])('breaks the jet: %s', (_, how, reason) => {
    const { body, deck } = pass({ touch: 68, ...how });
    const last = coast(body, deck, 2).at(-1);
    expect(last?.type).toBe('crash');
    expect(last?.type === 'crash' && last.reason).toMatch(reason);
  });

  it('strikes the ramp when it comes in below the deck', () => {
    const { body, deck } = pass({ touch: -60 });
    const last = coast(body, deck, 3).at(-1);
    expect(last).toEqual({ type: 'crash', reason: 'Ramp strike: too low at the stern' });
  });
});

describe('glide slope', () => {
  const deck = new FlightDeck({ x: 120, z: -40 });
  const at = (before: number, up = 0, aside = 0): ReturnType<FlightDeck['approach']> => {
    const p = deck.slopePoint(before, new Vector3());
    p.x += aside * Math.cos(STRIP.angle);
    p.z -= aside * Math.sin(STRIP.angle);
    p.y += up;
    return deck.approach(p);
  };

  it('centres the ball all the way down a 3.5 degree path', () => {
    for (const before of [5000, 1500, 300, 50]) {
      const a = at(before);
      expect(a.along).toBeCloseTo(-before, 3);
      expect(a.glide).toBeCloseTo(0, 6);
      expect(a.course).toBeCloseTo(0, 6);
      expect(meatball(a.glide)).toBeCloseTo(0, 6);
    }
  });

  it('shows the same height error larger when closer, and stops at the end cells', () => {
    const far = meatball(at(1500, 6).glide);
    const near = meatball(at(400, 6).glide);
    expect(far).toBeGreaterThan(0.2);
    expect(near).toBeGreaterThan(far);
    expect(at(1500, -6).glide).toBeLessThan(0);
    expect(meatball(at(200, 60).glide)).toBe(1);
    expect(meatball(at(900, -40).glide)).toBe(-1);
  });

  it('tells right from left of the centre line', () => {
    expect(at(1000, 0, 30).lineup).toBeCloseTo(30, 6);
    expect(at(1000, 0, 30).course).toBeGreaterThan(1);
    expect(at(1000, 0, -30).course).toBeLessThan(-1);
  });

  it('reads the angle of attack bracket: high is slow', () => {
    expect(bracket(ON_SPEED_AOA)).toBe('on speed');
    expect(bracket(ON_SPEED_AOA + 2 * DEG)).toBe('slow');
    expect(bracket(ON_SPEED_AOA - 2 * DEG)).toBe('fast');
  });

  it('calls the most dangerous error first', () => {
    const a = { along: -500, lineup: 0, glide: 0, course: 0 };
    expect(lsoCall(a, ON_SPEED_AOA)).toBe('ON THE BALL');
    expect(lsoCall({ ...a, glide: -1.2, course: 3 }, ON_SPEED_AOA)).toBe('WAVE OFF');
    expect(lsoCall({ ...a, glide: -0.5, course: 3 }, ON_SPEED_AOA)).toBe('POWER');
    expect(lsoCall({ ...a, course: 3 }, ON_SPEED_AOA)).toBe('COME LEFT');
    expect(lsoCall(a, ON_SPEED_AOA + 3 * DEG)).toBe("YOU'RE SLOW");
  });
});

describe('carrier mission', () => {
  it.each(JET_IDS)('takes %s round the circuit to a perfect 3 wire', (jet) => {
    const m = new CarrierMission(jet);
    playCarrier(m, 420);
    expect(m.status).toBe('won');
    expect(m.passed).toEqual(Array(6).fill(true));
    expect(m.deck.wire).toBe(3);
    expect(m.grade?.title).toBe('PERFECT 3-WIRE TRAP!');
  });

  it('keeps the wings off the deck when a novice holds a full turn close in', () => {
    const m = new CarrierMission('raptor');
    const { body } = m.sim.player;
    body.place(m.deck.slopePoint(200, new Vector3()), AXIS, onSpeed(body.frame, 40));
    body.gearDown = true;
    body.gear = 1;
    m.deck.state = 'air';
    m.update();
    let most = 0;
    for (let t = 0; t < 2.5; t += STEP) {
      const c = { ...neutralControls(), roll: 1, throttle: 0.5 };
      const g = m.guidance({ path: 0, heading: null, bank: 0, power: false });
      approachAssist(body, g.path, g.heading, g.bank, c);
      body.step(c, STEP);
      m.update();
      most = Math.max(most, body.bank);
    }
    expect(most).toBeGreaterThan(5 * DEG);
    expect(most).toBeLessThan(LIMITS.bank);
  });

  it('marks a wandering pass down, even on the 3 wire', () => {
    expect(gradePass(3, 0.1, 1, 4).points).toBe(5);
    expect(gradePass(3, 0.6, 1, 4).points).toBeLessThan(4);
    expect(gradePass(2, 0.1, 1, 4).points).toBe(4);
    expect(gradePass(1, 0.1, 1, 4).points).toBeLessThan(3);
  });

  it('sends a bolter back to the downwind beacon, and lets it land after that', () => {
    const m = new CarrierMission('raptor');
    const { body } = m.sim.player;
    let lifted = false;
    playCarrier(m, 500, 0, () => {
      // Hook up over the wires, once.
      if (m.bolters === 0 && m.approach && m.approach.along > -60) {
        body.pos.y = Math.max(body.pos.y, DECK + 6);
        lifted = true;
      }
    });
    expect(lifted).toBe(true);
    expect(m.bolters).toBe(1);
    expect(m.status).toBe('won');
  });
});
