import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { type AiSense, type AiState, isTailed, nextState, Pilot } from '../ai/pilot';
import { JETS } from '../aircraft/specs';
import { seeded } from '../core/math';
import { FlightBody, STEP } from '../physics/flight';

const calm: AiSense = { range: 5000, offNose: 1, tailed: false, missileTime: Infinity, groundDanger: false };
const SKY = { ground: () => 0, arena: 50000 };

describe('state changes', () => {
  it.each<[AiState, Partial<AiSense>, number, AiState]>([
    ['patrol', { range: 20000 }, 1, 'patrol'],
    ['patrol', {}, 1, 'pursue'],
    ['pursue', { range: 1500, offNose: 0.1 }, 1, 'attack'],
    ['pursue', { range: 1500, offNose: 1 }, 1, 'pursue'],
    ['attack', { range: 200, offNose: 0.1 }, 1, 'extend'],
    ['attack', { range: 1500, offNose: 1.2 }, 1, 'pursue'],
    ['attack', { range: 1500, tailed: true }, 1, 'evade'],
    ['evade', { tailed: false }, 1, 'evade'],
    ['evade', { tailed: false }, 3, 'pursue'],
    ['evade', { tailed: true }, 9, 'extend'],
    ['extend', { range: 1000 }, 5, 'pursue'],
    ['attack', { missileTime: 3 }, 1, 'defend'],
    ['defend', { missileTime: 3 }, 9, 'defend'],
    ['defend', {}, 1, 'pursue'],
    ['defend', { tailed: true }, 1, 'evade'],
    ['recover', {}, 0.5, 'recover'],
    ['recover', {}, 1.5, 'pursue'],
  ])('%s with %o after %s s becomes %s', (from, sense, time, to) => {
    expect(nextState(from, { ...calm, ...sense }, time)).toBe(to);
  });

  it('puts the ground before a missile, and a missile before a tail', () => {
    expect(nextState('attack', { ...calm, groundDanger: true, missileTime: 2, tailed: true }, 1)).toBe('recover');
    expect(nextState('attack', { ...calm, missileTime: 2, tailed: true }, 1)).toBe('defend');
  });
});

const body = (pos: Vector3, direction: Vector3, speed = 240): FlightBody => {
  const b = new FlightBody(JETS.raptor.frame);
  b.place(pos, direction, speed);
  return b;
};

describe('pilot', () => {
  it('knows a tail from a head-on pass', () => {
    const own = body(new Vector3(0, 2000, 0), new Vector3(0, 0, -1));
    expect(isTailed(own, body(new Vector3(0, 2000, 800), new Vector3(0, 0, -1)))).toBe(true);
    expect(isTailed(own, body(new Vector3(0, 2000, 800), new Vector3(0, 0, 1)))).toBe(false);
    expect(isTailed(own, body(new Vector3(0, 2000, -800), new Vector3(0, 0, 1)))).toBe(false);
    expect(isTailed(own, body(new Vector3(0, 2000, 4000), new Vector3(0, 0, -1)))).toBe(false);
  });

  it('gets behind a target that flies straight and shoots', () => {
    const own = body(new Vector3(0, 2000, 0), new Vector3(1, 0, 0));
    const foe = body(new Vector3(0, 2200, -3000), new Vector3(0, 0, -1), 200);
    const pilot = new Pilot(1, seeded(4));
    let fired = false;
    for (let t = 0; t < 90 && !fired; t += STEP) {
      foe.pos.addScaledVector(foe.vel, STEP);
      pilot.update(own, foe, Infinity, null, SKY, STEP);
      own.step(pilot.controls, STEP);
      fired = pilot.trigger;
    }
    expect(fired).toBe(true);
  });

  it('pulls out of a dive', () => {
    const own = body(new Vector3(0, 1800, 0), new Vector3(0, -1, -1), 260);
    const pilot = new Pilot(0.3, seeded(2));
    let lowest = Infinity;
    for (let t = 0; t < 25; t += STEP) {
      pilot.update(own, null, Infinity, null, SKY, STEP);
      own.step(pilot.controls, STEP);
      lowest = Math.min(lowest, own.pos.y);
    }
    expect(lowest).toBeGreaterThan(30);
  });

  it('holds fire while others attack', () => {
    const own = body(new Vector3(0, 2000, 0), new Vector3(0, 0, -1));
    const foe = body(new Vector3(0, 2000, -900), new Vector3(0, 0, -1));
    const pilot = new Pilot(1, seeded(4));
    for (let t = 0; t < 5; t += STEP) {
      foe.pos.addScaledVector(foe.vel, STEP);
      pilot.update(own, foe, Infinity, null, SKY, STEP, false);
      own.step(pilot.controls, STEP);
      expect(pilot.trigger || pilot.wantMissile).toBe(false);
    }
  });
});
