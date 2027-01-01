import {
  AdditiveBlending,
  BoxGeometry,
  type BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  ShaderMaterial,
  SphereGeometry,
  Vector3,
} from 'three';
import { GEAR_HEIGHT, HOOK } from '../carrier/deck';
import { clamp, damp, smoothstep } from '../core/math';
import type { Controls } from '../physics/flight';
import { atmosphere, withAtmosphere } from '../render/atmosphere';
import { noiseTexture } from '../render/noise';
import { type FlapShape, jetShape, type Nozzle } from './models';
import { merge } from './shapes';
import type { JetId } from './specs';

export type Livery = 'player' | 'bandit' | 'crimson';

const SKIN_HEAD = /* glsl */ `
uniform sampler2D uNoise;
uniform vec3 uCamoA, uCamoB, uCamoC;
uniform float uDigital;
float skinHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
// Distance to the nearest panel joint, in metres; joints are spaced unevenly.
float joint(float v, float pitch, float seed) {
  float cell = floor(v / pitch);
  float shift = (skinHash(vec2(cell, seed)) - 0.5) * 0.5;
  float a = abs(v / pitch - cell - 0.5 - shift);
  return a * pitch;
}`;

const SKIN_COLOR = /* glsl */ `
vec3 tint = uCamoA;
vec2 plan = vLocal.xz;
if (uDigital > 0.5) {
  vec2 cell = floor(vec2(plan.x + vLocal.y * 0.7, plan.y) / 0.3) * 0.3;
  float big = texture2D(uNoise, cell * 0.045 + 0.13).r + (skinHash(cell) - 0.5) * 0.09;
  float small = texture2D(uNoise, cell * 0.11 + 0.57).g;
  tint = mix(uCamoA, uCamoB, step(0.52, big));
  tint = mix(tint, uCamoC, step(0.64, small) * 0.9);
} else {
  float patch_ = texture2D(uNoise, plan * 0.028 + 0.2).r;
  tint = mix(uCamoA, uCamoB, smoothstep(0.44, 0.56, patch_));
}
float dirt = texture2D(uNoise, vec2(plan.x * 0.3, plan.y * 0.05)).b;
tint *= 0.86 + 0.26 * dirt;
float seam = min(joint(plan.y, 1.7, 1.0), joint(plan.x + 0.37, 1.25, 2.0));
float line = 1.0 - smoothstep(0.008, 0.026 + fwidth(seam), seam);
tint *= 1.0 - 0.24 * line;
diffuseColor.rgb = tint;`;

const SKIN_SURFACE = /* glsl */ `
float panel = skinHash(floor(vLocal.xz / vec2(1.25, 1.7)));
roughnessFactor = clamp(roughnessFactor + (panel - 0.5) * 0.12 + (dirt - 0.5) * 0.18, 0.08, 1.0);`;

interface Paint {
  a: number;
  b: number;
  c: number;
  digital: boolean;
  roughness: number;
  metalness: number;
  glass: number;
}

const PAINT: Record<JetId, Paint> = {
  nighthawk: { a: 0x17191d, b: 0x101216, c: 0, digital: false, roughness: 0.58, metalness: 0.35, glass: 0xb07a2c },
  raptor: { a: 0x6b7680, b: 0x545f69, c: 0, digital: false, roughness: 0.52, metalness: 0.4, glass: 0xd99a32 },
  felon: { a: 0x8195a4, b: 0x3f5468, c: 0x1f2c3a, digital: true, roughness: 0.48, metalness: 0.35, glass: 0x7d6a35 },
};

function skin(id: JetId, livery: Livery): MeshStandardMaterial {
  const base = PAINT[id];
  const p: Paint =
    livery === 'crimson'
      ? { ...base, a: 0x17090b, b: 0x8c1018, c: 0x2a0d10, digital: true }
      : livery === 'bandit'
        ? { ...base, a: 0x5b5142, b: 0x3a3a30, c: 0x77684e, digital: true }
        : base;
  return withAtmosphere(new MeshStandardMaterial({ roughness: p.roughness, metalness: p.metalness }), {
    key: 'skin',
    uniforms: {
      uNoise: noiseTexture,
      uCamoA: { value: new Color(p.a) },
      uCamoB: { value: new Color(p.b) },
      uCamoC: { value: new Color(p.c) },
      uDigital: { value: p.digital ? 1 : 0 },
    },
    head: SKIN_HEAD,
    color: SKIN_COLOR,
    surface: SKIN_SURFACE,
  });
}

const plumeGeometry = new CylinderGeometry(0.16, 1, 1, 28, 24, true).rotateX(Math.PI / 2).translate(0, 0, 0.5);
const coreGeometry = new CylinderGeometry(0.02, 0.62, 1, 20, 16, true).rotateX(Math.PI / 2).translate(0, 0, 0.5);

function plumeMaterial(core: boolean): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    blending: AdditiveBlending,
    uniforms: { uTime: atmosphere.uTime, uNoise: noiseTexture, uPower: { value: 0 }, uBurner: { value: 0 }, uCore: { value: core ? 1 : 0 } },
    vertexShader: /* glsl */ `
      varying float vAlong;
      varying vec3 vNormalView, vView;
      varying vec2 vAround;
      void main() {
        vAlong = position.z;
        vAround = vec2(atan(position.y, position.x) / 6.2832, position.z);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vNormalView = normalize(normalMatrix * normal);
        vView = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      varying float vAlong;
      varying vec3 vNormalView, vView;
      varying vec2 vAround;
      uniform sampler2D uNoise;
      uniform float uTime, uPower, uBurner, uCore;
      void main() {
        float rim = pow(abs(dot(normalize(vNormalView), normalize(vView))), 1.6);
        float fade = pow(max(1.0 - vAlong, 0.0), mix(1.5, 1.1, uCore));
        float stream = texture2D(uNoise, vec2(vAround.x * 2.0, vAlong * 0.8 - uTime * 3.1)).r;
        // Standing shock diamonds.
        float diamond = 0.5 + 0.5 * cos(vAlong * 34.0 - 0.6);
        diamond = pow(max(diamond, 0.0), 3.0) * exp(-vAlong * 2.4);
        vec3 blue = vec3(0.16, 0.42, 1.0);
        vec3 violet = vec3(0.55, 0.3, 1.0);
        vec3 amber = vec3(1.0, 0.45, 0.12);
        vec3 c = mix(blue, violet, smoothstep(0.1, 0.45, vAlong));
        c = mix(c, amber, smoothstep(0.3, 0.9, vAlong) * uBurner + (1.0 - uBurner) * 0.55);
        c = mix(c, vec3(1.0, 0.86, 0.7), uCore * (0.35 + 0.65 * diamond));
        float heat = mix(0.25, 2.3, uBurner) * uPower;
        float a = rim * fade * (0.55 + 0.75 * stream) * heat * (1.0 + diamond * 2.6 * uBurner);
        gl_FragColor = vec4(c * a, 1.0);
      }`,
  });
}

/** Mist that appears over the wing under load and around the hull near Mach 1. */
function mistMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    uniforms: { ...atmosphere, uNoise: noiseTexture, uAmount: { value: 0 }, uCone: { value: 0 } },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vN, vV;
      void main() {
        vUv = uv;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal);
        vV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vN, vV;
      uniform sampler2D uNoise;
      uniform float uAmount, uCone, uTime;
      uniform vec3 uCloudLit, uSunColor;
      void main() {
        float a;
        if (uCone > 0.5) {
          // Cone: dense at the trailing rim, open towards the nose.
          float n = texture2D(uNoise, vec2(vUv.x * 3.0, vUv.y * 0.5 + uTime * 1.9)).r;
          float edge = smoothstep(0.0, 0.07, vUv.y) * pow(max(1.0 - vUv.y, 0.0), 1.5);
          a = edge * (0.4 + 0.9 * n) * (0.45 + 0.55 * (1.0 - abs(dot(normalize(vN), normalize(vV)))));
        } else {
          float n = texture2D(uNoise, vec2(vUv.x * 0.9, vUv.y * 0.55 + uTime * 2.3)).g;
          float shape = smoothstep(0.0, 0.25, vUv.x) * smoothstep(1.0, 0.7, vUv.x) * smoothstep(0.0, 0.35, vUv.y) * smoothstep(1.0, 0.55, vUv.y);
          a = shape * smoothstep(0.3, 0.8, n) * 0.8;
        }
        gl_FragColor = vec4(mix(uCloudLit, uSunColor, 0.3) * 1.05, clamp(a * uAmount, 0.0, 0.85));
      }`,
  });
}

interface Plume {
  mount: Group;
  outer: Mesh;
  inner: Mesh;
  disc: Mesh<SphereGeometry, MeshBasicMaterial>;
  nozzle: Nozzle;
}

const hot = new Color(1, 0.55, 0.22);
const white = new Color(0.75, 0.85, 1);

/** Nose wheel and main wheels: place of each leg. */
const LEGS: [number, number][] = [
  [0, -4.6],
  [-2.1, 1.6],
  [2.1, 1.6],
];

function wheelShape(): BufferGeometry {
  return merge(
    LEGS.flatMap(([x, z]) => {
      const r = z < 0 ? 0.34 : 0.48;
      return (z < 0 ? [-0.2, 0.2] : [0]).map((side) =>
        new CylinderGeometry(r, r, z < 0 ? 0.18 : 0.36, 16).rotateZ(Math.PI / 2).translate(x + side, r - GEAR_HEIGHT, z),
      );
    }),
  );
}

/** Struts and the tailhook, which reaches to the hook point of the landing model. */
function legShape(): BufferGeometry {
  const struts = LEGS.map(([x, z]) => new CylinderGeometry(0.1, 0.1, 1.9, 8).translate(x, 1.3 - GEAR_HEIGHT, z) as BufferGeometry);
  const root = new Vector3(0, -0.3, 1.8);
  const length = HOOK.distanceTo(root);
  const hook = new CylinderGeometry(0.07, 0.07, length, 8).translate(0, -length / 2, 0);
  hook.rotateX(-Math.atan2(HOOK.z - root.z, root.y - HOOK.y)).translate(root.x, root.y, root.z);
  return merge([...struts, hook, new BoxGeometry(0.34, 0.16, 0.34).translate(HOOK.x, HOOK.y, HOOK.z)]);
}

/** One aircraft on screen: hull, moving surfaces, exhaust and vapour. */
export class JetView {
  readonly root = new Group();
  private readonly flaps: { mesh: Mesh; shape: FlapShape; axis: Vector3; angle: number }[] = [];
  private readonly plumes: Plume[] = [];
  private readonly outerFlame = plumeMaterial(false);
  private readonly innerFlame = plumeMaterial(true);
  private readonly wingMist = mistMaterial();
  private readonly coneMist = mistMaterial();
  private readonly cone: Mesh;
  private readonly lights: Mesh<SphereGeometry, MeshBasicMaterial>[] = [];
  private readonly gear = new Group();
  private shock = 0;
  private lastMach = 0;

  constructor(id: JetId, livery: Livery, shadows: boolean) {
    const shape = jetShape(id);
    const paint = skin(id, livery);
    const metal = withAtmosphere(new MeshStandardMaterial({ color: 0x4a4540, roughness: 0.38, metalness: 0.95 }));
    const dark = withAtmosphere(new MeshStandardMaterial({ color: 0x07080a, roughness: 0.85 }));
    const glass = withAtmosphere(
      new MeshPhysicalMaterial({
        color: PAINT[id].glass,
        roughness: 0.06,
        metalness: 0.85,
        clearcoat: 1,
        clearcoatRoughness: 0.03,
      }),
    );
    for (const [geometry, material] of [
      [shape.hull, paint],
      [shape.metal, metal],
      [shape.dark, dark],
      [shape.glass, glass],
    ] as const) {
      const mesh = new Mesh(geometry, material);
      mesh.castShadow = mesh.receiveShadow = shadows;
      this.root.add(mesh);
    }
    for (const f of shape.flaps) {
      const mesh = new Mesh(f.geometry, paint);
      mesh.position.fromArray(f.pivot);
      mesh.castShadow = mesh.receiveShadow = shadows;
      this.root.add(mesh);
      this.flaps.push({ mesh, shape: f, axis: new Vector3().fromArray(f.axis).normalize(), angle: 0 });
    }
    for (const n of shape.nozzles) {
      const mount = new Group();
      mount.position.fromArray(n.at);
      const outer = new Mesh(plumeGeometry, this.outerFlame);
      const inner = new Mesh(coreGeometry, this.innerFlame);
      outer.renderOrder = inner.renderOrder = 8;
      const disc = new Mesh(new SphereGeometry(1, 16, 10), new MeshBasicMaterial({ color: hot }));
      disc.scale.set(n.width * 0.92, n.height * 0.92, 0.05);
      disc.position.z = -0.08;
      mount.add(outer, inner, disc);
      this.root.add(mount);
      this.plumes.push({ mount, outer, inner, disc, nozzle: n });
    }

    for (const side of [-1, 1]) {
      const sheet = new Mesh(new PlaneGeometry(4.2, 6.5).rotateX(-Math.PI / 2), this.wingMist);
      sheet.position.set(side * 3.2, 0.75, 1.6);
      sheet.rotation.z = side * -0.12;
      sheet.renderOrder = 7;
      this.root.add(sheet);
    }
    this.coneMist.uniforms.uCone.value = 1;
    this.cone = new Mesh(new ConeGeometry(8.5, 7.5, 48, 6, true).rotateX(-Math.PI / 2), this.coneMist);
    this.cone.position.z = -0.4;
    this.cone.renderOrder = 9;
    this.root.add(this.cone);

    const wheels = new Mesh(wheelShape(), dark);
    const legs = new Mesh(legShape(), withAtmosphere(new MeshStandardMaterial({ color: 0xc8ccce, roughness: 0.5, metalness: 0.4 })));
    wheels.castShadow = legs.castShadow = shadows;
    this.gear.add(wheels, legs);
    this.gear.visible = false;
    this.root.add(this.gear);

    [0xff2020, 0x20ff50, 0xffffff].forEach((color, i) => {
      const light = new Mesh(new SphereGeometry(0.09, 8, 6), new MeshBasicMaterial({ color }));
      light.position.fromArray(shape.lights[i]);
      this.root.add(light);
      this.lights.push(light);
    });
  }

  update(
    c: Controls,
    state: { spool: number; burner: number; g: number; mach: number; brake: number; gear: number },
    time: number,
    dt: number,
  ): void {
    for (const f of this.flaps) {
      const s = f.shape;
      const want = s.pitch * c.pitch + s.roll * c.roll + s.yaw * c.yaw * Math.sign(s.pivot[0] || 1) + s.brake * state.brake;
      f.angle = damp(f.angle, clamp(want, -0.6, 0.6), 12, dt);
      f.mesh.quaternion.setFromAxisAngle(f.axis, f.angle);
    }

    const flicker = 1 + 0.06 * Math.sin(time * 71) + 0.04 * Math.sin(time * 113 + 1);
    const power = (0.35 + 0.65 * state.spool) * flicker;
    for (const m of [this.outerFlame, this.innerFlame]) {
      m.uniforms.uPower.value = power;
      m.uniforms.uBurner.value = state.burner;
    }
    for (const p of this.plumes) {
      const length = (1.6 + state.spool * 1.6 + state.burner * 7.2) * flicker;
      const swell = 1 + state.burner * 0.18;
      // A flat nozzle's plume rounds out behind it.
      p.outer.scale.set(p.nozzle.width * swell, Math.max(p.nozzle.height, 0.16) * swell, length);
      p.inner.scale.set(p.nozzle.width, Math.max(p.nozzle.height, 0.14), length * 0.62);
      if (p.nozzle.vectoring) p.mount.rotation.x = damp(p.mount.rotation.x, c.pitch * 0.3, 10, dt);
      p.disc.material.color.copy(hot).multiplyScalar(0.5 + state.spool * 0.9).lerp(white, state.burner * 0.6);
      p.disc.material.color.multiplyScalar(1 + state.burner * 3.5);
    }

    this.wingMist.uniforms.uAmount.value = smoothstep(4.5, 8, state.g);
    // The cone forms while the jet passes through Mach 1 and blows away after it.
    if ((this.lastMach - 1) * (state.mach - 1) < 0) this.shock = 1;
    this.lastMach = state.mach;
    this.shock = Math.max(0, this.shock - dt / 1.6);
    const near = 1 - smoothstep(0.012, 0.045, Math.abs(state.mach - 1));
    const amount = Math.max(this.shock ** 0.7, near * 0.55);
    this.coneMist.uniforms.uAmount.value = amount;
    this.cone.visible = amount > 0.01;
    this.cone.scale.setScalar(0.82 + 0.3 * (1 - this.shock));

    this.gear.visible = state.gear > 0.02;
    this.gear.scale.y = Math.max(state.gear, 0.02);

    const blink = time % 1.2 < 0.12;
    this.lights[2].visible = blink;
  }

  /** Materials belong to this view; geometry is shared. */
  dispose(): void {
    this.root.removeFromParent();
    this.root.traverse((o) => {
      if (o instanceof Mesh) for (const m of [o.material].flat()) m.dispose();
    });
  }
}
