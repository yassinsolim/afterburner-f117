import { Vector3 } from 'three';
import type { Sim } from './sim';

export interface Warnings {
  /** Seconds until the nearest missile arrives, or null. */
  missile: number | null;
  stall: boolean;
  /** The present path ends in the ground within `horizon` seconds. */
  altitude: boolean;
  damage: boolean;
}

const probe = new Vector3();

export function assess(sim: Sim, horizon: number): Warnings {
  const { player, threat } = sim;
  if (!player.alive) return { missile: null, stall: false, altitude: false, damage: false };
  const body = player.body;
  const grounded = sim.deck?.grounded === true;
  let altitude = false;
  // With the gear down the way to the surface is meant.
  for (let i = 1; i <= 6 && !altitude && !grounded && !body.gearDown; i++) {
    probe.copy(body.pos).addScaledVector(body.vel, (horizon * i) / 6);
    altitude = probe.y < sim.ground(probe.x, probe.z) + 8;
  }
  return {
    missile: threat ? threat.timeToTarget() : null,
    stall: body.stalled && !grounded,
    altitude,
    damage: player.hp < player.maxHp * 0.35,
  };
}
