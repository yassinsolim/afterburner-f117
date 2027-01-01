import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { JET_IDS, JETS } from '../aircraft/specs';
import { DEG, headingOf, wrapAngle } from '../core/math';
import { density, machNumber, speedOfSound } from '../physics/atmosphere';
import { noviceAssist, steerToward } from '../physics/autopilot';
import { COBRA_SPEED, type Controls, dragCoefficient, FlightBody, liftCoefficient, neutralControls, PilotStrain, STEP, stallSpeed } from '../physics/flight';

const NORTH = new Vector3(0, 0, -1);

function fly(id: (typeof JET_IDS)[number], altitude: number, speed: number, direction = NORTH): FlightBody {
  const b = new FlightBody(JETS[id].frame);
  b.place(new Vector3(0, altitude, 0), direction, speed);
  return b;
}

function run(b: FlightBody, seconds: number, input: Partial<Controls>, each?: () => void): void {
  const c = { ...neutralControls(), ...input };
  for (let i = 0; i < seconds / STEP; i++) {
    b.step(c, STEP);
    each?.();
  }
}

describe('atmosphere', () => {
  it('matches the standard atmosphere', () => {
    expect(density(0)).toBeCloseTo(1.225, 2);
    expect(density(11000)).toBeCloseTo(0.364, 2);
    expect(density(15000)).toBeCloseTo(0.194, 2);
    expect(speedOfSound(0)).toBeCloseTo(340.3, 0);
    expect(speedOfSound(11000)).toBeCloseTo(295.1, 0);
  });

  it('gives a higher Mach number for the same speed in cold air', () => {
    expect(machNumber(340.3, 0)).toBeCloseTo(1, 2);
    expect(machNumber(340.3, 11000)).toBeGreaterThan(1.14);
  });
});

describe.each(JET_IDS)('aerodynamics of %s', (id) => {
  const { frame } = JETS[id];

  it('loses lift beyond the stall angle', () => {
    const peak = liftCoefficient(frame, frame.stallAngle);
    expect(liftCoefficient(frame, frame.stallAngle / 2)).toBeCloseTo(peak / 2, 5);
    expect(liftCoefficient(frame, frame.stallAngle + 0.2)).toBeLessThan(peak * 0.85);
    expect(liftCoefficient(frame, -frame.stallAngle)).toBeCloseTo(-peak, 5);
  });

  it('adds drag with lift, at Mach 1, in the stall and with the airbrake', () => {
    const clean = dragCoefficient(frame, 0.02, 0.5, 0);
    expect(dragCoefficient(frame, 0.2, 0.5, 0)).toBeGreaterThan(clean);
    expect(dragCoefficient(frame, 0.02, 1.05, 0)).toBeGreaterThan(clean * 1.2);
    expect(dragCoefficient(frame, 0.02, 0.5, 1)).toBeGreaterThan(clean * 2);
    expect(dragCoefficient(frame, frame.stallAngle + 0.3, 0.5, 0)).toBeGreaterThan(clean * 5);
  });

  it('needs more speed to stay up in thin air', () => {
    expect(stallSpeed(frame, 12000)).toBeGreaterThan(stallSpeed(frame, 0) * 1.5);
  });

  it('holds its G and angle of attack limits at full back stick', () => {
    const b = fly(id, 3000, 320);
    let g = 0;
    let aoa = 0;
    run(b, 6, { pitch: 1, throttle: 1 }, () => {
      g = Math.max(g, b.g);
      aoa = Math.max(aoa, b.aoa);
    });
    expect(g).toBeGreaterThan(frame.gLimit * 0.7);
    expect(g).toBeLessThan(frame.gLimit * 1.25);
    expect(aoa).toBeLessThan(frame.stallAngle * 1.3);
  });
});

describe('attitude', () => {
  it('goes through the vertical in a loop without losing an axis', () => {
    const b = fly('raptor', 4000, 300);
    const last = new Quaternion().copy(b.quat);
    let steepest = 0;
    let inverted = false;
    let jump = 0;
    run(b, 30, { pitch: 1, burner: true, throttle: 1 }, () => {
      steepest = Math.max(steepest, b.pitchAngle);
      inverted ||= b.up(new Vector3()).y < -0.9;
      jump = Math.max(jump, last.angleTo(b.quat));
      last.copy(b.quat);
    });
    expect(steepest).toBeGreaterThan(85 * DEG);
    expect(inverted).toBe(true);
    // No step turns more than the airframe can.
    expect(jump).toBeLessThan(2.5 * STEP);
    // A pure pitch input stays in its plane.
    expect(Math.abs(b.pos.x)).toBeLessThan(1);
  });

  it('rolls about its own nose while pointing straight up', () => {
    const b = fly('raptor', 3000, 300, new Vector3(0, 1, -1e-6));
    const wing = b.right(new Vector3()).clone();
    run(b, 0.5, { roll: 1, throttle: 1, burner: true });
    expect(b.forward(new Vector3()).y).toBeGreaterThan(0.98);
    expect(b.right(new Vector3()).angleTo(wing)).toBeGreaterThan(40 * DEG);
  });

  it('stays a unit rotation after minutes of mixed input', () => {
    const b = fly('felon', 6000, 260);
    for (let i = 0; i < 120 / STEP; i++) {
      const c = { ...neutralControls(), pitch: Math.sin(i * 0.011), roll: Math.cos(i * 0.007), yaw: Math.sin(i * 0.003), throttle: 1, burner: true };
      b.step(c, STEP);
    }
    expect(b.quat.length()).toBeCloseTo(1, 9);
    expect(b.pos.toArray().every(Number.isFinite)).toBe(true);
  });
});

describe('flight', () => {
  it.each(JET_IDS)('keeps %s level with the novice assist and no input', (id) => {
    const b = fly(id, 2000, 240);
    for (let i = 0; i < 30 / STEP; i++) {
      const c = neutralControls();
      noviceAssist(b, c);
      b.step(c, STEP);
    }
    expect(Math.abs(b.pos.y - 2000)).toBeLessThan(250);
    expect(Math.abs(b.bank)).toBeLessThan(3 * DEG);
    expect(b.g).toBeCloseTo(1, 1);
  });

  it.each([-1, 0, 1])('keeps turning in novice mode with the pitch key at %s', (pitch) => {
    const b = fly('raptor', 3000, 350);
    const c = neutralControls();
    const turned = (): number => {
      const before = headingOf(b.forward(new Vector3()));
      for (let i = 0; i < 2 / STEP; i++) {
        Object.assign(c, { ...neutralControls(), roll: 1, pitch });
        noviceAssist(b, c);
        b.step(c, STEP);
      }
      return wrapAngle(headingOf(b.forward(new Vector3())) - before) / DEG;
    };
    turned();
    const height = b.pos.y;
    expect(turned()).toBeGreaterThan(12);
    if (pitch !== 0) expect(Math.sign(b.pos.y - height)).toBe(pitch);
  });

  it('warns of a stall, drops the nose and flies again', () => {
    const b = fly('nighthawk', 5000, 90, new Vector3(0, 1, -1));
    let stalled = false;
    run(b, 6, { throttle: 0, pitch: 1 }, () => (stalled ||= b.stalled));
    expect(stalled).toBe(true);
    let lowest = Infinity;
    run(b, 20, { throttle: 0 }, () => (lowest = Math.min(lowest, b.pitchAngle)));
    expect(lowest).toBeLessThan(0);
    expect(b.stalled).toBe(false);
    expect(b.airspeed).toBeGreaterThan(stallSpeed(b.frame, b.pos.y));
  });

  it('flips the nose 70 to 95 degrees past the airflow in a cobra, and comes back to fly', () => {
    for (const how of [{ cobra: true }, { pitch: 1, brake: true }]) {
      for (const id of JET_IDS) {
        const b = fly(id, 3000, 180);
        let aoa = 0;
        run(b, 2, { ...how, throttle: 1 }, () => (aoa = Math.max(aoa, b.aoa)));
        expect(aoa / DEG).toBeGreaterThan(70);
        expect(aoa / DEG).toBeLessThan(95);
        expect(b.airspeed).toBeLessThan(130);
        run(b, 8, { throttle: 1, burner: true });
        expect(b.cobra || b.stalled).toBe(false);
        expect(Math.abs(b.aoa) / DEG).toBeLessThan(20);
      }
    }
  });

  it('refuses a cobra above 380 knots', () => {
    const b = fly('felon', 3000, COBRA_SPEED + 30);
    let aoa = 0;
    run(b, 0.3, { cobra: true, throttle: 1 }, () => (aoa = Math.max(aoa, b.aoa)));
    expect(b.cobra).toBe(false);
    expect(aoa / DEG).toBeLessThan(35);
  });

  it('takes only the Raptor to Mach 2 without the burner', () => {
    const top = (id: (typeof JET_IDS)[number]): number => {
      const b = fly(id, 11000, 250);
      const c = neutralControls();
      for (let i = 0; i < 240 / STEP; i++) {
        steerToward(b, new Vector3(0, (11000 - b.pos.y) * 0.002, -1), c);
        c.throttle = 1;
        b.step(c, STEP);
      }
      return b.mach;
    };
    expect(top('raptor')).toBeGreaterThan(1.95);
    expect(top('felon')).toBeLessThan(1.7);
    expect(top('nighthawk')).toBeLessThan(1.3);
  });

  it.each([[1, 0.2, 0], [-1, 0.4, 0.3], [0.1, -0.5, 1]])('steers onto direction %s %s %s', (x, y, z) => {
    const b = fly('raptor', 6000, 280);
    const want = new Vector3(x, y, z).normalize();
    const c = neutralControls();
    for (let i = 0; i < 14 / STEP; i++) {
      steerToward(b, want, c);
      c.throttle = 1;
      b.step(c, STEP);
    }
    expect(b.forward(new Vector3()).angleTo(want)).toBeLessThan(4 * DEG);
  });
});

describe('pilot strain', () => {
  it('greys out under G, reds out under negative G and recovers', () => {
    const s = new PilotStrain();
    for (let i = 0; i < 5 / STEP; i++) s.step(9, STEP);
    expect(s.blackout).toBeGreaterThan(0.5);
    expect(s.redout).toBeLessThan(0.01);
    for (let i = 0; i < 5 / STEP; i++) s.step(1, STEP);
    expect(s.blackout).toBeLessThan(0.05);
    for (let i = 0; i < 3 / STEP; i++) s.step(-3.5, STEP);
    expect(s.redout).toBeGreaterThan(0.5);
  });
});
