import { Vector3 } from 'three';
import { Pilot } from '../ai/pilot';
import { seeded } from '../core/math';
import { Craft } from '../game/sim';
import { CanyonMission, type Mission } from '../missions/missions';
import { steerToward } from '../physics/autopilot';
import { type Controls, neutralControls, STEP } from '../physics/flight';

const aim = new Vector3();

/** Plays a mission through the same controls and triggers as a person. */
export function playMission(mission: Mission, seed: number, limit: number): void {
  const { sim } = mission;
  const p = sim.player;
  const pilot = new Pilot(0.9, seeded(seed));
  const own = neutralControls();
  let reload = 0;
  let leaving = false;
  while (mission.status === 'active' && sim.time < limit) {
    reload -= STEP;
    const t = p.target;
    const foe = t instanceof Craft ? t : null;
    const { threat } = sim;
    let controls: Controls = own;
    let missile = false;
    pilot.update(p.body, foe?.body ?? null, threat?.timeToTarget() ?? Infinity, threat?.pos ?? null, sim, STEP);
    if (mission instanceof CanyonMission) {
      const gate = mission.gates[Math.min(mission.next, mission.gates.length - 1)];
      const z = p.pos.z - 1.6 * p.body.airspeed;
      const index = Math.min(Math.max((mission.gates[0].pos.z - z) / 1120, 0), mission.gates.length - 1.001);
      const a = mission.gates[Math.floor(index)].pos;
      const b = mission.gates[Math.floor(index) + 1].pos;
      const k = index % 1;
      const f = k * k * (3 - 2 * k);
      const side = mission.terrain.offset(a.x, a.z) * (1 - f) + mission.terrain.offset(b.x, b.z) * f;
      aim.set(mission.terrain.centre(z) + side, a.y + (b.y - a.y) * f, z).sub(p.pos);
      if (gate.pos.z > p.pos.z) aim.subVectors(gate.pos, p.pos);
      steerToward(p.body, aim, own);
      own.throttle = 1;
    } else if (!t || foe || threat || pilot.state === 'recover') {
      controls = pilot.controls;
      missile = pilot.wantMissile;
    } else {
      // Ground target: run in above the hills, shoot, turn away to the side, come back.
      aim.subVectors(t.pos, p.pos).setY(0);
      const range = aim.length();
      aim.divideScalar(range);
      leaving = leaving ? range < 4600 : range < 1900;
      if (leaving) aim.negate();
      let ground = 0;
      for (let s = 0; s < 8; s++) ground = Math.max(ground, sim.ground(p.pos.x + p.vel.x * s, p.pos.z + p.vel.z * s));
      aim.y = Math.min(Math.max((ground + 420 - p.pos.y) / 1200, -0.2), 0.6);
      if (!leaving && range < 4800) aim.subVectors(t.pos, p.pos);
      steerToward(p.body, aim, own);
      own.throttle = 0.9;
      missile = !leaving && range < 4500;
    }
    const fire = missile && reload <= 0 && p.lock.state === 'LOCKED';
    if (fire) reload = 3.5;
    sim.step(controls, { gun: pilot.trigger && controls !== own, missile: fire, flares: pilot.wantFlares });
    mission.update();
    sim.events.length = 0;
  }
}
