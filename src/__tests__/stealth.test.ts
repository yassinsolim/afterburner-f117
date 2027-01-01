import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { JET_IDS, JETS } from '../aircraft/specs';
import { DEG } from '../core/math';
import { Sim, Site, type Triggers } from '../game/sim';
import { StealthMission } from '../missions/missions';
import { neutralControls, STEP } from '../physics/flight';
import { blastDamage, Bomb, GLIDE_BOMB, impactPoint, releaseVelocity } from '../weapons/bomb';
import { inBeam, radarRange, SWEEP } from '../weapons/radar';
import { playStealth } from './bot';

const IDLE: Triggers = { gun: false, missile: false, flares: false, bomb: false };
const flat = (y: number) => ({ height: () => y });
const UP = new Vector3(0, 1, 0);

describe('search radar', () => {
  it('sees the F-117X from 45% less far than the other jets', () => {
    expect(radarRange(JETS.nighthawk) / radarRange(JETS.raptor)).toBeCloseTo(0.55, 9);
    expect(radarRange(JETS.felon)).toBe(radarRange(JETS.raptor));
  });

  it('covers a fan around the azimuth, up to its top edge and range', () => {
    const radar = new Vector3(100, 20, 300);
    const at = (bearing: number, flatRange: number, up: number): Vector3 =>
      new Vector3(radar.x + Math.sin(bearing) * flatRange, radar.y + up, radar.z - Math.cos(bearing) * flatRange);
    const east = 90 * DEG;
    expect(inBeam(radar, east, 5000, at(east, 4000, 300))).toBe(true);
    expect(inBeam(radar, east, 5000, at(east + SWEEP.halfWidth * 0.95, 4000, 300))).toBe(true);
    expect(inBeam(radar, east, 5000, at(east + SWEEP.halfWidth * 1.05, 4000, 300))).toBe(false);
    expect(inBeam(radar, east, 3900, at(east, 4000, 300))).toBe(false);
    expect(inBeam(radar, east, 5000, at(east, 1000, 1000 * Math.tan(SWEEP.top) + 20))).toBe(false);
    // After many turns the azimuth is far above 360 degrees.
    expect(inBeam(radar, east + 20 * Math.PI, 5000, at(east, 4000, 300))).toBe(true);
  });

  /** Flies level past a radar 4 km away for one turn of its beam and a bit. */
  const detections = (jet: (typeof JET_IDS)[number], height: number): number => {
    const sim = new Sim({ terrain: flat(0), arena: 1e5, seed: 1, jet });
    sim.sites.push(new Site('search', 0, new Vector3(4000, 20, 0)));
    const { body } = sim.player;
    for (let t = 0; t < 14; t += STEP) {
      body.place(new Vector3(0, height, 0), new Vector3(0, 0, -1), 230);
      sim.step(neutralControls(), IDLE);
    }
    return sim.detections;
  };

  it('finds the Raptor where the Nighthawk passes unseen, and nobody below the clutter', () => {
    expect(detections('raptor', 600)).toBeGreaterThan(0);
    expect(detections('nighthawk', 600)).toBe(0);
    expect(detections('raptor', 40)).toBe(0);
  });
});

describe('glide bomb', () => {
  it.each([
    ['level', new Vector3(0, 0, -240), 1200],
    ['in a dive', new Vector3(60, -120, -220), 1500],
    ['in a climb', new Vector3(0, 70, -200), 400],
  ])('falls where the sight says, released %s', (_, velocity, height) => {
    const pos = new Vector3(50, height, 900);
    const vel = releaseVelocity(velocity, UP, new Vector3());
    const hit = new Vector3();
    const time = impactPoint(pos, vel, flat(35), hit);
    expect(time).toBeGreaterThan(0);

    const bomb = new Bomb(pos.clone(), vel.clone(), null);
    let fell = 0;
    while (bomb.pos.y > 35) {
      bomb.step(STEP);
      fell += STEP;
    }
    expect(bomb.pos.distanceTo(hit)).toBeLessThan(5);
    expect(fell).toBeCloseTo(time, 1);
  });

  it('has no impact point while climbing away out of reach', () => {
    expect(impactPoint(new Vector3(0, 9000, 0), new Vector3(0, 300, -100), flat(0), new Vector3())).toBe(-1);
  });

  it('steers onto a bunker inside the capture ring', () => {
    const pos = new Vector3(0, 900, 0);
    const vel = releaseVelocity(new Vector3(0, 0, -230), UP, new Vector3());
    const aim = new Vector3();
    impactPoint(pos, vel, flat(0), aim);
    aim.x += GLIDE_BOMB.capture * 0.7;
    aim.z += GLIDE_BOMB.capture * 0.7;
    const bomb = new Bomb(pos, vel, aim);
    while (bomb.pos.y > 0) bomb.step(STEP);
    expect(bomb.pos.distanceTo(aim)).toBeLessThan(GLIDE_BOMB.core);
  });

  it('does full damage at the centre and none past the blast', () => {
    expect(blastDamage(0)).toBe(GLIDE_BOMB.damage);
    expect(blastDamage(GLIDE_BOMB.core + 10)).toBeLessThan(GLIDE_BOMB.damage);
    expect(blastDamage(GLIDE_BOMB.blast)).toBe(0);
  });

  it('destroys a bunker with one hit; a drop far short leaves it standing', () => {
    const drop = (short: number): { site: Site; sim: Sim } => {
      const sim = new Sim({ terrain: flat(0), arena: 1e5, seed: 1, jet: 'nighthawk' });
      const { body } = sim.player;
      body.place(new Vector3(0, 900, 0), new Vector3(0, 0, -1), 230);
      const hit = new Vector3();
      sim.bombSight(hit);
      const site = new Site('bunker', 0, new Vector3(0, 6, hit.z - short));
      sim.sites.push(site);
      sim.step(neutralControls(), { ...IDLE, bomb: true });
      while (sim.bombs.length > 0) sim.step(neutralControls(), IDLE);
      return { site, sim };
    };
    const on = drop(40);
    expect(on.site.alive).toBe(false);
    expect(on.sim.bombHits).toBe(1);
    expect(on.sim.player.bombs).toBe(JETS.nighthawk.bombs - 1);
    const off = drop(400);
    expect(off.site.hp).toBe(off.site.maxHp);
    expect(off.sim.bombHits).toBe(0);
  });
});

describe('stealth mission', () => {
  it.each(JET_IDS)('can be won with %s', (jet) => {
    const m = new StealthMission(jet);
    playStealth(m, 400, 700);
    expect(m.reason).not.toBe('Out of bombs');
    expect(m.status).toBe('won');
    expect(m.bunkers).toBe(0);
  });

  it('needs the exfil after the last bunker, and pays for staying unseen', () => {
    const m = new StealthMission('nighthawk');
    for (const s of m.sim.sites) if (s.kind === 'bunker') s.alive = false;
    m.sim.player.pos.set(0, 400, -9000);
    m.update();
    expect(m.leaving).toBe(true);
    expect(m.status).toBe('active');
    m.sim.player.pos.copy(m.goal!);
    m.update();
    expect(m.status).toBe('won');
    expect(m.sim.score).toBeGreaterThanOrEqual(5000);
  });

  it('is lost when the bombs run out', () => {
    const m = new StealthMission('raptor');
    m.sim.player.bombs = 0;
    m.update();
    expect(m.status).toBe('lost');
  });
});
