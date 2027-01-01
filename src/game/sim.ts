import { Vector3 } from 'three';
import { HumanFactors, type Persona, recruit } from '../ai/human';
import { type AiState, Pilot, type PilotWorld } from '../ai/pilot';
import { JETS, type JetId, type JetSpec } from '../aircraft/specs';
import type { DeckEvent, FlightDeck } from '../carrier/deck';
import { angleBetween, clamp, type Random, seeded } from '../core/math';
import { type Controls, FlightBody, neutralControls, STEP } from '../physics/flight';
import { blastDamage, Bomb, GLIDE_BOMB, impactPoint, releaseVelocity } from '../weapons/bomb';
import {
  detectionRange,
  type Flare,
  leadPoint,
  SeekerLock,
  type SeekerSpec,
  SIDEWINDER,
} from '../weapons/guidance';
import {
  ENEMY_MISSILE,
  FOX2,
  type HeatSource,
  Missile,
  type MissileSpec,
  SAM,
  segmentDistance,
  stepFlare,
  VULCAN,
} from '../weapons/missile';
import { ALARM, EXPOSURE, inBeam, radarRange, SWEEP } from '../weapons/radar';
import { lineOfSight, surface, type Terrain } from '../world/terrain';

export type Team = 'player' | 'enemy';

const RELOAD = 3;
const FLARES_PER_SALVO = 4;
const MISSILE_DAMAGE = { player: 95, enemy: 21 };
/** Fighters that may shoot at the player at one time; the rest keep their distance. */
const ATTACKERS = 2;
/** Least time between two missiles at the player, from anyone. */
const LAUNCH_GAP = 7;
const SAM_SEEKER: SeekerSpec = { cone: Math.PI, range: 7200, time: 2.6 };
/** Below this height over the ground a SAM radar loses an aircraft in the clutter. */
export const CLUTTER = 55;

export type SimEvent =
  | { type: 'gun'; by: Craft }
  | { type: 'launch'; missile: Missile; by: Craft | Site }
  | { type: 'flares'; pos: Vector3 }
  | { type: 'explosion'; pos: Vector3; size: number; water: boolean }
  | { type: 'spark'; pos: Vector3 }
  | { type: 'kill'; target: Target; by: Team | null }
  | { type: 'damage'; amount: number }
  | { type: 'spoofed'; missile: Missile }
  | { type: 'noLock' }
  | { type: 'gate'; passed: boolean; index: number }
  | { type: 'bomb'; pos: Vector3 }
  | { type: 'alarm' }
  | { type: 'deck'; event: DeckEvent }
  | { type: 'message'; text: string; tone: 'info' | 'good' | 'bad' };

export class Craft implements HeatSource {
  readonly body: FlightBody;
  alive = true;
  hp: number;
  readonly maxHp: number;
  missiles: number;
  flares: number;
  rounds: number;
  bombs: number;
  target: Target | null = null;
  readonly lock: SeekerLock;
  /** Reload time left on each rail. */
  readonly rails = [0, 0];
  gunTimer = 0;
  launchTimer = 0;
  controls: Controls = neutralControls();
  firing = false;
  signature: number;
  ace = false;
  /** Set on the frame the wreck hits something or burns out. */
  wreckTimer = 0;

  constructor(
    readonly spec: JetSpec,
    readonly team: Team,
    readonly callsign: string,
    readonly pilot: Pilot | null,
    seeker: SeekerSpec = SIDEWINDER,
  ) {
    this.body = new FlightBody(spec.frame);
    this.hp = this.maxHp = spec.hull;
    this.missiles = spec.missiles;
    this.flares = spec.flares;
    this.rounds = spec.rounds;
    this.bombs = spec.bombs;
    this.signature = spec.signature;
    this.lock = new SeekerLock(seeker);
  }

  get pos(): Vector3 {
    return this.body.pos;
  }

  get vel(): Vector3 {
    return this.body.vel;
  }

  get heat(): number {
    return this.body.burner;
  }

  forward(out: Vector3): Vector3 {
    return this.body.forward(out);
  }
}

/** `radar` guides the launchers of its battery; `search` sweeps the sky and raises the alarm. */
export type SiteKind = 'radar' | 'launcher' | 'search' | 'bunker';

const SITE: Record<SiteKind, { hp: number; callsign: string; score: number }> = {
  radar: { hp: 90, callsign: 'RADAR', score: 800 },
  launcher: { hp: 70, callsign: 'SAM', score: 800 },
  search: { hp: 90, callsign: 'SEARCH RADAR', score: 800 },
  bunker: { hp: 240, callsign: 'BUNKER', score: 2500 },
};

export class Site implements HeatSource {
  readonly vel = new Vector3();
  readonly signature = 1;
  readonly heat = 2;
  alive = true;
  hp: number;
  readonly maxHp: number;
  readonly lock = new SeekerLock(SAM_SEEKER);
  cooldown: number;
  /** Compass angle of a search radar's beam. */
  azimuth: number;
  readonly callsign: string;
  ace = false;

  constructor(
    readonly kind: SiteKind,
    readonly battery: number,
    readonly pos: Vector3,
  ) {
    this.hp = this.maxHp = SITE[kind].hp;
    this.cooldown = 4 + battery * 1.5;
    this.callsign = SITE[kind].callsign + (kind === 'bunker' ? ` ${battery + 1}` : '');
    this.azimuth = battery * 1.7;
  }
}

export type Target = Craft | Site;

export interface Bullet {
  readonly pos: Vector3;
  readonly vel: Vector3;
  life: number;
  team: Team;
  damage: number;
}

/** Axis-aligned solid, for the carrier. */
export interface Box {
  min: Vector3;
  max: Vector3;
}

export interface Triggers {
  gun: boolean;
  missile: boolean;
  flares: boolean;
  bomb: boolean;
}

export interface SimOptions {
  terrain: Terrain;
  arena: number;
  seed: number;
  jet: JetId;
  obstacles?: Box[];
  /** Ship the player can take off from and land on. */
  deck?: FlightDeck;
}

const nose = new Vector3();
const spot = new Vector3();
const shot = new Vector3();
const lead = new Vector3();
const before = new Vector3();
const impact = new Vector3();

export interface BombSight {
  /** Seconds the bomb would fall. */
  time: number;
  /** Site that the bomb would steer to, or null. */
  site: Site | null;
}

/** Everything that flies, shoots and explodes. No rendering, so missions run in tests. */
export class Sim implements PilotWorld {
  readonly terrain: Terrain;
  readonly arena: number;
  readonly obstacles: Box[];
  readonly rand: Random;
  readonly deck: FlightDeck | null;
  readonly player: Craft;
  readonly enemies: Craft[] = [];
  readonly sites: Site[] = [];
  readonly missiles: Missile[] = [];
  readonly bullets: Bullet[] = [];
  readonly flares: Flare[] = [];
  readonly bombs: Bomb[] = [];
  readonly events: SimEvent[] = [];
  time = 0;
  score = 0;
  kills = 0;
  shots = 0;
  bombHits = 0;
  /** What the deck did to the player in the last step. */
  deckEvent: DeckEvent | null = null;
  /** Time in a search radar's beam, and seconds left of the alarm it raised. */
  exposure = 0;
  alarm = 0;
  detections = 0;
  hits = 0;
  /** How far enemy seekers have got in locking the player, 0..1. */
  spike = 0;
  /** Nearest missile that is after the player. */
  threat: Missile | null = null;
  private readonly spare: Bullet[] = [];
  private launchGap = 0;
  private bombTimer = 0;

  constructor(o: SimOptions) {
    this.terrain = o.terrain;
    this.arena = o.arena;
    this.obstacles = o.obstacles ?? [];
    this.deck = o.deck ?? null;
    this.rand = seeded(o.seed);
    this.player = new Craft(JETS[o.jet], 'player', 'YOU', null);
  }

  ground(x: number, z: number): number {
    return surface(this.terrain, x, z);
  }

  message(text: string, tone: 'info' | 'good' | 'bad' = 'info'): void {
    this.events.push({ type: 'message', text, tone });
  }

  spawnEnemy(jet: JetId, callsign: string, skill: number, pos: Vector3, toward: Vector3, hp: number, ace: Persona | null = null): Craft {
    const base = JETS[jet];
    // Recruits pull less and roll slower than the airframe allows.
    const frame = {
      ...base.frame,
      gLimit: base.frame.gLimit * (0.62 + 0.36 * skill),
      rollRate: base.frame.rollRate * (0.6 + 0.4 * skill),
      burnerThrust: base.frame.burnerThrust * (0.72 + 0.22 * skill),
      cobraAngle: 0,
    };
    const craft = new Craft(
      { ...base, frame, hull: hp, signature: 1, missiles: 4 + Math.round(skill * 6), flares: FLARES_PER_SALVO * Math.round(skill * 7), rounds: 9999 },
      'enemy',
      callsign,
      new Pilot(skill, this.rand, new HumanFactors(ace ?? recruit(skill, this.rand), this.rand)),
      { cone: 0.35, range: 4200, time: 3.1 - 1.5 * skill },
    );
    craft.ace = ace !== null;
    craft.launchTimer = 5 + this.rand() * 6;
    spot.subVectors(toward, pos).setY(0);
    craft.body.place(pos, spot, 230);
    craft.target = this.player;
    this.enemies.push(craft);
    return craft;
  }

  /** Everything the player can shoot at. */
  *targets(): Generator<Target> {
    for (const e of this.enemies) if (e.alive) yield e;
    for (const s of this.sites) if (s.alive) yield s;
  }

  /** Selects the next target, ordered by angle from the nose. */
  cycleTarget(): void {
    const p = this.player;
    p.forward(nose);
    const list = [...this.targets()]
      .map((t) => ({ t, angle: angleBetween(spot.subVectors(t.pos, p.pos), nose) }))
      .sort((a, b) => a.angle - b.angle);
    if (list.length === 0) return;
    const at = list.findIndex((e) => e.t === p.target);
    // From a target off to the side, go to the one ahead first.
    const next = at <= 0 ? list[at === 0 && list.length > 1 ? 1 : 0] : at === list.length - 1 ? list[0] : list[at + 1];
    p.target = next.t;
  }

  private autoTarget(): void {
    const p = this.player;
    if (p.target?.alive) return;
    p.forward(nose);
    let best: Target | null = null;
    let least = Infinity;
    for (const t of this.targets()) {
      spot.subVectors(t.pos, p.pos);
      const cost = spot.length() * (1 + angleBetween(spot, nose) * 1.5);
      if (cost < least) {
        least = cost;
        best = t;
      }
    }
    p.target = best;
  }

  step(controls: Controls, triggers: Triggers): void {
    const dt = STEP;
    this.time += dt;
    this.threat = null;
    let nearest = Infinity;
    for (const m of this.missiles) {
      const time = m.target === this.player ? m.timeToTarget() : Infinity;
      if (time < nearest) {
        nearest = time;
        this.threat = m;
      }
    }

    const p = this.player;
    if (p.alive) {
      this.autoTarget();
      p.controls = controls;
      p.firing = triggers.gun;
      if (triggers.missile) this.fireMissile(p, FOX2);
      if (triggers.flares) this.dropFlares(p);
      if (triggers.bomb) this.dropBomb(p);
    }
    this.launchGap -= dt;
    for (const e of this.enemies) if (e.alive) this.runPilot(e, p.alive ? p.body : null, dt);

    this.stepCraft(p, dt);
    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const e = this.enemies[i];
      this.stepCraft(e, dt);
      if (!e.alive && e.wreckTimer <= 0) this.enemies.splice(i, 1);
    }
    this.stepSites(dt);
    this.stepSearch(dt);
    this.stepBombs(dt);
    this.stepBullets(dt);
    this.stepMissiles(dt);
    for (let i = this.flares.length - 1; i >= 0; i--) if (!stepFlare(this.flares[i], dt)) this.flares.splice(i, 1);

    this.spike = 0;
    for (const e of this.enemies) if (e.alive) this.spike = Math.max(this.spike, e.lock.progress);
    for (const s of this.sites) if (s.alive) this.spike = Math.max(this.spike, s.lock.progress);
  }

  private runPilot(c: Craft, foe: FlightBody | null, dt: number): void {
    const pilot = c.pilot;
    if (!pilot) return;
    let missileTime = Infinity;
    let from: Missile | null = null;
    for (const m of this.missiles) {
      const time = m.target === c ? m.timeToTarget() : Infinity;
      if (time < missileTime) {
        missileTime = time;
        from = m;
      }
    }
    pilot.update(c.body, foe, missileTime, from?.pos ?? null, this, dt, this.mayAttack(c));
    c.controls = pilot.controls;
    c.firing = pilot.trigger;
    if (pilot.wantFlares) this.dropFlares(c);
    if (pilot.wantMissile && c.launchTimer <= 0 && c.lock.state === 'LOCKED') {
      if (this.launchGap <= 0 && this.fireMissile(c, ENEMY_MISSILE)) {
        c.launchTimer = 17 - 6 * pilot.skill + this.rand() * 4;
        this.launchGap = LAUNCH_GAP;
      }
    }
  }

  /** True for the fighters closest to the player. */
  private mayAttack(c: Craft): boolean {
    const own = c.pos.distanceToSquared(this.player.pos);
    let closer = 0;
    for (const e of this.enemies) if (e !== c && e.alive && e.pos.distanceToSquared(this.player.pos) < own) closer++;
    return closer < ATTACKERS;
  }

  private stepCraft(c: Craft, dt: number): void {
    const b = c.body;
    if (!c.alive) {
      if (c.wreckTimer <= 0) return;
      // A dead aircraft tumbles down on fire.
      c.wreckTimer -= dt;
      b.step({ pitch: -0.2, roll: 0.9, yaw: 0.4, throttle: 0, burner: false, brake: true, cobra: false }, dt);
      if (c.wreckTimer <= 0 || b.pos.y <= this.ground(b.pos.x, b.pos.z)) {
        c.wreckTimer = 0;
        this.explode(b.pos, 1.4);
      }
      return;
    }
    const deck = c === this.player ? this.deck : null;
    deck?.assist(b, c.controls, dt);
    b.step(c.controls, dt);
    if (deck) {
      const event = (this.deckEvent = deck.step(b, c.controls, dt));
      if (event) this.events.push({ type: 'deck', event });
      if (event?.type === 'crash') {
        c.hp = 0;
        this.destroy(c, null, true);
        return;
      }
    }
    c.forward(nose);
    // A seeker finds nothing to hold on to in a concrete bunker.
    c.lock.update(b.pos, nose, c.target instanceof Site && c.target.kind === 'bunker' ? null : c.target, dt);
    c.gunTimer -= dt;
    c.launchTimer -= dt;
    for (let i = 0; i < c.rails.length; i++) c.rails[i] = Math.max(0, c.rails[i] - dt);

    if (c.firing && c.rounds > 0 && c.gunTimer <= 0) {
      c.gunTimer = VULCAN.interval;
      c.rounds--;
      this.shoot(c);
    }

    const floor = this.ground(b.pos.x, b.pos.z);
    if (b.pos.y < floor + 1.8 || this.insideObstacle(b.pos)) {
      b.pos.y = Math.max(b.pos.y, floor + 0.5);
      c.hp = 0;
      this.destroy(c, null, true);
      return;
    }
    if (c.team === 'enemy' && this.player.alive && b.pos.distanceToSquared(this.player.pos) < 81) {
      this.hurt(c, 1000, 'player');
      this.hurt(this.player, 60, 'enemy');
    }
  }

  private insideObstacle(p: Vector3): boolean {
    return this.obstacles.some(
      (o) => p.x > o.min.x && p.x < o.max.x && p.y > o.min.y && p.y < o.max.y && p.z > o.min.z && p.z < o.max.z,
    );
  }

  private shoot(c: Craft): void {
    const b = c.body;
    const spread = VULCAN.spread * (c.team === 'enemy' ? 2.6 : 1);
    shot
      .set((this.rand() - 0.5) * 2 * spread, (this.rand() - 0.5) * 2 * spread, -1)
      .applyQuaternion(b.quat)
      .normalize();
    const bullet = this.spare.pop() ?? { pos: new Vector3(), vel: new Vector3(), life: 0, team: c.team, damage: 0 };
    bullet.pos.fromArray(c.spec.gun).applyQuaternion(b.quat).add(b.pos);
    bullet.vel.copy(b.vel).addScaledVector(shot, VULCAN.muzzle);
    bullet.life = VULCAN.life;
    bullet.team = c.team;
    bullet.damage = c.team === 'player' ? VULCAN.damage : 0.8;
    this.bullets.push(bullet);
    if (c.team === 'player') this.shots++;
    this.events.push({ type: 'gun', by: c });
  }

  private stepBullets(dt: number): void {
    for (let i = this.bullets.length - 1; i >= 0; i--) {
      const b = this.bullets[i];
      b.life -= dt;
      b.vel.y -= 9.8 * dt;
      before.copy(b.pos);
      b.pos.addScaledVector(b.vel, dt);
      let done = b.life <= 0;
      if (!done && b.team === 'player') {
        for (const t of this.targets()) {
          // Generous hit radius: the sight is honest, the aim of a keyboard is not.
          if (segmentDistance(before, b.pos, t.pos) < (t instanceof Site ? 13 : 9.5)) {
            this.hits++;
            this.hurt(t, b.damage, 'player');
            done = true;
            break;
          }
        }
      } else if (!done && this.player.alive && segmentDistance(before, b.pos, this.player.pos) < 6.5) {
        this.hurt(this.player, b.damage, 'enemy');
        done = true;
      }
      if (done) {
        if (b.life > 0) this.events.push({ type: 'spark', pos: b.pos.clone() });
      } else if (b.pos.y < this.ground(b.pos.x, b.pos.z)) {
        this.events.push({ type: 'spark', pos: b.pos.clone() });
        done = true;
      }
      if (done) {
        this.bullets[i] = this.bullets[this.bullets.length - 1];
        this.bullets.pop();
        this.spare.push(b);
      }
    }
  }

  private fireMissile(c: Craft, spec: MissileSpec): boolean {
    const rail = c.rails.findIndex((r) => r <= 0);
    if (c.missiles <= 0 || rail < 0) return false;
    if (c.lock.state !== 'LOCKED' || !c.target) {
      if (c.team === 'player') this.events.push({ type: 'noLock' });
      return false;
    }
    c.missiles--;
    c.rails[rail] = RELOAD;
    shot.fromArray(c.spec.rails[rail]).applyQuaternion(c.body.quat).add(c.pos);
    c.forward(nose);
    spot.copy(c.vel).addScaledVector(nose, 40);
    const m = new Missile(spec, shot, spot, c.target);
    this.missiles.push(m);
    this.events.push({ type: 'launch', missile: m, by: c });
    return true;
  }

  private dropFlares(c: Craft): boolean {
    if (c.flares <= 0) return false;
    c.flares = Math.max(0, c.flares - FLARES_PER_SALVO);
    for (let i = 0; i < FLARES_PER_SALVO; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      shot.set(side * (14 + i * 6), -16 - i * 4, 22 + i * 7).applyQuaternion(c.body.quat);
      this.flares.push({
        pos: new Vector3(side * 0.8, -0.6, 4).applyQuaternion(c.body.quat).add(c.pos),
        vel: c.vel.clone().add(shot),
        age: i * 0.05,
        heat: 2.2 + this.rand() * 1.3,
      });
    }
    this.events.push({ type: 'flares', pos: c.pos.clone() });
    return true;
  }

  private stepMissiles(dt: number): void {
    for (let i = this.missiles.length - 1; i >= 0; i--) {
      const m = this.missiles[i];
      const wasSpoofed = m.spoofed;
      const target = m.target;
      let result = m.step(this.flares, dt);
      if (!wasSpoofed && m.spoofed && target === this.player) this.events.push({ type: 'spoofed', missile: m });
      // Next to its own target a ground burst still counts; anywhere else it is wasted.
      if (result === 'fly' && m.pos.y < this.ground(m.pos.x, m.pos.z)) {
        m.pos.y = this.ground(m.pos.x, m.pos.z);
        result = target && !m.decoy && target.pos.distanceTo(m.pos) < 30 ? 'hit' : 'flare';
      }
      if (result === 'fly') continue;
      this.missiles.splice(i, 1);
      if (result === 'spent') continue;
      this.explode(m.pos, 1);
      if (result === 'hit' && (target instanceof Craft || target instanceof Site)) {
        if (target === this.player) this.hurt(target, MISSILE_DAMAGE.enemy, 'enemy');
        else this.hurt(target, MISSILE_DAMAGE.player, 'player');
      }
    }
  }

  private stepSites(dt: number): void {
    const p = this.player;
    const searched = this.sites.some((s) => s.kind === 'search');
    for (const s of this.sites) {
      if (!s.alive || s.kind !== 'launcher') continue;
      s.cooldown -= dt;
      const radar = this.sites.some((r) => r.alive && r.kind === 'radar' && r.battery === s.battery);
      // Without its radar a launcher only has the sight on its own mount.
      const cued = searched ? (this.alarm > 0 ? 1 : 0) : radar ? 1 : 0.35;
      const range = detectionRange(SAM_SEEKER, p.signature) * cued;
      const visible =
        p.alive &&
        s.pos.distanceTo(p.pos) < range &&
        p.pos.y - this.ground(p.pos.x, p.pos.z) > CLUTTER &&
        lineOfSight(this.terrain, spot.copy(s.pos).setY(s.pos.y + 14), p.pos);
      s.lock.update(s.pos, nose.subVectors(p.pos, s.pos), visible ? p : null, dt);
      if (s.lock.state !== 'LOCKED' || s.cooldown > 0) continue;
      if (this.launchGap > 0) continue;
      this.launchGap = LAUNCH_GAP;
      s.cooldown = 8 + this.rand() * 4;
      s.lock.reset();
      shot.copy(s.pos).setY(s.pos.y + 8);
      spot.subVectors(p.pos, s.pos).normalize();
      spot.y = Math.max(spot.y, 0.5);
      const m = new Missile(SAM, shot, spot.normalize().multiplyScalar(90), p);
      this.missiles.push(m);
      this.events.push({ type: 'launch', missile: m, by: s });
    }
  }

  /** Turns the search radars and raises the alarm when one has held the player long enough. */
  private stepSearch(dt: number): void {
    const p = this.player;
    const range = radarRange(p.spec);
    let seen = false;
    for (const s of this.sites) {
      if (!s.alive || s.kind !== 'search') continue;
      s.azimuth += SWEEP.rate * dt;
      seen ||=
        p.alive &&
        inBeam(s.pos, s.azimuth, range, p.pos) &&
        p.pos.y - this.ground(p.pos.x, p.pos.z) > CLUTTER &&
        lineOfSight(this.terrain, spot.copy(s.pos).setY(s.pos.y + 14), p.pos);
    }
    this.exposure = clamp(this.exposure + (seen ? dt : -0.3 * dt), 0, EXPOSURE);
    this.alarm = Math.max(0, this.alarm - dt);
    if (!seen || this.exposure < EXPOSURE) return;
    if (this.alarm === 0) {
      this.detections++;
      this.events.push({ type: 'alarm' });
    }
    this.alarm = ALARM;
  }

  /** Where a bomb dropped now would hit, or null when that is out of reach. */
  bombSight(out: Vector3): BombSight | null {
    const { body } = this.player;
    const time = impactPoint(body.pos, releaseVelocity(body.vel, body.up(nose), shot), this.terrain, out);
    if (time < 0) return null;
    let site: Site | null = null;
    let least = GLIDE_BOMB.capture;
    for (const s of this.sites) {
      const miss = Math.hypot(s.pos.x - out.x, s.pos.z - out.z);
      if (!s.alive || miss > least) continue;
      least = miss;
      site = s;
    }
    return { time, site };
  }

  private dropBomb(c: Craft): void {
    if (this.bombTimer > 0 || this.deck?.grounded) return;
    const sight = c.bombs > 0 ? this.bombSight(impact) : null;
    if (!sight) {
      this.events.push({ type: 'noLock' });
      return;
    }
    c.bombs--;
    this.bombTimer = 0.4;
    const aim = (sight.site ? spot.copy(sight.site.pos).setY(this.ground(sight.site.pos.x, sight.site.pos.z)) : impact).clone();
    const b = c.body;
    const bomb = new Bomb(b.pos.clone(), releaseVelocity(b.vel, b.up(nose), new Vector3()), aim);
    this.bombs.push(bomb);
    this.events.push({ type: 'bomb', pos: bomb.pos.clone() });
  }

  private stepBombs(dt: number): void {
    this.bombTimer -= dt;
    for (let i = this.bombs.length - 1; i >= 0; i--) {
      const b = this.bombs[i];
      b.step(dt);
      const floor = this.ground(b.pos.x, b.pos.z);
      if (b.pos.y > floor) continue;
      b.pos.y = floor;
      this.bombs.splice(i, 1);
      this.explode(b.pos, 2.6);
      let hit = false;
      for (const s of this.sites) {
        const damage = s.alive ? blastDamage(s.pos.distanceTo(b.pos)) : 0;
        if (damage <= 0) continue;
        hit = true;
        this.hurt(s, damage, 'player', true);
      }
      if (hit) this.bombHits++;
    }
  }

  private explode(pos: Vector3, size: number): void {
    const water = pos.y < 12 && this.terrain.height(pos.x, pos.z) < 0;
    this.events.push({ type: 'explosion', pos: pos.clone(), size, water });
  }

  private hurt(t: Target, amount: number, by: Team, bomb = false): void {
    if (!t.alive) return;
    // Hardened: only a bomb gets through.
    if (t instanceof Site && t.kind === 'bunker' && !bomb) return;
    t.hp -= amount;
    if (t === this.player) this.events.push({ type: 'damage', amount });
    if (t.hp <= 0) this.destroy(t, by, false);
  }

  private destroy(t: Target, by: Team | null, impact: boolean): void {
    t.alive = false;
    t.hp = 0;
    this.explode(t.pos, t instanceof Site ? 2.2 : impact ? 2 : 1.5);
    if (t instanceof Craft && !impact) t.wreckTimer = t === this.player ? 2.5 : 3 + this.rand() * 4;
    this.events.push({ type: 'kill', target: t, by });
    if (t !== this.player) {
      // An enemy that flies into the sea while being chased still counts.
      this.kills++;
      this.score += t instanceof Site ? SITE[t.kind].score : t.ace ? 5000 : 1000;
    }
  }

  /** Point to put the nose on to hit the player's target with the cannon, or null. */
  gunSolution(out: Vector3): { time: number; range: number } | null {
    const p = this.player;
    const t = p.target;
    if (!t?.alive) return null;
    const time = leadPoint(p.pos, p.vel, t.pos, t.vel, VULCAN.muzzle, lead);
    const range = p.pos.distanceTo(t.pos);
    if (time < 0 || time > VULCAN.life || range > 2200) return null;
    out.copy(lead);
    return { time, range };
  }

  /** After a wave or a battery: repairs the aircraft and loads part of the weapons. */
  resupply(): void {
    const p = this.player;
    p.hp = p.maxHp;
    p.missiles = Math.min(p.spec.missiles, p.missiles + 8);
    p.flares = Math.min(p.spec.flares, p.flares + 16);
    p.rounds = Math.min(p.spec.rounds, p.rounds + 300);
    p.bombs = Math.min(p.spec.bombs, p.bombs + 2);
  }

  get accuracy(): number {
    return this.shots === 0 ? 0 : clamp(this.hits / this.shots, 0, 1);
  }

  enemyStates(): AiState[] {
    return this.enemies.filter((e) => e.alive && e.pilot).map((e) => e.pilot!.state);
  }
}
