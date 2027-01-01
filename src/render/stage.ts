import {
  ACESFilmicToneMapping,
  AdditiveBlending,
  BoxGeometry,
  Color,
  DirectionalLight,
  Group,
  HalfFloatType,
  HemisphereLight,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  PMREMGenerator,
  Quaternion,
  Scene,
  TetrahedronGeometry,
  Vector2,
  Vector3,
  WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { missileGeometry } from '../aircraft/models';
import type { JetId } from '../aircraft/specs';
import { JetView, type Livery } from '../aircraft/view';
import { clamp, lerp, smoothstep } from '../core/math';
import { Craft, type Sim, type SimEvent } from '../game/sim';
import { CARRIER, CATAPULT, type CarrierPlace, type FlightDeck, GEAR_HEIGHT, HOOK } from '../carrier/deck';
import { CanyonMission, CarrierMission, type Mission, MISSIONS, type SkyId } from '../missions/missions';
import { neutralControls } from '../physics/flight';
import { flareIntensity } from '../weapons/guidance';
import { radarRange } from '../weapons/radar';
import type { Missile } from '../weapons/missile';
import { Archipelago, Canyon, scatterIslands } from '../world/terrain';
import { CarrierView } from '../world/carrierView';
import { GateView } from '../world/gatesView';
import { Ocean } from '../world/ocean';
import { Clouds, createSkyDome } from '../world/sky';
import { SiteView } from '../world/structures';
import { createTerrainMesh } from '../world/terrainMesh';
import { atmosphere, setSky, withAtmosphere } from './atmosphere';
import { createCockpit, type Cockpit } from './cockpit';
import { Particles, Ribbon } from './effects';

export type Quality = 'high' | 'medium' | 'low';

interface QualitySettings {
  pixelRatio: number;
  samples: number;
  bloom: boolean;
  shadows: boolean;
  clouds: number;
  foliage: number;
  waves: number;
}

const QUALITY: Record<Quality, QualitySettings> = {
  high: { pixelRatio: 2, samples: 4, bloom: true, shadows: true, clouds: 105, foliage: 1, waves: 13 },
  medium: { pixelRatio: 1.25, samples: 2, bloom: true, shadows: false, clouds: 70, foliage: 0.6, waves: 9 },
  low: { pixelRatio: 1, samples: 0, bloom: false, shadows: false, clouds: 34, foliage: 0.25, waves: 6 },
};

const NEAR = 2;
const FAR = 90000;

/** Renderer, post-processing and resolution control; lives as long as the page. */
export class Stage {
  readonly renderer: WebGLRenderer;
  readonly camera = new PerspectiveCamera(62, 1, NEAR, FAR);
  readonly settings: QualitySettings;
  private composer: EffectComposer | null = null;
  private worldPass: RenderPass | null = null;
  private overlayPass: RenderPass | null = null;
  private bloom: UnrealBloomPass | null = null;
  private scale = 1;
  private slow = 0;
  private fast = 0;
  private readonly size = new Vector2();

  constructor(canvas: HTMLCanvasElement, quality: Quality) {
    this.settings = QUALITY[quality];
    this.renderer = new WebGLRenderer({
      canvas,
      antialias: !this.settings.bloom,
      powerPreference: 'high-performance',
    });
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.shadowMap.enabled = this.settings.shadows;
    this.renderer.autoClear = false;
    this.resize();
  }

  get aspect(): number {
    return this.camera.aspect;
  }

  resize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const ratio = Math.min(window.devicePixelRatio, this.settings.pixelRatio) * this.scale;
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.composer?.setPixelRatio(ratio);
    this.composer?.setSize(w, h);
  }

  /** Lowers the resolution while frames are slow and raises it again when there is room. */
  adapt(frame: number): void {
    // A long pause is a tab switch or a load, not a slow GPU.
    if (frame > 0.25) return;
    if (frame > 1 / 48) {
      this.slow++;
      this.fast = 0;
    } else if (frame < 1 / 57) {
      this.fast++;
      this.slow = Math.max(0, this.slow - 1);
    }
    if (this.slow > 50 && this.scale > 0.5) {
      this.scale = Math.max(0.5, this.scale * 0.85);
      this.slow = 0;
      this.resize();
    } else if (this.fast > 900 && this.scale < 1) {
      this.scale = Math.min(1, this.scale * 1.1);
      this.fast = 0;
      this.resize();
    }
  }

  get resolution(): number {
    return this.scale;
  }

  render(scene: Scene, overlay: Scene | null, overlayCamera: PerspectiveCamera | null): void {
    if (!this.settings.bloom) {
      this.renderer.clear();
      this.renderer.render(scene, this.camera);
      if (overlay && overlayCamera) {
        this.renderer.clearDepth();
        this.renderer.render(overlay, overlayCamera);
      }
      return;
    }
    if (!this.composer) this.build(scene);
    this.worldPass!.scene = scene;
    this.overlayPass!.enabled = overlay !== null && overlayCamera !== null;
    if (overlay && overlayCamera) {
      this.overlayPass!.scene = overlay;
      this.overlayPass!.camera = overlayCamera;
    }
    this.composer!.render();
  }

  private build(scene: Scene): void {
    this.renderer.getSize(this.size);
    const ratio = this.renderer.getPixelRatio();
    const target = new WebGLRenderTarget(this.size.x * ratio, this.size.y * ratio, {
      type: HalfFloatType,
      samples: this.settings.samples,
    });
    this.composer = new EffectComposer(this.renderer, target);
    this.composer.setPixelRatio(ratio);
    this.composer.setSize(this.size.x, this.size.y);
    this.worldPass = new RenderPass(scene, this.camera);
    this.overlayPass = new RenderPass(scene, this.camera);
    this.overlayPass.clear = false;
    this.overlayPass.clearDepth = true;
    this.bloom = new UnrealBloomPass(new Vector2(this.size.x / 2, this.size.y / 2), 0.42, 0.55, 1.0);
    this.composer.addPass(this.worldPass);
    this.composer.addPass(this.overlayPass);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
  }
}

/** Sky, sea, land and light for one place and time of day. */
class Surroundings {
  readonly scene = new Scene();
  readonly ocean: Ocean;
  readonly sun: DirectionalLight;
  private readonly sky: Mesh;
  private readonly clouds: Clouds;
  private readonly environment: WebGLRenderTarget;
  private readonly carrier: CarrierView | null = null;

  constructor(
    stage: Stage,
    skyId: SkyId,
    terrain: Archipelago | Canyon,
    carrierAt: CarrierPlace | null,
  ) {
    const { settings, renderer } = stage;
    const palette = setSky(skyId);
    renderer.toneMappingExposure = palette.exposure;

    this.sky = createSkyDome();
    const probe = new Scene();
    probe.add(this.sky);
    const pmrem = new PMREMGenerator(renderer);
    this.environment = pmrem.fromScene(probe, 0, 0.1, 10);
    pmrem.dispose();

    const { scene } = this;
    scene.add(this.sky);
    scene.environment = this.environment.texture;
    scene.environmentIntensity = palette.ambient;
    this.sun = new DirectionalLight(new Color(palette.light), palette.lightPower);
    scene.add(this.sun, this.sun.target);
    scene.add(new HemisphereLight(new Color(palette.mid), new Color(palette.water), palette.ambient * 0.7));
    if (settings.shadows) {
      this.sun.castShadow = true;
      this.sun.shadow.mapSize.set(2048, 2048);
      const c = this.sun.shadow.camera;
      c.left = c.bottom = -13;
      c.right = c.top = 13;
      c.near = 1;
      c.far = 80;
      this.sun.shadow.bias = -0.0006;
      this.sun.shadow.normalBias = 0.03;
    }

    scene.add(createTerrainMesh(terrain, settings.foliage));
    const canyon = terrain instanceof Canyon;
    this.ocean = new Ocean({
      water: palette.water,
      shallow: palette.shallow,
      shore: canyon ? undefined : { terrain, extent: 36000 },
      carrier: carrierAt,
      detail: settings.waves,
    });
    scene.add(this.ocean.mesh);
    this.clouds = new Clouds(23, settings.clouds, canyon ? 22000 : 19000, canyon ? 1500 : 1700);
    if (canyon) this.clouds.mesh.position.set(0, 0, 0);
    scene.add(this.clouds.mesh);
    if (carrierAt) {
      this.carrier = new CarrierView(carrierAt);
      scene.add(this.carrier.root);
    }
  }

  /** `sim` is null in the showroom. */
  update(camera: Vector3, focus: Vector3, time: number, dt: number, sim: Sim | null): void {
    atmosphere.uTime.value = time;
    this.ocean.follow(camera.x, camera.z);
    this.clouds.update(camera);
    this.sun.target.position.copy(focus);
    this.sun.position.copy(focus).addScaledVector(atmosphere.uSunDir.value, 40);
    this.carrier?.update(time, dt, sim?.deck ?? null, sim?.player.body ?? null);
  }

  dispose(): void {
    this.ocean.dispose();
    this.carrier?.dispose();
    this.environment.dispose();
    this.sun.dispose();
    this.scene.traverse((o) => {
      if (!(o instanceof Mesh)) return;
      // Aircraft geometry is cached for the next mission.
      if (!(o.parent && o.parent.userData.shared)) o.geometry.dispose();
      for (const m of [o.material].flat()) m.dispose();
      if (o instanceof InstancedMesh) o.dispose();
    });
  }
}

interface CraftView {
  view: JetView;
  tips: { ribbon: Ribbon; at: Vector3 }[];
  smoke: number;
}

const pos = new Vector3();
const vel = new Vector3();
const quat = new Quaternion();
const tip = new Vector3();
const dir = new Vector3();
const scaleVec = new Vector3();
const matrix = new Matrix4();
const forwardAxis = new Vector3(0, 0, -1);

const MAX_TRACERS = 400;
const DEBRIS = 120;
const MAX_BOMBS = 16;

/** Turns the state of a mission into a picture. Reads the sim, never changes it. */
export class MissionView {
  readonly scene: Scene;
  readonly cockpit: Cockpit;
  private readonly world: Surroundings;
  private readonly crafts = new Map<Craft, CraftView>();
  private readonly sites: SiteView[];
  private readonly gates: GateView[];
  private readonly missiles = new Map<Missile, { mesh: Mesh; last: Vector3 }>();
  private readonly missileShape = missileGeometry();
  private readonly missilePaint = withAtmosphere(new MeshStandardMaterial({ color: 0xc9ccd0, roughness: 0.4, metalness: 0.3 }));
  private readonly glow = new Particles(2600, true);
  private readonly smoke = new Particles(3600, false);
  private readonly tracers: InstancedMesh;
  private readonly debris: InstancedMesh;
  private readonly chunks: { pos: Vector3; vel: Vector3; spin: Vector3; life: number; size: number }[] = [];
  private readonly bombs: InstancedMesh;
  private steamLeft = 0;
  private steamDue = 0;
  private flareTimer = 0;
  private time = 0;

  constructor(
    private readonly stage: Stage,
    readonly mission: Mission,
    jet: JetId,
  ) {
    const { sim } = mission;
    const terrain = sim.terrain as Archipelago | Canyon;
    this.world = new Surroundings(stage, MISSIONS[mission.info.id].sky, terrain, mission.carrier);
    this.scene = this.world.scene;
    this.addCraft(sim.player, jet, 'player');
    this.sites = sim.sites.map((s) => new SiteView(s, radarRange(sim.player.spec)));
    this.gates = mission.gates.map((g) => new GateView(g));
    for (const v of [...this.sites, ...this.gates]) this.scene.add(v.root);
    this.scene.add(this.glow.mesh, this.smoke.mesh);

    this.tracers = new InstancedMesh(
      new BoxGeometry(1, 1, 1),
      new MeshBasicMaterial({ color: new Color(7, 3.2, 0.9), blending: AdditiveBlending, transparent: true, depthWrite: false }),
      MAX_TRACERS,
    );
    this.tracers.frustumCulled = false;
    this.tracers.count = 0;
    this.debris = new InstancedMesh(
      new TetrahedronGeometry(1),
      withAtmosphere(new MeshStandardMaterial({ color: 0x17181a, roughness: 0.7, metalness: 0.5 })),
      DEBRIS,
    );
    this.debris.frustumCulled = false;
    this.debris.count = 0;
    this.bombs = new InstancedMesh(this.missileShape, this.missilePaint, MAX_BOMBS);
    this.bombs.frustumCulled = false;
    this.bombs.count = 0;
    this.scene.add(this.tracers, this.debris, this.bombs);
    this.cockpit = createCockpit(this.scene.environment, this.world.sun);
  }

  private addCraft(c: Craft, jet: JetId, livery: Livery): CraftView {
    const view = new JetView(jet, livery, this.stage.settings.shadows && c.team === 'player');
    view.root.userData.shared = true;
    for (const child of view.root.children) child.userData.shared = true;
    this.scene.add(view.root);
    const tips = c.spec.wingtips.map((at) => {
      const ribbon = c.team === 'player' ? new Ribbon(110, 1.5, 0.15) : new Ribbon(60, 1.8, 0.24);
      this.scene.add(ribbon.mesh);
      return { ribbon, at: new Vector3().fromArray(at) };
    });
    const entry = { view, tips, smoke: 0 };
    this.crafts.set(c, entry);
    return entry;
  }

  handle(events: readonly SimEvent[]): void {
    for (const e of events) {
      if (e.type === 'explosion') this.explode(e.pos, e.size, e.water);
      else if (e.type === 'spark') this.glow.add({ pos: e.pos, life: 0.18, size: 2.4, grow: 8, color: [6, 3.4, 1.2], alpha: 1 });
      else if (e.type === 'deck' && (e.event.type === 'touchdown' || e.event.type === 'wire')) this.touchdown(e.event.type === 'wire');
    }
  }

  private explode(at: Vector3, size: number, water: boolean): void {
    const spread = (v: number): number => (Math.random() - 0.5) * 2 * v;
    this.glow.add({ pos: at, life: 0.22, size: 34 * size, grow: 90, color: [9, 6, 3.4], alpha: 1 });
    for (let i = 0; i < 26; i++) {
      vel.set(spread(42), spread(42), spread(42)).multiplyScalar(size);
      const heat = Math.random();
      this.glow.add({
        pos: pos.copy(at).addScaledVector(vel, 0.05),
        vel,
        life: 0.5 + Math.random() * 0.8,
        size: (4 + Math.random() * 8) * size,
        grow: 12 * size,
        color: [3.6, 0.8 + heat * 1.5, 0.12 + heat * 0.5],
        alpha: 0.85,
        drag: 0.08,
        rise: 12,
      });
    }
    for (let i = 0; i < 34; i++) {
      vel.set(spread(150), spread(150) + 30, spread(150)).multiplyScalar(size ** 0.5);
      this.glow.add({ pos: at, vel, life: 0.5 + Math.random() * 1.1, size: 0.9, grow: -0.5, color: [8, 4, 1.2], alpha: 1, drag: 0.4, rise: -30 });
    }
    for (let i = 0; i < 20; i++) {
      vel.set(spread(24), spread(20) + 8, spread(24)).multiplyScalar(size);
      const tone = 0.07 + Math.random() * 0.1;
      this.smoke.add({
        pos: pos.copy(at).addScaledVector(vel, 0.12),
        vel,
        life: 2.5 + Math.random() * 3,
        size: (5 + Math.random() * 6) * size,
        grow: 6 * size,
        color: [tone, tone, tone * 1.05],
        alpha: 0.75,
        drag: 0.25,
        rise: 3,
      });
    }
    if (water) {
      for (let i = 0; i < 30; i++) {
        vel.set(spread(14), 30 + Math.random() * 70, spread(14)).multiplyScalar(size ** 0.5);
        this.smoke.add({ pos: at, vel, life: 1.4 + Math.random() * 1.6, size: 3 * size, grow: 7, color: [0.95, 1, 1], alpha: 0.7, drag: 0.5, rise: -28 });
      }
    }
    for (let i = 0; i < 9 * size; i++) {
      if (this.chunks.length >= DEBRIS) this.chunks.shift();
      this.chunks.push({
        pos: at.clone(),
        vel: new Vector3(spread(90), spread(70) + 30, spread(90)),
        spin: new Vector3(spread(9), spread(9), spread(9)),
        life: 3 + Math.random() * 2,
        size: 0.4 + Math.random() * 1.3,
      });
    }
  }

  /** `alpha` is how far the picture is between the last two sim steps. */
  update(alpha: number, dt: number, camera: Vector3, cockpitView: boolean): void {
    this.time += dt;
    const { sim } = this.mission;
    for (const e of sim.enemies) {
      if (!this.crafts.has(e)) this.addCraft(e, e.spec.id, e.ace ? 'crimson' : 'bandit');
    }
    for (const [c, v] of this.crafts) {
      if (c !== sim.player && !sim.enemies.includes(c)) {
        this.removeCraft(c, v);
        continue;
      }
      this.syncCraft(c, v, alpha, dt, camera, cockpitView);
    }
    this.syncMissiles(alpha, dt);
    this.syncBombs(alpha);
    if (sim.deck) this.steam(sim.deck, dt);
    this.syncTracers();
    this.syncDebris(dt);

    this.flareTimer -= dt;
    if (this.flareTimer <= 0) {
      this.flareTimer = 1 / 45;
      for (const f of sim.flares) {
        const heat = flareIntensity(f);
        if (heat <= 0) continue;
        this.glow.add({ pos: f.pos, life: 0.09, size: 1.5 + Math.random() * 0.9, grow: 0, color: [3.2, 2.1, 1.2], alpha: 1 });
        this.smoke.add({ pos: f.pos, life: 1.5, size: 0.7, grow: 2.4, color: [0.9, 0.88, 0.86], alpha: 0.38 });
      }
    }
    this.glow.update(dt);
    this.smoke.update(dt);
    for (const s of this.sites) s.update(this.time, sim.player.pos);
    if (this.mission instanceof CanyonMission || this.mission instanceof CarrierMission) {
      const { next, passed } = this.mission;
      this.gates.forEach((g, i) => g.update(i < next ? (passed[i] ? 'passed' : 'missed') : i === next ? 'next' : 'ahead', dt));
    }
    const p = sim.player.body;
    pos.lerpVectors(p.prevPos, p.pos, alpha);
    this.world.update(camera, pos, this.time, dt, sim);
    this.cockpit.update(sim.player, this.time);
  }

  private syncCraft(c: Craft, v: CraftView, alpha: number, dt: number, camera: Vector3, cockpitView: boolean): void {
    const b = c.body;
    const { root } = v.view;
    root.position.lerpVectors(b.prevPos, b.pos, alpha);
    root.quaternion.slerpQuaternions(b.prevQuat, b.quat, alpha);
    root.visible = (c.alive || c.wreckTimer > 0) && !(cockpitView && c === this.mission.sim.player);
    v.view.update(c.controls, b, this.time, dt);
    for (const t of v.tips) {
      if (dt > 0) {
        tip.copy(t.at).applyQuaternion(root.quaternion).add(root.position);
        const strength = c.alive ? smoothstep(4.5, 6.5, Math.abs(b.g)) * 0.75 + (c.team === 'enemy' ? 0.16 : 0) : 0;
        t.ribbon.add(tip, strength);
      }
      t.ribbon.update(camera, dt);
    }
    // Smoke from a damaged aircraft, fire from a wreck.
    const hurt = c.hp / c.maxHp;
    if (hurt < 0.45 && dt > 0 && root.visible) {
      v.smoke += dt * (c.alive ? 26 : 60);
      while (v.smoke > 1) {
        v.smoke--;
        pos.set(0, 0, 6).applyQuaternion(root.quaternion).add(root.position).addScaledVector(b.vel, -Math.random() * dt);
        const tone = 0.05 + Math.random() * 0.06;
        this.smoke.add({ pos, life: 2.4, size: 1.3, grow: 4, color: [tone, tone, tone], alpha: 0.6 * (1 - hurt) });
        if (!c.alive) this.glow.add({ pos, life: 0.35, size: 3, grow: 5, color: [4, 1.5, 0.3], alpha: 0.9 });
      }
    }
  }

  private removeCraft(c: Craft, v: CraftView): void {
    v.view.dispose();
    for (const t of v.tips) t.ribbon.dispose();
    this.crafts.delete(c);
  }

  private syncMissiles(alpha: number, dt: number): void {
    const { missiles } = this.mission.sim;
    for (const m of missiles) {
      let v = this.missiles.get(m);
      if (!v) {
        v = { mesh: new Mesh(this.missileShape, this.missilePaint), last: m.pos.clone() };
        this.scene.add(v.mesh);
        this.missiles.set(m, v);
      }
      v.mesh.position.lerpVectors(m.prevPos, m.pos, alpha);
      dir.copy(m.vel).normalize();
      v.mesh.quaternion.setFromUnitVectors(forwardAxis, dir);
      if (dt <= 0) continue;
      const gap = m.pos.distanceTo(v.last);
      const puffs = Math.min(Math.floor(gap / 5), 24);
      for (let i = 1; i <= puffs; i++) {
        pos.lerpVectors(v.last, m.pos, i / puffs).addScaledVector(dir, -1.6);
        if (m.age < m.spec.burn + 1.5) {
          this.smoke.add({
            pos,
            life: 2.2 + Math.random() * 0.8,
            size: 0.7,
            grow: 1.9 + Math.random(),
            color: [0.88, 0.88, 0.9],
            alpha: m.burning ? 0.62 : 0.24,
          });
        }
      }
      if (puffs > 0) v.last.copy(m.pos);
      if (m.burning) this.glow.add({ pos: pos.copy(m.pos).addScaledVector(dir, -2), life: 0.05, size: 2.6, grow: 0, color: [9, 5, 2], alpha: 1 });
    }
    for (const [m, v] of this.missiles) {
      if (missiles.includes(m)) continue;
      v.mesh.removeFromParent();
      this.missiles.delete(m);
    }
  }

  private syncBombs(alpha: number): void {
    const { bombs } = this.mission.sim;
    const count = Math.min(bombs.length, MAX_BOMBS);
    for (let i = 0; i < count; i++) {
      const b = bombs[i];
      quat.setFromUnitVectors(forwardAxis, dir.copy(b.vel).normalize());
      this.bombs.setMatrixAt(i, matrix.compose(pos.lerpVectors(b.prevPos, b.pos, alpha), quat, scaleVec.set(2, 2, 1.25)));
    }
    this.bombs.count = count;
    this.bombs.instanceMatrix.needsUpdate = true;
  }

  /** Steam from the catapult slot: a wisp while it waits, a wall behind the shuttle during the stroke. */
  private steam(deck: FlightDeck, dt: number): void {
    this.steamLeft = deck.state === 'stroke' ? 7 : Math.max(0, this.steamLeft - dt);
    const ready = deck.state === 'ready';
    if (!ready && this.steamLeft === 0) return;
    this.steamDue += dt * (ready ? 26 : deck.state === 'stroke' ? 170 : 9 * this.steamLeft);
    while (this.steamDue > 1) {
      this.steamDue--;
      const back = ready ? Math.random() * 14 - 7 : Math.random() * deck.stroke * CATAPULT.stroke;
      pos.set(deck.at.x + CATAPULT.x + Math.random() * 1.6 - 0.8, CARRIER.deck + 0.3, deck.at.z + CATAPULT.start - 4 - back);
      vel.set(Math.random() * 3 - 1, 1.5 + Math.random() * 2.5, 4 + Math.random() * 5);
      this.smoke.add({ pos, vel, life: 1.6 + Math.random() * 1.6, size: 0.7, grow: 2.3, color: [0.93, 0.95, 0.97], alpha: ready ? 0.3 : 0.42, drag: 0.5, rise: 1.2 });
    }
  }

  /** Rubber smoke and, from the hook, sparks. */
  private touchdown(hooked: boolean): void {
    const b = this.mission.sim.player.body;
    for (let i = 0; i < 16; i++) {
      pos.set(i % 2 ? 2.4 : -2.4, -GEAR_HEIGHT, 1.5).applyQuaternion(b.quat).add(b.pos);
      vel.copy(b.vel).multiplyScalar(Math.random() * 0.35).setY(1 + Math.random() * 2);
      this.smoke.add({ pos, vel, life: 1 + Math.random(), size: 0.8, grow: 3, color: [0.75, 0.76, 0.8], alpha: 0.4, drag: 0.2, rise: 1 });
    }
    if (!hooked) return;
    for (let i = 0; i < 30; i++) {
      pos.copy(HOOK).applyQuaternion(b.quat).add(b.pos);
      vel.copy(b.vel).multiplyScalar(0.3 + Math.random() * 0.5);
      vel.x += Math.random() * 16 - 8;
      vel.y = Math.random() * 9;
      this.glow.add({ pos, vel, life: 0.3 + Math.random() * 0.5, size: 0.22, grow: -0.2, color: [8, 4.5, 1.4], alpha: 1, drag: 0.3, rise: -14 });
    }
  }

  private syncTracers(): void {
    const { bullets } = this.mission.sim;
    const camera = this.stage.camera.position;
    const count = Math.min(bullets.length, MAX_TRACERS);
    for (let i = 0; i < count; i++) {
      const b = bullets[bullets.length - 1 - i];
      // Far rounds are drawn thicker, or they would be thinner than a pixel.
      const thick = 0.07 + camera.distanceTo(b.pos) * 0.00055;
      quat.setFromUnitVectors(forwardAxis, dir.copy(b.vel).normalize());
      matrix.compose(b.pos, quat, scaleVec.set(thick, thick, 11));
      this.tracers.setMatrixAt(i, matrix);
    }
    this.tracers.count = count;
    this.tracers.instanceMatrix.needsUpdate = true;
  }

  private syncDebris(dt: number): void {
    for (let i = this.chunks.length - 1; i >= 0; i--) {
      const c = this.chunks[i];
      c.life -= dt;
      if (c.life <= 0) this.chunks.splice(i, 1);
      c.vel.y -= 9.8 * dt;
      c.vel.multiplyScalar(0.55 ** dt);
      c.pos.addScaledVector(c.vel, dt);
      if (dt > 0 && Math.random() < 0.3) this.smoke.add({ pos: c.pos, life: 1, size: 0.6, grow: 1.6, color: [0.1, 0.1, 0.1], alpha: 0.4 });
    }
    this.chunks.forEach((c, i) => {
      dir.copy(c.spin).normalize();
      quat.setFromAxisAngle(dir, c.spin.length() * c.life);
      this.debris.setMatrixAt(i, matrix.compose(c.pos, quat, scaleVec.setScalar(c.size)));
    });
    this.debris.count = this.chunks.length;
    this.debris.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    for (const [c, v] of this.crafts) this.removeCraft(c, v);
    this.missilePaint.dispose();
    this.missileShape.dispose();
    this.glow.dispose();
    this.smoke.dispose();
    this.world.dispose();
  }
}

/** Menu backdrop: the chosen jet low over the sea at golden hour. */
export class Showroom {
  readonly scene: Scene;
  private readonly world: Surroundings;
  private readonly mount = new Group();
  private jet: JetView | null = null;
  private time = 0;
  private spin = 0.62;
  private readonly controls = { ...neutralControls(), throttle: 1, burner: true };

  constructor(private readonly stage: Stage) {
    const islands = scatterIslands(117, 12, 13000, 3800);
    this.world = new Surroundings(stage, 'golden', new Archipelago(islands), null);
    this.scene = this.world.scene;
    this.mount.position.set(0, 150, 0);
    this.mount.userData.shared = true;
    this.scene.add(this.mount);
  }

  show(id: JetId): void {
    this.jet?.dispose();
    this.jet = new JetView(id, 'player', this.stage.settings.shadows);
    for (const child of this.jet.root.children) child.userData.shared = true;
    this.mount.add(this.jet.root);
  }

  update(dt: number): void {
    this.time += dt;
    this.spin += dt * 0.11;
    const t = this.time;
    const { camera } = this.stage;
    const portrait = camera.aspect < 1;
    const radius = portrait ? 34 : 24;
    camera.fov = 42;
    camera.updateProjectionMatrix();
    // Swings back and forth on the sunny side.
    const a = 2.75 + Math.sin(this.spin) * 1.15;
    camera.position.set(Math.sin(a) * radius, 150 + 3.6 + Math.sin(t * 0.17) * 2.6, -Math.cos(a) * radius);
    camera.up.set(0, 1, 0);
    camera.lookAt(0, 150, 0);
    // Menu cards cover the left or the bottom of the screen.
    if (portrait) camera.translateY(-7);
    else camera.translateX(-camera.aspect * 2.9);
    this.mount.rotation.set(0.03 * Math.sin(t * 0.7), 0, 0.1 * Math.sin(t * 0.43));
    this.mount.position.y = 150 + Math.sin(t * 0.9) * 0.35;
    this.controls.roll = Math.cos(t * 0.43) * 0.35;
    this.controls.pitch = Math.sin(t * 0.7) * 0.3;
    const burner = lerp(0.55, 1, clamp(0.5 + Math.sin(t * 0.5), 0, 1));
    this.jet?.update(this.controls, { spool: 1, burner, g: 1, mach: 0.7, brake: 0, gear: 0 }, t, dt);
    this.world.ocean.drift(0, -t * 190);
    this.world.update(camera.position, this.mount.position, t, dt, null);
  }

  /** The sky uniforms are shared, so a mission leaves its own behind. */
  restore(): void {
    this.stage.renderer.toneMappingExposure = setSky('golden').exposure;
  }
}
