import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { Hand, HumanFactors, REACTION, reactionTime, RIVALS } from '../ai/human';
import { Pilot } from '../ai/pilot';
import { JETS } from '../aircraft/specs';
import { seeded } from '../core/math';
import { FlightBody, STEP } from '../physics/flight';

const SKY = { ground: () => 0, arena: 1e5 };
const NAMES = ['viper', 'ghost', 'kestrel'] as const;

const body = (pos: Vector3, direction: Vector3, speed = 240): FlightBody => {
  const b = new FlightBody(JETS.raptor.frame);
  b.place(pos, direction, speed);
  return b;
};
const ace = (name: (typeof NAMES)[number], seed: number): Pilot => {
  const rand = seeded(seed);
  return new Pilot(0.8, rand, new HumanFactors(RIVALS[name], rand));
};

describe('human limits', () => {
  it('reacts in 180 to 280 ms, mostly on the quick side', () => {
    const rand = seeded(5);
    const times = Array.from({ length: 4000 }, () => reactionTime(rand)).sort((a, b) => a - b);
    expect(times[0]).toBeGreaterThanOrEqual(REACTION.least);
    expect(times.at(-1)).toBeLessThanOrEqual(REACTION.most);
    const mean = times.reduce((a, b) => a + b) / times.length;
    expect(times[2000]).toBeLessThan(mean);
    expect(times[3800] - times[200]).toBeGreaterThan(0.05);
  });

  it('sees a turn of the foe one reaction time late', () => {
    const human = new HumanFactors({ ...RIVALS.viper, aimError: 0, lapses: 1e-9 }, seeded(3));
    const own = body(new Vector3(0, 2000, 0), new Vector3(0, 0, -1));
    const foe = body(new Vector3(0, 2000, -800), new Vector3(0, 0, -1));
    for (let t = 0; t < 1; t += STEP) {
      foe.pos.addScaledVector(foe.vel, STEP);
      // On a straight line the guess is right.
      expect(human.see(foe, own, STEP).pos.distanceTo(foe.pos)).toBeLessThan(0.01);
    }
    foe.vel.set(240, 0, 0);
    let late = 0;
    while (human.see(foe, own, STEP).vel.x === 0 && late < 1) late += STEP;
    expect(late).toBeGreaterThan(REACTION.least - 2 * STEP);
    expect(late).toBeLessThan(REACTION.most + 2 * STEP);
  });

  it('moves the stick on a smooth curve at a limited speed', () => {
    const hand = new Hand();
    let last = 0;
    let fastest = 0;
    let time = 0;
    while (hand.value < 0.95 && time < 1) {
      hand.step(1, STEP);
      fastest = Math.max(fastest, (hand.value - last) / STEP);
      last = hand.value;
      time += STEP;
    }
    expect(fastest).toBeLessThanOrEqual(Hand.FASTEST + 1e-9);
    expect(time).toBeGreaterThan(0.12);
    expect(time).toBeLessThan(0.5);
  });
});

describe('rivals', () => {
  it('breaks off only after a reaction time once somebody gets on his tail', () => {
    for (let seed = 1; seed <= 12; seed++) {
      const pilot = ace('viper', seed);
      const own = body(new Vector3(0, 3000, 0), new Vector3(0, 0, -1));
      const foe = body(new Vector3(0, 3000, -5000), new Vector3(0, 0, -1));
      const fly = (): void => {
        foe.pos.addScaledVector(foe.vel, STEP);
        pilot.update(own, foe, Infinity, null, SKY, STEP);
        own.step(pilot.controls, STEP);
      };
      for (let t = 0; t < 2; t += STEP) fly();
      // Now the foe sits behind him, pointing at him.
      let time = 0;
      while (pilot.state !== 'evade' && time < 2) {
        own.forward(foe.vel).multiplyScalar(240);
        foe.place(own.pos.clone().addScaledVector(foe.vel, -600 / 240), foe.vel.clone(), 240);
        pilot.update(own, foe, Infinity, null, SKY, STEP);
        own.step(pilot.controls, STEP);
        time += STEP;
      }
      // Seeing it takes one reaction, answering it another.
      expect(time).toBeGreaterThan(REACTION.least);
      expect(time).toBeLessThan(2 * REACTION.most + 0.15);
    }
  });

  it.each(NAMES)('%s stays inside his own G limit in a turning fight', (name) => {
    const pilot = ace(name, 9);
    const own = body(new Vector3(0, 3500, 0), new Vector3(0, 0, -1), 260);
    const foe = body(new Vector3(900, 3500, -1200), new Vector3(1, 0, 0), 220);
    let most = 0;
    for (let t = 0; t < 40; t += STEP) {
      const turn = 0.25 * STEP;
      foe.vel.applyAxisAngle(new Vector3(0, 1, 0), turn);
      foe.pos.addScaledVector(foe.vel, STEP);
      pilot.update(own, foe, Infinity, null, SKY, STEP);
      own.step(pilot.controls, STEP);
      most = Math.max(most, own.g);
    }
    expect(most).toBeGreaterThan(3);
    expect(most).toBeLessThan(RIVALS[name].gLimit + 1);
  });

  it('answers a tail in his own style most of the time, but not always', () => {
    const share = (name: (typeof NAMES)[number], move: string): number => {
      let hits = 0;
      for (let seed = 1; seed <= 60; seed++) {
        const pilot = ace(name, seed);
        const own = body(new Vector3(0, 3000, 0), new Vector3(0, 0, -1));
        const foe = body(new Vector3(0, 3000, 700), new Vector3(0, 0, -1));
        for (let t = 0; t < 2 && pilot.state !== 'evade'; t += STEP) pilot.update(own, foe, Infinity, null, SKY, STEP);
        if (pilot.evasion === move) hits++;
      }
      return hits / 60;
    };
    for (const [name, move] of [['viper', 'scissors'], ['ghost', 'dive'], ['kestrel', 'break']] as const) {
      expect(share(name, move)).toBeGreaterThan(0.65);
      expect(share(name, move)).toBeLessThan(1);
    }
  });

  it('sends the foe past him when the foe brakes hard: aces overshoot sometimes, not every time', () => {
    let overshoots = 0;
    const RUNS = 30;
    for (let seed = 1; seed <= RUNS; seed++) {
      const pilot = ace('viper', seed);
      const own = body(new Vector3(0, 3000, 0), new Vector3(0, 0, -1), 200);
      const foe = new FlightBody(JETS.felon.frame);
      foe.place(new Vector3(0, 3000, -450), new Vector3(0, 0, -1), 185);
      for (let t = 0; t < 7; t += STEP) {
        foe.step({ pitch: 0, roll: 0, yaw: 0, throttle: 0.6, burner: false, brake: false, cobra: t > 0.5 && t < 2.5 }, STEP);
        pilot.update(own, foe, Infinity, null, SKY, STEP);
        own.step(pilot.controls, STEP);
        if (own.pos.z < foe.pos.z) {
          overshoots++;
          break;
        }
      }
    }
    expect(overshoots).toBeGreaterThan(RUNS * 0.2);
  });
});
