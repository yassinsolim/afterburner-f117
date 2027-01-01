import { Vector3 } from 'three';
import { Sound } from '../audio/sound';
import { damp, DEG, headingOf, wrapAngle } from '../core/math';
import { assess, type Warnings } from '../game/warnings';
import { Hud } from '../hud/hud';
import { type Action, Input } from '../input/input';
import { loadRuns, saveRun } from '../missions/leaderboard';
import { CanyonMission, CarrierMission, createMission, type Guidance, type Mission, StealthMission } from '../missions/missions';
import { steerToward } from '../physics/autopilot';
import { neutralControls, PilotStrain, STEP } from '../physics/flight';
import { Director, PhotoOrbit } from '../render/director';
import { MissionView, Showroom, Stage } from '../render/stage';
import { $, Menu } from '../ui/menu';
import { loadSettings, saveSettings } from './settings';

type Screen = 'loading' | 'menu' | 'flying' | 'paused' | 'debrief' | 'photo';

interface Flight {
  mission: Mission;
  view: MissionView;
  director: Director;
  strain: PilotStrain;
  warnings: Warnings;
  /** Unspent time towards the next physics step. */
  rest: number;
  /** Seconds since the mission ended. */
  over: number;
}

const ahead = new Vector3();
const nose = new Vector3();
/** Longest step a slow frame may take; beyond it the game slows down instead of jumping. */
const MAX_FRAME = 0.1;

export class Game {
  private readonly settings = loadSettings();
  private readonly canvas = $<HTMLCanvasElement>('#view');
  private readonly stage = new Stage(this.canvas, this.settings.quality);
  private readonly hud = new Hud($<HTMLCanvasElement>('#hud'));
  private readonly sound = new Sound(this.settings.volume);
  private readonly showroom = new Showroom(this.stage);
  private readonly input: Input;
  private readonly menu: Menu;
  private readonly controls = neutralControls();
  private readonly triggers = { gun: false, missile: false, flares: false, bomb: false };
  private readonly guide: Guidance = { path: 0, heading: null, bank: 0, power: false };
  private readonly touch = matchMedia('(pointer: coarse)').matches;
  private screen: Screen = 'loading';
  private flight: Flight | null = null;
  private orbit = new PhotoOrbit();
  private last = 0;
  private frameTime = 1 / 60;
  private report = 0;

  constructor() {
    document.body.classList.toggle('touch', this.touch);
    this.input = new Input(this.canvas, $('#touch'), this.settings, (a) => this.act(a));
    this.menu = new Menu(this.settings, {
      jet: (id) => this.showroom.show(id),
      launch: () => this.launch(),
      volume: (v) => this.sound.setVolume(v),
    });
    this.showroom.show(this.settings.jet);

    $('#resume').addEventListener('click', () => this.resume());
    for (const b of document.querySelectorAll<HTMLElement>('[data-do]')) {
      b.addEventListener('click', () => (b.dataset.do === 'restart' ? this.launch() : this.quit()));
    }
    $('#save-photo').addEventListener('click', () => this.savePhoto());
    $('#leave-photo').addEventListener('click', () => this.act('photo'));
    this.photoControls();

    window.addEventListener('resize', () => {
      this.stage.resize();
      this.hud.resize();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.pause();
    });
    window.addEventListener('blur', () => this.pause());
    // Escape leaves pointer lock without a key event.
    document.addEventListener('pointerlockchange', () => {
      if (!document.pointerLockElement && this.settings.mouseAim) this.pause();
    });
    window.addEventListener('keydown', (e) => {
      // Already used by the flight controls, which may just have changed the screen.
      if (e.defaultPrevented) return;
      if (this.screen === 'paused' && e.code === 'Escape' && !e.repeat && !document.querySelector('dialog[open]')) this.resume();
      else if (this.screen === 'photo' && (e.code === 'KeyP' || e.code === 'Escape') && !e.repeat) this.act('photo');
    });
    window.addEventListener('beforeunload', (e) => {
      // Ctrl is the airbrake, and Ctrl+W closes the tab.
      if (this.screen === 'flying') e.preventDefault();
    });
    this.show('menu');
    requestAnimationFrame(this.frame);
  }

  private show(s: Screen): void {
    this.screen = s;
    document.body.dataset.screen = s;
    // A frame later, or the key press that got here is taken as a mission key too.
    setTimeout(() => (this.input.active = this.screen === 'flying'));
    if (s !== 'flying') {
      this.input.active = false;
      this.sound.quiet();
      if (document.pointerLockElement) document.exitPointerLock();
    }
    if (s === 'paused') $('#resume').focus();
    if (s === 'debrief') $('#debrief .primary').focus();
    if (s === 'flying') this.canvas.focus();
  }

  private launch(): void {
    this.sound.start();
    this.show('loading');
    // Two frames, so that the loading screen is on the display before the terrain is built.
    requestAnimationFrame(() => requestAnimationFrame(() => this.begin()));
  }

  private begin(): void {
    this.endFlight();
    const { settings, stage } = this;
    const best = loadRuns(localStorage)[0]?.splits ?? null;
    const mission = createMission(settings.mission, settings.jet, best);
    const view = new MissionView(stage, mission, settings.jet);
    const director = new Director(stage.camera);
    this.flight = {
      mission,
      view,
      director,
      strain: new PilotStrain(),
      warnings: assess(mission.sim, 1),
      rest: 0,
      over: 0,
    };
    this.input.reset();
    this.hud.reset();
    director.update(mission.sim, 1, 0);
    view.update(1, 0, stage.camera.position, false);
    stage.renderer.compile(view.scene, stage.camera);
    this.last = performance.now();
    this.show('flying');
    if (settings.mouseAim && !this.touch) this.input.capture(this.canvas);
  }

  private endFlight(): void {
    this.flight?.view.dispose();
    this.flight = null;
    this.hud.reset();
  }

  private quit(): void {
    this.endFlight();
    this.showroom.restore();
    this.menu.refresh();
    this.show('menu');
  }

  private pause(): void {
    if (this.screen === 'flying' && this.flight?.mission.status === 'active') this.show('paused');
  }

  private resume(): void {
    if (this.screen !== 'paused') return;
    this.show('flying');
    if (this.settings.mouseAim && !this.touch) this.input.capture(this.canvas);
  }

  private act(a: Action): void {
    const { flight } = this;
    if (!flight) return;
    if (a === 'photo' && this.screen === 'photo') {
      this.show('flying');
      return;
    }
    if (this.screen !== 'flying') return;
    switch (a) {
      case 'missile':
        this.triggers.missile = true;
        break;
      case 'flares':
        this.triggers.flares = true;
        break;
      case 'bomb':
        this.triggers.bomb = true;
        break;
      case 'gear':
        if (flight.mission instanceof CarrierMission) flight.mission.toggleGear();
        break;
      case 'target':
        flight.mission.sim.cycleTarget();
        break;
      case 'camera':
        flight.director.mode = flight.director.mode === 'chase' ? 'cockpit' : 'chase';
        break;
      case 'mouse':
        this.settings.mouseAim = !this.settings.mouseAim;
        saveSettings(this.settings);
        this.menu.syncMouse();
        if (this.settings.mouseAim) this.input.capture(this.canvas);
        else document.exitPointerLock();
        break;
      case 'photo':
        this.orbit = new PhotoOrbit();
        this.hud.clear();
        this.show('photo');
        break;
      case 'pause':
        this.pause();
        break;
    }
  }

  private photoControls(): void {
    const fingers = new Map<number, { x: number; y: number }>();
    const spread = (): number => {
      const [a, b] = [...fingers.values()];
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    this.canvas.addEventListener('pointerdown', (e) => {
      if (this.screen !== 'photo') return;
      this.canvas.setPointerCapture(e.pointerId);
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    });
    this.canvas.addEventListener('pointermove', (e) => {
      const f = fingers.get(e.pointerId);
      if (!f) return;
      const before = fingers.size === 2 ? spread() : 0;
      if (fingers.size === 1) this.orbit.drag(e.clientX - f.x, e.clientY - f.y);
      f.x = e.clientX;
      f.y = e.clientY;
      if (before > 0) this.orbit.zoom(before / Math.max(spread(), 1));
    });
    const lift = (e: PointerEvent): void => void fingers.delete(e.pointerId);
    this.canvas.addEventListener('pointerup', lift);
    this.canvas.addEventListener('pointercancel', lift);
    this.canvas.addEventListener('wheel', (e) => {
      if (this.screen === 'photo') this.orbit.zoom(Math.exp(e.deltaY * 0.001));
    }, { passive: true });
  }

  private savePhoto(): void {
    const { flight } = this;
    if (!flight) return;
    // The drawing buffer is only readable in the task that drew it.
    this.stage.render(flight.view.scene, null, null);
    this.canvas.toBlob((blob) => {
      if (!blob) return;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `afterburner-${flight.mission.info.id}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }, 'image/png');
  }

  private readonly frame = (now: number): void => {
    requestAnimationFrame(this.frame);
    const real = Math.max(0, (now - this.last) / 1000);
    this.last = now;
    const dt = Math.min(real, MAX_FRAME);
    this.frameTime = damp(this.frameTime, real, 2, dt);
    if (this.screen === 'loading') return;
    this.stage.adapt(real);
    const { flight, stage } = this;
    if (!flight) {
      this.showroom.update(dt);
      stage.render(this.showroom.scene, null, null);
      return;
    }
    if (this.screen === 'flying') this.fly(flight, dt);
    else if (this.screen === 'photo') {
      const { sim } = flight.mission;
      this.orbit.apply(stage.camera, flight.director.pos, (x, z) => sim.ground(x, z));
      flight.view.update(flight.rest / STEP, 0, stage.camera.position, false);
    }
    const inside = flight.director.mode === 'cockpit' && flight.mission.sim.player.alive && this.screen !== 'photo';
    const { cockpit } = flight.view;
    if (inside) {
      cockpit.camera.fov = stage.camera.fov + 4;
      cockpit.camera.aspect = stage.camera.aspect;
      cockpit.camera.updateProjectionMatrix();
    }
    stage.render(flight.view.scene, inside ? cockpit.scene : null, inside ? cockpit.camera : null);
  };

  private fly(flight: Flight, frame: number): void {
    const { mission, view, director, strain } = flight;
    const { sim } = mission;
    const { player } = sim;
    const canyon = mission instanceof CanyonMission;
    let dt = frame;
    if (mission.status !== 'active') {
      // The picture runs out in slow motion before the debrief.
      flight.over += frame;
      dt *= Math.max(0.12, 1 - flight.over * 0.6);
      if (flight.over > 1.9) {
        this.finish(flight);
        return;
      }
    }

    this.input.sample(player.body, this.stage.camera.quaternion, frame);
    const { triggers, controls } = this;
    flight.rest += dt;
    while (flight.rest >= STEP) {
      flight.rest -= STEP;
      triggers.gun = this.input.gun && mission.status === 'active';
      if (mission.status === 'active') {
        const landing = mission instanceof CarrierMission && player.body.gearDown;
        this.input.resolve(player.body, controls, landing ? mission.guidance(this.guide) : null);
      } else {
        // Hands off: climb away.
        player.body.forward(ahead).setY(0).normalize().y = 0.35;
        controls.cobra = false;
        steerToward(player.body, ahead, controls);
      }
      sim.step(controls, triggers);
      triggers.missile = triggers.flares = triggers.bomb = false;
      mission.update();
      strain.step(player.alive ? player.body.g : 1, STEP);
    }

    flight.warnings = assess(sim, canyon ? 0.8 : 3.2);
    const alpha = flight.rest / STEP;
    for (const e of sim.events) {
      this.sound.event(e, sim);
      if (e.type === 'damage') director.hit(0.3 + e.amount / 40);
      else if (e.type === 'explosion') director.hit(Math.max(0, 1 - e.pos.distanceTo(player.pos) / 400) * e.size);
    }
    view.handle(sim.events);
    this.hud.handle(sim.events, mission);
    sim.events.length = 0;

    director.update(sim, alpha, dt);
    const { camera } = this.stage;
    const cockpit = director.mode === 'cockpit';
    view.update(alpha, dt, camera.position, cockpit && player.alive);
    this.hud.draw({
      mission,
      camera,
      view: director.mode,
      strain,
      warnings: flight.warnings,
      aim: this.input.aim,
      touch: this.touch,
      dt,
    });
    this.sound.update(player, player.lock.state, player.target !== null, flight.warnings, cockpit);
    this.report -= frame;
    if (this.report <= 0) this.publish(flight);
  }

  /** Flight data as attributes on the HUD, a few times a second: the drawing itself cannot be read. */
  private publish(flight: Flight): void {
    this.report = 0.1;
    const { mission, director } = flight;
    const { sim } = mission;
    const { player } = sim;
    const b = player.body;
    const goal = mission.goal ?? player.target?.pos;
    const data: Record<string, string> = {
      speed: b.airspeed.toFixed(1),
      altitude: b.pos.y.toFixed(1),
      mach: b.mach.toFixed(3),
      g: b.g.toFixed(2),
      burner: b.burner.toFixed(2),
      hull: player.hp.toFixed(0),
      score: String(sim.score),
      kills: String(sim.kills),
      rounds: String(player.rounds),
      missiles: String(player.missiles),
      flares: String(player.flares),
      bombs: String(player.bombs),
      cobra: String(b.cobra),
      aoa: (b.aoa / DEG).toFixed(1),
      alarm: sim.alarm.toFixed(1),
      detections: String(sim.detections),
      lock: player.lock.state,
      target: player.target?.callsign ?? '',
      view: director.mode,
      progress: mission.progress(),
      fps: (1 / this.frameTime).toFixed(1),
      resolution: this.stage.resolution.toFixed(2),
      range: '',
      turn: '',
      climb: '',
      heading: (headingOf(b.forward(nose)) / DEG).toFixed(1),
      bank: (b.bank / DEG).toFixed(1),
      path: (Math.asin(b.vel.y / Math.max(b.airspeed, 1)) / DEG).toFixed(1),
      sight: '',
    };
    if (sim.sites.length > 0) {
      const sight = sim.bombSight(ahead);
      if (sight) data.sight = sight.site?.callsign ?? 'GROUND';
    }
    if (mission instanceof CarrierMission) {
      const a = mission.approach;
      Object.assign(data, {
        deck: mission.deck.state,
        gear: b.gear.toFixed(2),
        wire: String(mission.deck.wire),
        bolters: String(mission.bolters),
        glide: a ? a.glide.toFixed(2) : '',
        lineup: a ? a.lineup.toFixed(1) : '',
          along: a ? a.along.toFixed(0) : '',
      });
    }
    if (goal) {
      data.range = goal.distanceTo(b.pos).toFixed(0);
      // Turn and climb from the present heading to the target, or to the course two seconds ahead.
      if (mission instanceof CanyonMission) mission.along(b.airspeed * 2, ahead);
      else ahead.copy(goal);
      ahead.sub(b.pos);
      data.turn = (wrapAngle(headingOf(ahead) - headingOf(b.forward(nose))) / DEG).toFixed(1);
      data.climb = ((Math.atan2(ahead.y, Math.hypot(ahead.x, ahead.z)) - b.pitchAngle) / DEG).toFixed(1);
    }
    Object.assign(this.hud.canvas.dataset, data);
  }

  private finish(flight: Flight): void {
    const { mission } = flight;
    const { sim } = mission;
    const won = mission.status === 'won';
    const rows: [string, string][] = [['Score', String(sim.score)]];
    if (mission instanceof CanyonMission) {
      rows.push(['Gates', `${mission.passed.filter(Boolean).length} of ${mission.gates.length}`]);
      if (won) {
        const place = saveRun(localStorage, {
          jet: this.settings.jet,
          time: mission.time,
          splits: mission.splits,
          date: new Date().toISOString(),
        });
        rows.push(['Time', `${mission.time.toFixed(2)} s`], ['Penalties', `${mission.penalty} s`]);
        if (place !== null) rows.push(['Leaderboard', place === 1 ? 'New best' : `Place ${place}`]);
      }
    } else if (mission instanceof CarrierMission) {
      rows.push(['Beacons', `${mission.passed.filter(Boolean).length} of ${mission.gates.length}`], ['Bolters', String(mission.bolters)]);
      if (mission.grade) rows.push(['Landing', mission.grade.title], ['LSO grade', mission.grade.mark]);
    } else {
      if (mission instanceof StealthMission) {
        rows.push(['Bunkers', `${4 - mission.bunkers} of 4`], ['Times detected', String(sim.detections)]);
      }
      rows.push(['Kills', String(sim.kills)], ['Gun accuracy', `${Math.round(sim.accuracy * 100)}%`]);
      rows.push(['Flight time', `${Math.floor(sim.time / 60)}:${String(Math.floor(sim.time % 60)).padStart(2, '0')}`]);
    }
    this.menu.debrief(won, mission.reason, rows);
    this.hud.clear();
    this.show('debrief');
  }
}
