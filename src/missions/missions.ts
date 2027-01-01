import { Vector3 } from 'three';
import { type Persona, RIVALS } from '../ai/human';
import type { JetId } from '../aircraft/specs';
import {
  type Approach,
  CARRIER,
  type CarrierPlace,
  FlightDeck,
  GLIDE_SLOPE,
  type Grade,
  gradePass,
  LIMITS,
  STRIP,
} from '../carrier/deck';
import { clamp, DEG, headingOf, KNOTS, lerp, smoothstep, wrapAngle } from '../core/math';
import { type Box, Sim, Site, type SiteKind } from '../game/sim';
import { STEP } from '../physics/flight';
import { Archipelago, Canyon, type Island, type Pad, scatterIslands, type Terrain } from '../world/terrain';
import { canyonGates, crossGate, type Gate } from './gates';

export type MissionId = 'dogfight' | 'canyon' | 'naval' | 'carrier' | 'stealth';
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
  carrier: {
    id: 'carrier',
    name: 'Carrier Ops',
    place: 'USS Resolute, golden hour',
    brief: 'Catapult off the bow, fly the beacon pattern and bring the jet back onto the wires. Gear and hook: G.',
    sky: 'golden',
  },
  stealth: {
    id: 'stealth',
    name: 'Midnight Stealth Strike',
    place: 'Hollow Moon Archipelago, midnight',
    brief: 'Slip past the search radars, put a glide bomb (B) on each of four bunkers, and get out. The F-117X is seen from 45% less far.',
    sky: 'midnight',
  },
};

export const MISSION_IDS = Object.keys(MISSIONS) as MissionId[];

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
  /** Gate to fly through now, and how the ones before it went. */
  next = 0;
  readonly passed: boolean[] = [];
  abstract readonly info: MissionInfo;
  abstract readonly sim: Sim;
  /** Set once the player is down; the debrief waits for the wreck. */
  private downTime = 0;
  /** What brought the player down, for the debrief. */
  private loss = 'Aircraft lost';
  private outTime = 0;

  /** One line of progress for the HUD. */
  abstract progress(): string;
  protected abstract run(dt: number): void;

  /** Point to fly to, or null when the target is the way. */
  get goal(): Vector3 | null {
    return this.gates[this.next]?.pos ?? null;
  }

  update(): void {
    const dt = STEP;
    const { sim } = this;
    if (this.status !== 'active') return;
    if (!sim.player.alive) {
      this.downTime += dt;
      if (sim.deckEvent?.type === 'crash') this.loss = sim.deckEvent.reason;
      if (this.downTime > 2.6) this.finish('lost', this.loss);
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
  enemies: { jet: JetId; skill: number; hp: number; name: string; ace?: Persona }[];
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
      { jet: 'felon', skill: 0.3, hp: 85, name: 'JACKAL 1' },
      { jet: 'raptor', skill: 0.3, hp: 85, name: 'JACKAL 2' },
      { jet: 'raptor', skill: 0.35, hp: 85, name: 'JACKAL 3' },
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
    title: 'CRIMSON SQUADRON: VIPER, GHOST, KESTREL',
    enemies: [
      { jet: 'felon', skill: 0.8, hp: 150, name: RIVALS.viper.name, ace: RIVALS.viper },
      { jet: 'raptor', skill: 0.8, hp: 140, name: RIVALS.ghost.name, ace: RIVALS.ghost },
      { jet: 'felon', skill: 0.75, hp: 140, name: RIVALS.kestrel.name, ace: RIVALS.kestrel },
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
    this.objective = this.wave === WAVES.length - 1 ? 'Shoot down the three Crimson aces' : 'Shoot down every bandit';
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
  /** Clock at each gate, penalties included. */
  readonly splits: number[] = [];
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

interface Emplacement {
  kind: SiteKind;
  battery: number;
  /** Index of the island, and the offset from its centre. */
  island: number;
  at: [number, number];
}

/** Height of the ground a building stands on, over the natural ground. */
const RAISED: Record<SiteKind, number> = { radar: 24, search: 24, launcher: 6, bunker: 4 };

function fortify(islands: Island[], plan: Emplacement[]): { terrain: Terrain; sites: Site[] } {
  const bare = new Archipelago(islands);
  const pads: Pad[] = [];
  const sites = plan.map(({ kind, battery, island, at: [dx, dz] }) => {
    const x = islands[island].x + dx;
    const z = islands[island].z + dz;
    const y = Math.max(bare.height(x, z), 16) + RAISED[kind];
    pads.push({ x, z, y, radius: 55 });
    return new Site(kind, battery, new Vector3(x, y + 6, z));
  });
  return { terrain: new Archipelago(islands, pads), sites };
}

export class NavalMission extends Mission {
  readonly info = MISSIONS.naval;
  readonly sim: Sim;
  override readonly carrier = { x: 260, z: 1100 };
  private escorts = 0;
  private readonly silenced = new Set<number>();

  constructor(jet: JetId) {
    super();
    const { terrain, sites } = fortify(
      NAVAL_ISLANDS,
      BATTERIES.flatMap(({ island, radar, launchers }, battery) => [
        { kind: 'radar', battery, island, at: radar },
        ...launchers.map((at): Emplacement => ({ kind: 'launcher', battery, island, at })),
      ]),
    );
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

const beacon = (x: number, y: number, z: number, nx: number, nz: number): Gate => ({
  pos: new Vector3(x, y, z),
  normal: new Vector3(nx, 0, nz).normalize(),
  radius: 190,
});

/** What the autopilot of the novice controls flies with the stick centred. */
export interface Guidance {
  /** Climb angle, radians. */
  path: number;
  /** Compass angle, or null for wings level. */
  heading: number | null;
  /** Bank of a full turn, radians. */
  bank: number;
  /** Full power instead of approach speed. */
  power: boolean;
}

/** Above this speed the gear comes up by itself, m/s. */
export const GEAR_SPEED = 128;
/** Bank of a full turn with the gear down. */
const APPROACH_BANK = 32 * DEG;
/** The officer grades the pass from this far out, metres before the stern. */
const GROOVE = 900;
/** First gate after a bolter: the downwind leg. */
const DOWNWIND = 2;

/** Catapult shot, one left-hand circuit around the beacons, and an arrested landing. */
export class CarrierMission extends Mission {
  readonly info = MISSIONS.carrier;
  readonly sim: Sim;
  readonly deck: FlightDeck;
  override readonly carrier = { x: 0, z: 0 };
  override readonly gates: readonly Gate[];
  bolters = 0;
  grade: Grade | null = null;
  /** Where the hook is against the glide slope, or null away from the final approach. */
  approach: Approach | null = null;
  private readonly before = new Vector3();
  private samples = 0;
  private glideSum = 0;
  private lineupSum = 0;
  private past = false;

  constructor(jet: JetId) {
    super();
    const deck = (this.deck = new FlightDeck(this.carrier));
    const terrain = new Archipelago(scatterIslands(64, 9, 15000, 7600));
    this.sim = new Sim({ terrain, arena: 15000, seed: 8, jet, obstacles: carrierBoxes(this.carrier), deck });
    deck.park(this.sim.player.body);
    this.before.copy(this.sim.player.pos);
    const final = deck.slopePoint(3300, new Vector3());
    this.gates = [
      beacon(0, 230, -2400, 0, -1),
      beacon(-1500, 330, -4200, -1, 0),
      beacon(-3000, 330, -1500, 0, 1),
      beacon(-2800, 330, 3800, 0, 1),
      beacon(-700, 290, 5700, 1, 0),
      { pos: final, normal: new Vector3(-Math.sin(STRIP.angle), 0, -Math.cos(STRIP.angle)), radius: 190 },
    ];
    this.objective = 'Hold the afterburner (Shift) for the catapult';
  }

  progress(): string {
    if (this.deck.state === 'ready') return 'CATAPULT 1  READY';
    const bolters = this.bolters > 0 ? `  BOLTERS ${this.bolters}` : '';
    if (this.next < this.gates.length) return `BEACON ${this.next + 1}/${this.gates.length}${bolters}`;
    return `FINAL APPROACH${bolters}`;
  }

  /** Lowers or raises gear, flaps and hook. */
  toggleGear(): void {
    const { body } = this.sim.player;
    if (this.deck.grounded) return;
    if (!body.gearDown && body.airspeed > GEAR_SPEED) {
      this.sim.message(`TOO FAST FOR THE GEAR: BELOW ${Math.floor((GEAR_SPEED * KNOTS) / 10) * 10} KT`, 'bad');
      return;
    }
    body.gearDown = !body.gearDown;
    this.sim.message(body.gearDown ? 'GEAR AND HOOK DOWN' : 'GEAR AND HOOK UP', 'info');
  }

  guidance(out: Guidance): Guidance {
    const { body } = this.sim.player;
    out.path = body.pos.y < 120 && !this.approach ? 7 * DEG : 0;
    out.heading = null;
    out.bank = APPROACH_BANK;
    // On the steel it is either a bolter or the end of the shot.
    out.power = this.deck.grounded;
    if (this.approach) {
      const { glide, course, along } = this.approach;
      // Close in, a full turn must not put a wing into the deck.
      out.bank = lerp(APPROACH_BANK, LIMITS.bank * 0.65, smoothstep(-700, -250, along));
      // From below the beam the path stays level until it meets the slope.
      out.path = glide < -0.9 && along < -GROOVE ? 0 : -GLIDE_SLOPE;
      if (Math.abs(course) < 12) out.heading = -STRIP.angle;
    }
    return out;
  }

  protected run(): void {
    const { sim, deck } = this;
    const { body } = sim.player;
    const event = sim.deckEvent;
    switch (event?.type) {
      case 'shot':
        sim.message('CATAPULT SHOT', 'info');
        break;
      case 'airborne':
        this.objective = 'Fly the beacon circuit, left hand';
        sim.message('GOOD SHOT: CLIMB STRAIGHT AHEAD', 'good');
        break;
      case 'wire':
        this.grade = gradePass(event.wire, this.glideSum / Math.max(this.samples, 1), this.lineupSum / Math.max(this.samples, 1), event.sink);
        sim.score += this.grade.points * 1000;
        sim.message(this.grade.title, 'good');
        this.objective = 'Hold on';
        break;
      case 'bolter':
        this.goAround('BOLTER! FULL POWER, GO AROUND');
        break;
      case 'stopped':
        sim.score += Math.max(0, 1500 - this.bolters * 500);
        this.finish('won', `${this.grade!.title}  Grade ${this.grade!.mark}`);
        return;
    }
    if (body.gearDown && !deck.grounded && body.airspeed > GEAR_SPEED + 2) {
      body.gearDown = false;
      sim.message('GEAR AND HOOK UP', 'info');
    }
    this.fly();
    this.judge();
  }

  private goAround(text: string): void {
    this.bolters++;
    this.next = DOWNWIND;
    this.passed.length = DOWNWIND;
    this.objective = 'Go around: back to the downwind beacon';
    this.sim.message(text, 'bad');
  }

  private fly(): void {
    const { sim } = this;
    const gate = this.gates[this.next];
    const result = gate ? crossGate(gate, this.before, sim.player.pos) : 'none';
    this.before.copy(sim.player.pos);
    // Far outside the ring is another leg of the circuit, not a miss.
    if (result === 'none' || (result === 'miss' && sim.player.pos.distanceTo(gate.pos) > 900)) return;
    const passed = result === 'pass';
    this.passed.push(passed);
    sim.events.push({ type: 'gate', passed, index: this.next });
    if (passed) sim.score += 250;
    this.next++;
    if (this.next === this.gates.length - 2) sim.message('SLOW DOWN: GEAR AND HOOK (G)', 'info');
    if (this.next === this.gates.length) {
      this.objective = 'Follow the ball down to the 3 wire';
      if (!sim.player.body.gearDown) sim.message('GEAR AND HOOK (G)', 'bad');
    }
  }

  /** Keeps the approach picture and the deviations the grade is made of. */
  private judge(): void {
    const { deck } = this;
    const { body } = this.sim.player;
    const a = deck.approach(body.pos);
    const inbound = Math.abs(wrapAngle(headingOf(body.vel) + STRIP.angle)) < 50 * DEG;
    const final = deck.state === 'air' && inbound && a.along > -7500 && a.along < 60 && Math.abs(a.course) < 25;
    this.approach = final ? a : null;
    if (a.along < -GROOVE) {
      this.samples = this.glideSum = this.lineupSum = 0;
      this.past = false;
    } else if (final && body.gearDown && a.along < 0) {
      this.samples++;
      this.glideSum += Math.abs(a.glide);
      this.lineupSum += Math.abs(a.lineup);
    }
    // Flew over the whole strip in landing configuration without touching it.
    if (!this.past && this.samples > 0 && deck.state === 'air' && a.along > STRIP.length) {
      this.past = true;
      if (this.next === this.gates.length) this.goAround('WAVE-OFF: GO AROUND');
    }
  }
}

const STEALTH_ISLANDS: Island[] = [
  { x: -3300, z: -4300, radius: 1250, peak: 360 },
  { x: 3300, z: -6900, radius: 1350, peak: 430 },
  { x: -2700, z: -10300, radius: 1500, peak: 520 },
  { x: 4100, z: -12700, radius: 1400, peak: 470 },
  { x: 8600, z: -2600, radius: 1100, peak: 380 },
  { x: -8900, z: -7600, radius: 1300, peak: 450 },
  { x: 9300, z: -9800, radius: 900, peak: 320 },
];

/** Every defended island has a bunker, a search radar and a launcher, offset from its centre. */
const STRONGHOLDS: Record<'bunker' | 'search' | 'launcher', [number, number]>[] = [
  { bunker: [260, 420], search: [-620, -260], launcher: [520, -330] },
  { bunker: [-380, 430], search: [560, -420], launcher: [-600, -260] },
  { bunker: [420, 480], search: [-700, -240], launcher: [640, -420] },
  { bunker: [-420, 460], search: [620, -300], launcher: [-640, -360] },
];

/** Four bunkers to bomb at night, past radars that see an ordinary fighter from twice as far. */
export class StealthMission extends Mission {
  readonly info = MISSIONS.stealth;
  readonly sim: Sim;
  override readonly carrier = { x: 260, z: 3600 };
  /** True once the bunkers are gone and the way home is open. */
  leaving = false;
  private scrambled = false;
  private readonly exit = new Vector3(0, 400, 2600);

  constructor(jet: JetId) {
    super();
    const { terrain, sites } = fortify(
      STEALTH_ISLANDS,
      STRONGHOLDS.flatMap((s, i) => (['bunker', 'search', 'launcher'] as const).map((kind) => ({ kind, battery: i, island: i, at: s[kind] }))),
    );
    this.sim = new Sim({ terrain, arena: 17000, seed: 33, jet, obstacles: carrierBoxes(this.carrier) });
    this.sim.sites.push(...sites);
    this.sim.player.body.place(new Vector3(0, 620, 2400), new Vector3(0, 0, -1), 230);
    this.objective = 'Bomb the four command bunkers unseen';
    this.aim();
  }

  get bunkers(): number {
    return this.sim.sites.filter((s) => s.kind === 'bunker' && s.alive).length;
  }

  progress(): string {
    if (this.leaving) return 'EXFIL';
    return `BUNKERS ${4 - this.bunkers}/4  ${this.sim.alarm > 0 ? 'DETECTED' : 'UNSEEN'}`;
  }

  override get goal(): Vector3 | null {
    return this.leaving ? this.exit : null;
  }

  /** The nearest bunker comes first; radars and fighters are for the target key. */
  private aim(): void {
    const { player, sites } = this.sim;
    let least = Infinity;
    for (const s of sites) {
      const range = s.pos.distanceTo(player.pos);
      if (s.kind !== 'bunker' || !s.alive || range >= least) continue;
      least = range;
      player.target = s;
    }
  }

  protected run(): void {
    const { sim } = this;
    const { player } = sim;
    if (!player.target?.alive) this.aim();
    if (sim.detections > 0 && !this.scrambled) {
      this.scrambled = true;
      for (let i = 0; i < 2; i++) {
        sim.spawnEnemy('raptor', `SENTRY ${i + 1}`, 0.4, place.set(-900 + i * 1800, 1500 + i * 200, -15500), toward.copy(player.pos), 85);
      }
      sim.message('INTERCEPTORS SCRAMBLED', 'bad');
    }
    if (!this.leaving) {
      if (this.bunkers > 0) {
        if (player.bombs === 0 && sim.bombs.length === 0) this.finish('lost', 'Out of bombs');
        return;
      }
      this.leaving = true;
      this.objective = 'Get out: back over the carrier';
      sim.message('ALL BUNKERS DESTROYED: EXFIL', 'good');
    }
    if (Math.hypot(player.pos.x - this.exit.x, player.pos.z - this.exit.z) > 1500) return;
    sim.score += Math.round(player.hp * 20) + (sim.detections === 0 ? 5000 : 0);
    this.finish('won', sim.detections === 0 ? 'Ghost: nobody saw you' : 'Bunkers destroyed');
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
    case 'carrier':
      return new CarrierMission(jet);
    case 'stealth':
      return new StealthMission(jet);
  }
}
