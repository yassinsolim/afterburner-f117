import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { DEG } from '../core/math';
import { STEP } from '../physics/flight';
import { type Contact, type Flare, inSeekerCone, leadPoint, proportionalNavigation, SeekerLock, SIDEWINDER, spoofingFlare } from '../weapons/guidance';
import { ENEMY_MISSILE, FOX2, type HeatSource, Missile, segmentDistance, stepFlare, VULCAN } from '../weapons/missile';

const AHEAD = new Vector3(0, 0, -1);
const contact = (pos: Vector3, vel = new Vector3(), signature = 1): Contact => ({ pos, vel, alive: true, signature });
const jet = (pos: Vector3, vel: Vector3): HeatSource => ({ ...contact(pos, vel), heat: 0, forward: (out) => out.copy(vel).normalize() });

/** Flies the missile until it is done; `turn` is the target's sideways acceleration. */
function chase(m: Missile, target: HeatSource, turn: number, flares: Flare[] = []): string {
  const side = new Vector3();
  for (let i = 0; i < 20 / STEP; i++) {
    side.set(-target.vel.z, 0, target.vel.x).normalize();
    target.vel.addScaledVector(side, turn * STEP);
    target.pos.addScaledVector(target.vel, STEP);
    for (const f of flares) stepFlare(f, STEP);
    const r = m.step(flares, STEP);
    if (r !== 'fly') return r;
  }
  return 'none';
}

describe('proportional navigation', () => {
  it('asks for nothing on a collision course', () => {
    const a = proportionalNavigation(new Vector3(), new Vector3(0, 0, -600), new Vector3(0, 0, -3000), new Vector3(0, 0, -200), 4, new Vector3());
    expect(a.length()).toBeCloseTo(0, 9);
  });

  it('pulls towards the side the target moves to, in proportion to the gain', () => {
    const at = (gain: number): Vector3 =>
      proportionalNavigation(new Vector3(), new Vector3(0, 0, -600), new Vector3(0, 0, -3000), new Vector3(200, 0, 0), gain, new Vector3());
    expect(at(4).x).toBeGreaterThan(50);
    expect(at(4).x / at(2).x).toBeCloseTo(2, 6);
  });

  it.each([
    ['crossing', new Vector3(0, 2000, -3000), new Vector3(250, 0, 0), 0],
    ['head-on and offset', new Vector3(500, 2300, -4000), new Vector3(0, 0, 250), 0],
    ['running away', new Vector3(200, 1900, -2000), new Vector3(0, 0, -250), 0],
    ['turning at 5 G', new Vector3(0, 2000, -2500), new Vector3(220, 0, -80), 49],
  ])('intercepts a target %s', (_, pos, vel, turn) => {
    const m = new Missile(FOX2, new Vector3(0, 2000, 0), new Vector3(0, 0, -280), jet(pos, vel));
    expect(chase(m, m.target!, turn)).toBe('hit');
  });

  it('does not hit a target behind it', () => {
    const m = new Missile(FOX2, new Vector3(0, 2000, 0), new Vector3(0, 0, -280), jet(new Vector3(0, 2000, 2000), new Vector3(0, 0, 250)));
    expect(chase(m, m.target!, 0)).toBe('spent');
    expect(m.target).toBeNull();
  });
});

describe('flares', () => {
  const flare = (pos: Vector3, age = 0): Flare => ({ pos, vel: new Vector3(), age, heat: 4 });
  const target = new Vector3(0, 0, -1500);

  it('fool a seeker only inside its track gate', () => {
    const inside = flare(new Vector3(20, -10, -1480));
    const outside = flare(new Vector3(600, 0, -1480));
    expect(spoofingFlare(new Vector3(), target, 0.5, [outside], 0.085)).toBeNull();
    expect(spoofingFlare(new Vector3(), target, 0.5, [outside, inside], 0.085)).toBe(inside);
  });

  it('do nothing once burnt out or when the jet is hotter', () => {
    expect(spoofingFlare(new Vector3(), target, 0.5, [flare(new Vector3(0, 0, -1480), 10)], 0.085)).toBeNull();
    expect(spoofingFlare(new Vector3(), target, 50, [flare(new Vector3(0, 0, -1480))], 0.085)).toBeNull();
  });

  it('break the lock of a missile in flight', () => {
    const shoot = (flares: Flare[]): Missile => {
      const m = new Missile(ENEMY_MISSILE, new Vector3(0, 2000, 0), new Vector3(0, 0, -280), jet(new Vector3(0, 2000, -1800), new Vector3(240, 0, 0)));
      const result = chase(m, m.target!, 30, flares);
      expect(result).toBe(flares.length > 0 ? 'flare' : 'hit');
      return m;
    };
    expect(shoot([]).spoofed).toBe(false);
    expect(shoot([{ pos: new Vector3(0, 1995, -1800), vel: new Vector3(150, -20, 0), age: 0, heat: 8 }]).spoofed).toBe(true);
  });
});

describe('seeker lock', () => {
  const at = (degrees: number, range: number, signature = 1): Contact =>
    contact(new Vector3(Math.sin(degrees * DEG) * range, 0, -Math.cos(degrees * DEG) * range), new Vector3(), signature);
  const edge = SIDEWINDER.cone / DEG;

  it('sees only what is inside the cone and in range', () => {
    const sees = (c: Contact): boolean => inSeekerCone(SIDEWINDER, new Vector3(), AHEAD, c);
    expect(sees(at(edge - 0.5, 3000))).toBe(true);
    expect(sees(at(-(edge - 0.5), 3000))).toBe(true);
    expect(sees(at(edge + 0.5, 3000))).toBe(false);
    expect(sees(at(180, 3000))).toBe(false);
    expect(sees(at(0, SIDEWINDER.range + 10))).toBe(false);
    expect(sees(at(0, 5000, 0.25))).toBe(false);
  });

  it('goes from search through locking to locked, and back', () => {
    const lock = new SeekerLock(SIDEWINDER);
    const hold = (c: Contact | null, seconds: number): void => {
      for (let t = 0; t < seconds; t += STEP) lock.update(new Vector3(), AHEAD, c, STEP);
    };
    expect(lock.state).toBe('SEARCH');
    hold(at(5, 2000), SIDEWINDER.time / 2);
    expect(lock.state).toBe('LOCKING');
    hold(at(5, 2000), SIDEWINDER.time);
    expect(lock.state).toBe('LOCKED');
    hold(at(60, 2000), STEP);
    expect(lock.state).not.toBe('LOCKED');
    hold(at(60, 2000), 2);
    expect(lock.state).toBe('SEARCH');
  });

  it('takes longer on a stealthy target', () => {
    const time = (signature: number): number => {
      const lock = new SeekerLock(SIDEWINDER);
      const target = at(0, 1000, signature);
      let t = 0;
      for (; lock.state !== 'LOCKED' && t < 20; t += STEP) lock.update(new Vector3(), AHEAD, target, STEP);
      return t;
    };
    expect(time(0.5)).toBeGreaterThan(time(1) * 1.8);
  });
});

describe('cannon', () => {
  it('puts a round on a crossing target when aimed at the lead point', () => {
    const shooter = new Vector3(0, 1000, 0);
    const own = new Vector3(0, 0, -250);
    const target = new Vector3(100, 1050, -900);
    const vel = new Vector3(200, 20, -50);
    const aim = new Vector3();
    const time = leadPoint(shooter, own, target, vel, VULCAN.muzzle, aim);
    expect(time).toBeGreaterThan(0);
    const round = aim.clone().sub(shooter).normalize().multiplyScalar(VULCAN.muzzle).add(own);
    const end = shooter.clone().addScaledVector(round, time);
    end.y -= 0.5 * 9.8 * time * time;
    expect(end.distanceTo(target.clone().addScaledVector(vel, time))).toBeLessThan(6);
  });

  it('has no solution for a target that outruns the round', () => {
    expect(leadPoint(new Vector3(), new Vector3(), new Vector3(0, 0, -500), new Vector3(0, 0, -2000), VULCAN.muzzle, new Vector3())).toBe(-1);
  });

  it('measures the miss distance to the path, not to its ends', () => {
    expect(segmentDistance(new Vector3(0, 0, 0), new Vector3(0, 0, -10), new Vector3(3, 0, -5))).toBeCloseTo(3);
    expect(segmentDistance(new Vector3(0, 0, 0), new Vector3(0, 0, -10), new Vector3(0, 0, -14))).toBeCloseTo(4);
  });
});
