import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { JET_IDS } from '../aircraft/specs';
import { type Triggers } from '../game/sim';
import { canyonGates, crossGate, type Gate, GATE_COUNT } from '../missions/gates';
import { loadRuns, type Run, saveRun } from '../missions/leaderboard';
import { CanyonMission, CarrierMission, createMission, MISS_PENALTY, MISSION_IDS, NavalMission } from '../missions/missions';
import { neutralControls, STEP } from '../physics/flight';
import { Canyon, lineOfSight } from '../world/terrain';
import { playMission } from './bot';

const IDLE: Triggers = { gun: false, missile: false, flares: false, bomb: false };

describe('gates', () => {
  const gate: Gate = { pos: new Vector3(0, 100, -500), normal: new Vector3(0, 0, -1), radius: 50 };
  const go = (x: number, y: number, from: number, to: number): string => crossGate(gate, new Vector3(x, y, from), new Vector3(x, y, to));

  it('tells a pass from a miss at the rim', () => {
    expect(go(49, 100, -499, -501)).toBe('pass');
    expect(go(51, 100, -499, -501)).toBe('miss');
    expect(go(0, 149, -499, -501)).toBe('pass');
  });

  it('catches a jump straight across and ignores everything else', () => {
    expect(go(0, 100, 0, -5000)).toBe('pass');
    expect(go(0, 100, -400, -499)).toBe('none');
    expect(go(0, 100, -501, -499)).toBe('none');
    expect(go(0, 100, -501, -600)).toBe('none');
  });

  it('counts a step that ends on the plane once', () => {
    expect(go(0, 100, -499, -500)).toBe('pass');
    expect(go(0, 100, -500, -501)).toBe('none');
  });

  it('leaves every canyon gate clear of rock', () => {
    const canyon = new Canyon();
    const gates = canyonGates(canyon);
    expect(gates).toHaveLength(GATE_COUNT);
    for (const g of gates) {
      const across = new Vector3(-g.normal.z, 0, g.normal.x);
      for (let a = 0; a < 16; a++) {
        const t = (a / 16) * Math.PI * 2;
        const p = g.pos.clone().addScaledVector(across, Math.cos(t) * g.radius).add(new Vector3(0, Math.sin(t) * g.radius, 0));
        expect(p.y).toBeGreaterThan(canyon.height(p.x, p.z) + 3);
      }
    }
  });
});

describe('canyon run', () => {
  it.each(JET_IDS)('can be flown clean with %s', (jet) => {
    const m = createMission('canyon', jet) as CanyonMission;
    playMission(m, 1, 120);
    expect(m.status).toBe('won');
    expect(m.passed.filter(Boolean)).toHaveLength(GATE_COUNT);
    expect(m.splits).toHaveLength(GATE_COUNT);
    expect([...m.splits].sort((a, b) => a - b)).toEqual(m.splits);
    expect(m.sim.player.body.mach).toBeGreaterThan(0.95);
  });

  it('adds the penalty for a missed gate and compares with the best run', () => {
    const best = Array.from({ length: GATE_COUNT }, () => 1);
    const m = new CanyonMission('raptor', best);
    const p = m.sim.player.pos;
    const g = m.gates[0];
    const idle = neutralControls();
    p.copy(g.pos).add(new Vector3(0, 300, 5));
    m.sim.player.body.vel.set(0, 0, -300);
    m.update();
    while (m.next === 0 && m.sim.time < 1) {
      m.sim.step(idle, IDLE);
      m.update();
    }
    expect(m.passed).toEqual([false]);
    expect(m.time - m.clock).toBe(MISS_PENALTY);
    expect(m.delta).toBeCloseTo(m.time - 1, 9);
  });
});

describe('combat missions', () => {
  it('sends the next wave after the first is shot down', () => {
    const m = createMission('dogfight', 'raptor');
    playMission(m, 1, 60);
    expect(m.sim.kills).toBeGreaterThanOrEqual(2);
    expect(m.progress()).toMatch(/^WAVE [234]\/4/);
  });

  it('wins the naval strike only when sites and escort are gone', () => {
    const m = new NavalMission('felon');
    const step = (): void => {
      m.sim.step(neutralControls(), IDLE);
      m.update();
    };
    step();
    for (const s of m.sim.sites) s.alive = false;
    step();
    expect(m.status).toBe('active');
    for (const e of m.sim.enemies) e.alive = false;
    step();
    expect(m.status).toBe('won');
  });

  it.each(MISSION_IDS)('ends %s when the player hits the ground', (id) => {
    const m = createMission(id, 'raptor');
    const p = m.sim.player;
    if (m instanceof CarrierMission) {
      m.deck.state = 'air';
      p.pos.set(3000, 300, 0);
    }
    p.body.vel.set(0, -400, -50);
    for (let t = 0; t < 12 && m.status === 'active'; t += STEP) {
      m.sim.step({ ...neutralControls(), pitch: -1 }, IDLE);
      m.update();
    }
    expect(p.alive).toBe(false);
    expect(m.status).toBe('lost');
  });

  it('fires no missile without a lock, and two at most before reloading', () => {
    const m = createMission('dogfight', 'raptor');
    const fire = { ...IDLE, missile: true };
    const full = m.sim.player.missiles;
    m.sim.step(neutralControls(), fire);
    expect(m.sim.player.missiles).toBe(full);
    while (m.sim.player.lock.state !== 'LOCKED' && m.sim.time < 20) {
      m.sim.step(neutralControls(), IDLE);
      m.update();
    }
    for (let i = 0; i < 1 / STEP; i++) m.sim.step(neutralControls(), fire);
    expect(m.sim.player.missiles).toBe(full - 2);
  });
});

describe('terrain', () => {
  it('blocks the line of sight behind a canyon wall', () => {
    const c = new Canyon();
    const z = -3000;
    const x = c.centre(z);
    expect(lineOfSight(c, { x, y: 150, z }, { x: x + 1500, y: 150, z })).toBe(false);
    expect(lineOfSight(c, { x, y: 1500, z }, { x: x + 1500, y: 1500, z })).toBe(true);
  });
});

describe('leaderboard', () => {
  const memory = (start: string | null = null): Pick<Storage, 'getItem' | 'setItem'> => {
    let value = start;
    return { getItem: () => value, setItem: (_, v) => void (value = v) };
  };
  const run = (time: number): Run => ({ jet: 'raptor', time, splits: [time], date: '' });

  it('keeps the five fastest runs in order', () => {
    const store = memory();
    expect(saveRun(store, run(60))).toBe(1);
    expect(saveRun(store, run(50))).toBe(1);
    expect(saveRun(store, run(70))).toBe(3);
    saveRun(store, run(55));
    saveRun(store, run(65));
    expect(saveRun(store, run(99))).toBeNull();
    expect(loadRuns(store).map((r) => r.time)).toEqual([50, 55, 60, 65, 70]);
  });

  it('starts over from damaged or blocked storage', () => {
    expect(loadRuns(memory('{oops'))).toEqual([]);
    expect(loadRuns(memory('[{"time":"fast"}, null]'))).toEqual([]);
    const blocked = {
      getItem: (): string | null => {
        throw new Error('blocked');
      },
      setItem: (): void => {
        throw new Error('blocked');
      },
    };
    expect(saveRun(blocked, run(60))).toBe(1);
  });
});
