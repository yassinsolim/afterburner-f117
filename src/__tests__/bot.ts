import { Vector3 } from 'three';
import { Pilot } from '../ai/pilot';
import { STRIP } from '../carrier/deck';
import { clamp, headingOf, seeded, wrapAngle } from '../core/math';
import { Craft } from '../game/sim';
import { CanyonMission, type CarrierMission, GEAR_SPEED, type Guidance, type Mission, type StealthMission } from '../missions/missions';
import { approachAssist, autoThrottle, steerToward } from '../physics/autopilot';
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
    sim.step(controls, { gun: pilot.trigger && controls !== own, missile: fire, flares: pilot.wantFlares, bomb: false });
    mission.update();
    sim.events.length = 0;
  }
}

const guide: Guidance = { path: 0, heading: null, bank: 0, power: false };

/**
 * Flies the carrier mission on the novice controls. `offset` is a constant glide slope error in
 * degrees that the bot holds, to come in high or low on purpose.
 */
export function playCarrier(mission: CarrierMission, limit: number, offset = 0, each?: () => void): void {
  const { sim, deck } = mission;
  const { body } = sim.player;
  const c = neutralControls();
  while (mission.status === 'active' && sim.time < limit) {
    Object.assign(c, neutralControls());
    const goal = mission.goal;
    if (deck.state === 'ready' || deck.state === 'stroke') c.burner = true;
    else if (body.gearDown && mission.next >= 4) {
      const g = mission.guidance(guide);
      const a = mission.approach;
      if (a) {
        c.pitch = clamp((offset - a.glide) * 1.1, -1, 1);
        c.roll = clamp(-a.course * 0.35 - wrapAngle(headingOf(body.vel) + STRIP.angle) * 3, -1, 1);
      } else if (goal) {
        aim.subVectors(goal, body.pos);
        c.roll = clamp(wrapAngle(headingOf(aim) - headingOf(body.vel)) * 2, -1, 1);
        c.pitch = clamp((aim.y / aim.length()) * 6, -1, 1);
      }
      approachAssist(body, g.path, g.heading, g.bank, c);
      if (g.power) c.throttle = 1;
      else autoThrottle(body, c);
    } else if (goal) {
      steerToward(body, aim.subVectors(goal, body.pos), c);
      const slow = mission.next >= 4;
      c.throttle = slow || body.airspeed > 190 ? 0.15 : 0.9;
      c.brake = slow;
      if (slow && body.airspeed < GEAR_SPEED) mission.toggleGear();
    } else if (!body.gearDown && body.airspeed < GEAR_SPEED) mission.toggleGear();
    sim.step(c, { gun: false, missile: false, flares: false, bomb: false });
    mission.update();
    sim.events.length = 0;
    each?.();
  }
}

/** Bombs the bunkers in turn from `height` metres, steering straight at each one. */
export function playStealth(mission: StealthMission, limit: number, height: number): void {
  const { sim } = mission;
  const { body } = sim.player;
  const c = neutralControls();
  const impact = new Vector3();
  let leaving = false;
  while (mission.status === 'active' && sim.time < limit) {
    const at = mission.goal ?? sim.player.target?.pos;
    if (at) {
      // Flew over it: open the distance before the next run.
      const range = Math.hypot(at.x - body.pos.x, at.z - body.pos.z);
      leaving = !mission.leaving && (leaving ? range < 5000 : range < 1400);
      const course = headingOf(body.vel);
      const turn = leaving ? 0 : clamp(wrapAngle(headingOf(aim.subVectors(at, body.pos)) - course), -0.9, 0.9);
      aim.set(Math.sin(course + turn), clamp((height - body.pos.y) / 1500, -0.3, 0.3), -Math.cos(course + turn));
    }
    steerToward(body, aim, c);
    c.throttle = body.airspeed > 250 ? 0.3 : 0.9;
    const sight = sim.bombs.length === 0 ? sim.bombSight(impact) : null;
    const bomb = sight?.site?.kind === 'bunker' && Math.hypot(sight.site.pos.x - impact.x, sight.site.pos.z - impact.z) < 60;
    sim.step(c, { gun: false, missile: false, flares: sim.threat !== null && sim.threat.timeToTarget() < 2, bomb });
    mission.update();
    sim.events.length = 0;
  }
}
