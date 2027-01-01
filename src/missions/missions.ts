import { Vector3 } from 'three';
import type { JetId } from '../aircraft/specs';
import { clamp } from '../core/math';
import { type Box, Sim, Site } from '../game/sim';
import { STEP } from '../physics/flight';
import { Archipelago, Canyon, type Island, type Pad, scatterIslands, type Terrain } from '../world/terrain';
import { canyonGates, crossGate, type Gate } from './gates';

export type MissionId = 'dogfight' | 'canyon' | 'naval';
export type SkyId = 'golden' | 'sunset' | 'midnight';
export type Status = 'active' | 'won' | 'lost';

export interface MissionInfo {
  id: MissionId;
  name: string;
  place: string;
  brief: string;
  sky: SkyId;
}

export const MISSIONS: Record<MissionId, MissionInfo> = {
  dogfight: {
    id: 'dogfight',
    name: 'Archipelago Ace',
    place: 'Coral Spine Islands, golden hour',
    brief: 'Three waves of fighters, then the Crimson Squadron and its ace. You are rearmed between waves.',
    sky: 'golden',
  },
  canyon: {
    id: 'canyon',
    name: 'Canyon Run',
    place: 'Redwall Canyon, sunset',
    brief: 'Eighteen gates on the canyon floor, against the clock. A missed gate costs three seconds.',
    sky: 'sunset',
  },
  naval: {
    id: 'naval',
    name: 'Naval Strike',
    place: 'Black Lantern Sea, midnight',
    brief: 'Destroy three island SAM batteries and their escort. Radars cannot see you below 180 feet.',
    sky: 'midnight',
  },
};

export const MISSION_IDS = Object.keys(MISSIONS) as MissionId[];

/** Carrier deck centre at sea level; it points along -Z. */
export interface CarrierPlace {
  x: number;
  z: number;
}

export const CARRIER = { length: 332, width: 76, deck: 20 };

function carrierBoxes(c: CarrierPlace): Box[] {
  return [
    {
      min: new Vector3(c.x - 36, -5, c.z - CARRIER.length / 2),
      max: new Vector3(c.x + 36, CARRIER.deck + 1, c.z + CARRIER.length / 2),
    },
    { min: new Vector3(c.x + 20, 0, c.z + 8), max: new Vector3(c.x + 36, 58, c.z + 62) },
  ];
}

export abstract class Mission {
  status: Status = 'active';
  objective = '';
  /** Why the mission ended, for the debrief. */
  reason = '';
  readonly gates: readonly Gate[] = [];
  readonly carrier: CarrierPlace | null = null;
  abstract readonly info: MissionInfo;
  abstract readonly sim: Sim;
  /** Set once the player is down; the debrief waits for the wreck. */
  private downTime = 0;
  private outTime = 0;

  /** One line of progress for the HUD. */
  abstract progress(): string;
  protected abstract run(dt: number): void;

  update(): void {
    const dt = STEP;
    const { sim } = this;
    if (this.status !== 'active') return;
    if (!sim.player.alive) {
      this.downTime += dt;
      if (this.downTime > 2.6) this.finish('lost', 'Aircraft lost');
      return;
    }
    this.run(dt);
    const p = sim.player.pos;
    this.outTime = Math.hypot(p.x, p.z) > sim.arena * 1.25 ? this.outTime + dt : 0;
    if (this.outTime > 25) this.finish('lost', 'Left the combat area');
  }

  /** Seconds left to turn back, or null while inside the area. */
  get returnTime(): number | null {
    return this.outTime > 0 ? Math.max(0, 25 - this.outTime) : null;
  }

  protected finish(status: Status, reason: string): void {
    this.status = status;
    this.reason = reason;
  }
}

const toward = new Vector3();
const place = new Vector3();

interface Wave {
  title: string;
  enemies: { jet: JetId; skill: number; hp: number; name: string; ace?: boolean }[];
}

const WAVES: Wave[] = [
  {
    title: 'WAVE 1: TWO BANDITS',
    enemies: [
      { jet: 'raptor', skill: 0.1, hp: 70, name: 'BANDIT 1' },
      { jet: 'raptor', skill: 0.15, hp: 70, name: 'BANDIT 2' },
    ],
  },
  {
    title: 'WAVE 2: THREE BANDITS',
    enemies: [
      { jet: 'felon', skill: 0.3, hp: 85, name: 'VIPER 1' },
      { jet: 'raptor', skill: 0.3, hp: 85, name: 'VIPER 2' },
      { jet: 'raptor', skill: 0.35, hp: 85, name: 'VIPER 3' },
    ],
  },
  {
    title: 'WAVE 3: FOUR BANDITS',
    enemies: [
      { jet: 'felon', skill: 0.4, hp: 85, name: 'TALON 1' },
      { jet: 'felon', skill: 0.4, hp: 85, name: 'TALON 2' },
      { jet: 'raptor', skill: 0.4, hp: 85, name: 'TALON 3' },
      { jet: 'raptor', skill: 0.4, hp: 85, name: 'TALON 4' },
    ],
  },
  {
    title: 'CRIMSON SQUADRON INBOUND',
    enemies: [
      { jet: 'felon', skill: 0.95, hp: 260, name: 'CRIMSON ACE', ace: true },
      { jet: 'felon', skill: 0.45, hp: 90, name: 'CRIMSON 2' },
      { jet: 'felon', skill: 0.45, hp: 90, name: 'CRIMSON 3' },
    ],
  },
];

export class DogfightMission extends Mission {
  readonly info = MISSIONS.dogfight;
  readonly sim: Sim;
  override readonly carrier = { x: -900, z: 1700 };
  wave = -1;
  private pause = 2.5;

  constructor(jet: JetId) {
    super();
    const terrain = new Archipelago(scatterIslands(117, 15, 14500, 1800));
    this.sim = new Sim({ terrain, arena: 15000, seed: 5, jet, obstacles: carrierBoxes(this.carrier) });
    this.sim.player.body.place(new Vector3(-500, 1100, 2400), new Vector3(0, 0, -1), 250);
    this.objective = 'Hostile fighters on the way';
  }

  progress(): string {
    const left = this.sim.enemies.filter((e) => e.alive).length;
    return this.wave < 0 ? 'STAND BY' : `WAVE ${this.wave + 1}/${WAVES.length}  HOSTILES ${left}`;
  }

  protected run(dt: number): void {
    const { sim } = this;
    if (sim.enemies.some((e) => e.alive)) return;
    this.pause -= dt;
    if (this.pause > 0) return;
    this.pause = 4;
    if (this.wave === WAVES.length - 1) {
      sim.score += Math.round(sim.player.hp * 20);
      this.finish('won', 'Crimson Squadron destroyed');
      return;
    }
    this.wave++;
    const wave = WAVES[this.wave];
    if (this.wave > 0) sim.resupply();
    sim.message(wave.title, this.wave === WAVES.length - 1 ? 'bad' : 'info');
    this.objective = this.wave === WAVES.length - 1 ? 'Shoot down the Crimson Ace' : 'Shoot down every bandit';
    const p = sim.player.pos;
    // From the middle of the map side, so nobody starts outside the arena.
    const base = Math.atan2(-p.x, -p.z) + (sim.rand() - 0.5) * 0.9;
    wave.enemies.forEach((e, i) => {
      const angle = base + (i - (wave.enemies.length - 1) / 2) * 0.14;
      const dist = 6200 + i * 250;
      place.set(p.x + Math.sin(angle) * dist, clamp(p.y + 250 - i * 120, 900, 4500), p.z + Math.cos(angle) * dist);
      place.y = Math.max(place.y, sim.ground(place.x, place.z) + 600);
      sim.spawnEnemy(e.jet, e.name, e.skill, place, toward.copy(p), e.hp, e.ace);
    });
    sim.player.target = null;
  }
}

export const MISS_PENALTY = 3;

export class CanyonMission extends Mission {
  readonly info = MISSIONS.canyon;
  readonly sim: Sim;
  readonly terrain = new Canyon();
  override readonly gates: readonly Gate[] = canyonGates(this.terrain);
  readonly passed: boolean[] = [];
  /** Clock at each gate, penalties included. */
  readonly splits: number[] = [];
  next = 0;
  clock = 0;
  penalty = 0;
  /** Difference to the best run at the last gate, negative when faster. */
  delta: number | null = null;
  private readonly before = new Vector3();

  /** The point this far along the line from the aircraft through the next gates. */
  along(distance: number, out: Vector3): Vector3 {
    let from: Vector3 = this.sim.player.pos;
    let left = distance;
    for (const { pos } of this.gates.slice(this.next)) {
      const leg = from.distanceTo(pos);
      if (leg >= left) return out.lerpVectors(from, pos, left / leg);
      left -= leg;
      from = pos;
    }
    return out.copy(from);
  }

  constructor(
    jet: JetId,
    private readonly best: readonly number[] | null = null,
  ) {
    super();
    const { terrain } = this;
    this.sim = new Sim({ terrain, arena: 60000, seed: 3, jet });
    const z = 0;
    const dir = new Vector3(-terrain.slope(z), 0, -1);
    this.sim.player.body.place(new Vector3(terrain.centre(z), 190, z), dir, 320);
    this.before.copy(this.sim.player.pos);
    this.objective = `Fly through all ${this.gates.length} gates`;
  }

  get time(): number {
    return this.clock + this.penalty;
  }

  progress(): string {
    return `GATE ${Math.min(this.next + 1, this.gates.length)}/${this.gates.length}  ${this.time.toFixed(2)}`;
  }

  protected run(dt: number): void {
    const { sim } = this;
    this.clock += dt;
    const now = sim.player.pos;
    const gate = this.gates[this.next];
    const result = crossGate(gate, this.before, now);
    this.before.copy(now);
    if (result === 'none') {
      if (now.distanceTo(gate.pos) > 5500) this.finish('lost', 'Left the course');
      return;
    }
    const passed = result === 'pass';
    if (!passed) this.penalty += MISS_PENALTY;
    this.passed.push(passed);
    this.splits.push(this.time);
    const reference = this.best?.[this.next];
    this.delta = reference === undefined ? null : this.time - reference;
    sim.events.push({ type: 'gate', passed, index: this.next });
    if (passed) sim.score += 500 + Math.round(Math.max(0, sim.player.body.mach - 1) * 1000);
    else sim.message(`MISSED GATE  +${MISS_PENALTY} s`, 'bad');
    this.next++;
    if (this.next < this.gates.length) return;
    sim.score += Math.max(0, Math.round((110 - this.time) * 100));
    this.finish('won', `Course time ${this.time.toFixed(2)} s`);
  }
}

const NAVAL_ISLANDS: Island[] = [
  { x: -3200, z: -6200, radius: 1250, peak: 430 },
  { x: 3900, z: -8200, radius: 1500, peak: 560 },
  { x: -600, z: -12200, radius: 1700, peak: 620 },
  { x: 7200, z: -2600, radius: 900, peak: 330 },
  { x: -8300, z: -1500, radius: 1100, peak: 420 },
  { x: -7600, z: -11800, radius: 1200, peak: 480 },
  { x: 8600, z: -13200, radius: 1000, peak: 380 },
];

/** Radar and launcher pads of the three defended islands, offset from the island centre. */
const BATTERIES: { island: number; radar: [number, number]; launchers: [number, number][] }[] = [
  { island: 0, radar: [160, 330], launchers: [[-420, 430], [560, 120]] },
  { island: 1, radar: [-260, 420], launchers: [[360, 520], [-650, 60]] },
  { island: 2, radar: [120, 520], launchers: [[-560, 480], [680, 320]] },
];

function navalTerrain(): { terrain: Terrain; sites: Site[] } {
  const bare = new Archipelago(NAVAL_ISLANDS);
  const pads: Pad[] = [];
  const sites: Site[] = [];
  BATTERIES.forEach((b, battery) => {
    const s = NAVAL_ISLANDS[b.island];
    const add = (kind: 'radar' | 'launcher', [dx, dz]: [number, number]): void => {
      const x = s.x + dx;
      const z = s.z + dz;
      const y = Math.max(bare.height(x, z), 16) + (kind === 'radar' ? 24 : 6);
      pads.push({ x, z, y, radius: 55 });
      sites.push(new Site(kind, battery, new Vector3(x, y + 6, z)));
    };
    add('radar', b.radar);
    for (const l of b.launchers) add('launcher', l);
  });
  return { terrain: new Archipelago(NAVAL_ISLANDS, pads), sites };
}

export class NavalMission extends Mission {
  readonly info = MISSIONS.naval;
  readonly sim: Sim;
  override readonly carrier = { x: 260, z: 1100 };
  private escorts = 0;
  private readonly silenced = new Set<number>();

  constructor(jet: JetId) {
    super();
    const { terrain, sites } = navalTerrain();
    this.sim = new Sim({ terrain, arena: 17000, seed: 21, jet, obstacles: carrierBoxes(this.carrier) });
    this.sim.sites.push(...sites);
    this.sim.player.body.place(new Vector3(0, 320, 900), new Vector3(0, 0, -1), 230);
    this.objective = 'Destroy the SAM batteries and their escort';
  }

  progress(): string {
    const { sim } = this;
    const sites = sim.sites.filter((s) => s.alive).length;
    return `SITES ${sites}/${sim.sites.length}  ESCORT ${sim.enemies.filter((e) => e.alive).length}`;
  }

  protected run(): void {
    const { sim } = this;
    const downed = sim.sites.filter((s) => !s.alive).length;
    for (const { battery } of sim.sites) {
      if (this.silenced.has(battery) || sim.sites.some((s) => s.alive && s.battery === battery)) continue;
      this.silenced.add(battery);
      sim.message('BATTERY SILENCED: RESUPPLIED', 'good');
      sim.resupply();
    }
    // The first pair flies patrol; a second pair scrambles when half the sites are gone.
    if (this.escorts === 0 || (this.escorts === 1 && downed >= 4)) {
      const late = this.escorts === 1;
      this.escorts++;
      for (let i = 0; i < 2; i++) {
        place.set(-1400 + i * 2800, 1300 + i * 200, late ? -15500 : -10500);
        sim.spawnEnemy(late ? 'felon' : 'raptor', `SENTRY ${this.escorts * 2 - 1 + i}`, late ? 0.55 : 0.35, place, toward.set(0, 0, 0), 90);
      }
      if (late) {
        sim.message('ESCORT SCRAMBLED', 'bad');
      }
    }
    if (downed === sim.sites.length && !sim.enemies.some((e) => e.alive)) {
      sim.score += Math.round(sim.player.hp * 20);
      this.finish('won', 'All batteries destroyed');
    }
  }
}

/** `bestSplits` is the canyon run to compare against. */
export function createMission(id: MissionId, jet: JetId, bestSplits: readonly number[] | null = null): Mission {
  switch (id) {
    case 'dogfight':
      return new DogfightMission(jet);
    case 'canyon':
      return new CanyonMission(jet, bestSplits);
    case 'naval':
      return new NavalMission(jet);
  }
}
