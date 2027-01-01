import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  NormalBlending,
  PlaneGeometry,
  ShaderMaterial,
  Vector3,
} from 'three';
import { clamp } from '../core/math';
import { ATMOSPHERE_GLSL, atmosphere } from './atmosphere';
import { noiseTexture } from './noise';

export interface Puff {
  pos: Vector3;
  vel?: Vector3;
  life: number;
  size: number;
  /** Size gained per second. */
  grow: number;
  /** Linear RGB, above 1 for glow. */
  color: [number, number, number];
  alpha: number;
  /** Speed kept per second, 0..1. */
  drag?: number;
  /** Upward acceleration. */
  rise?: number;
}

/** Fixed pool of camera-facing puffs in one draw call. The oldest is reused when it is full. */
export class Particles {
  readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private readonly place: InstancedBufferAttribute;
  private readonly tint: InstancedBufferAttribute;
  private readonly pos: Float32Array;
  private readonly vel: Float32Array;
  /** life left, full life, size, grow, drag, rise, alpha */
  private readonly data: Float32Array;
  private cursor = 0;
  private live = 0;

  constructor(
    readonly capacity: number,
    private readonly glow: boolean,
  ) {
    this.pos = new Float32Array(capacity * 3);
    this.vel = new Float32Array(capacity * 3);
    this.data = new Float32Array(capacity * 7);
    const quad = new PlaneGeometry(2, 2);
    const g = new InstancedBufferGeometry();
    g.index = quad.index;
    g.setAttribute('position', quad.getAttribute('position'));
    this.place = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4).setUsage(DynamicDrawUsage) as InstancedBufferAttribute;
    this.tint = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4).setUsage(DynamicDrawUsage) as InstancedBufferAttribute;
    g.setAttribute('aPlace', this.place);
    g.setAttribute('aTint', this.tint);
    g.instanceCount = 0;
    this.mesh = new Mesh(
      g,
      new ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: glow ? AdditiveBlending : NormalBlending,
        uniforms: { ...atmosphere, uNoise: noiseTexture },
        defines: glow ? { GLOW: 1 } : {},
        vertexShader: /* glsl */ `
          attribute vec4 aPlace, aTint;
          varying vec2 vUv;
          varying vec4 vTint;
          varying vec3 vWorld, vRight, vUp;
          varying float vSeed;
          void main() {
            vSeed = fract(float(gl_InstanceID) * 0.618034);
            float a = vSeed * 6.2832;
            vUv = mat2(cos(a), sin(a), -sin(a), cos(a)) * position.xy;
            vTint = aTint;
            // Fade what is about to swallow the camera, or one puff fills the screen.
            vTint.a *= smoothstep(0.5, 2.2, distance(cameraPosition, aPlace.xyz) / max(aPlace.w, 0.001));
            vRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
            vUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
            vWorld = aPlace.xyz + (vRight * position.x + vUp * position.y) * aPlace.w;
            gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
          }`,
        fragmentShader: /* glsl */ `
          varying vec2 vUv;
          varying vec4 vTint;
          varying vec3 vWorld, vRight, vUp;
          varying float vSeed;
          uniform sampler2D uNoise;
          ${ATMOSPHERE_GLSL}
          void main() {
            float r = length(vUv);
            if (r > 1.0) discard;
            vec4 n = texture2D(uNoise, vUv * 0.17 + vSeed * 3.7);
            #ifdef GLOW
              float a = pow(1.0 - r, 1.6) * (0.55 + 0.9 * n.r);
              gl_FragColor = vec4(vTint.rgb * a * vTint.a, 1.0);
            #else
              float a = smoothstep(0.0, 0.55, (1.0 - r * r) - 0.55 * n.r);
              vec3 normal = normalize(vRight * vUv.x + vUp * vUv.y + normalize(cameraPosition - vWorld) * 0.6);
              float lit = 0.55 + 0.45 * dot(normal, uSunDir);
              vec3 light = mix(uCloudShade, uSunColor * 0.9 + uCloudLit * 0.35, lit);
              gl_FragColor = vec4(applyAtmosphere(vTint.rgb * light, vWorld), a * vTint.a);
            #endif
          }`,
      }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = glow ? 11 : 10;
  }

  add(p: Puff): void {
    const i = this.cursor;
    this.cursor = (i + 1) % this.capacity;
    this.live = Math.min(this.live + 1, this.capacity);
    p.pos.toArray(this.pos, i * 3);
    if (p.vel) p.vel.toArray(this.vel, i * 3);
    else this.vel.fill(0, i * 3, i * 3 + 3);
    this.data.set([p.life, p.life, p.size, p.grow, p.drag ?? 1, p.rise ?? 0, p.alpha], i * 7);
    (this.tint.array as Float32Array).set(p.color, i * 4);
  }

  update(dt: number): void {
    const { pos, vel, data } = this;
    const place = this.place.array as Float32Array;
    const tint = this.tint.array as Float32Array;
    for (let i = 0; i < this.live; i++) {
      const d = i * 7;
      const life = data[d] - dt;
      data[d] = life;
      if (life <= 0) {
        place[i * 4 + 3] = 0;
        tint[i * 4 + 3] = 0;
        continue;
      }
      const keep = data[d + 4] === 1 ? 1 : data[d + 4] ** dt;
      for (let k = 0; k < 3; k++) {
        vel[i * 3 + k] *= keep;
        pos[i * 3 + k] += vel[i * 3 + k] * dt;
        place[i * 4 + k] = pos[i * 3 + k];
      }
      vel[i * 3 + 1] += data[d + 5] * dt;
      data[d + 2] += data[d + 3] * dt;
      place[i * 4 + 3] = data[d + 2];
      const t = life / data[d + 1];
      tint[i * 4 + 3] = data[d + 6] * (this.glow ? t : Math.min(t * 1.5, 1) * clamp((1 - t) * 14, 0, 1));
    }
    this.mesh.geometry.instanceCount = this.live;
    this.place.needsUpdate = true;
    this.tint.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

const side = new Vector3();
const along = new Vector3();
const view = new Vector3();

/** Thin strip left in the air by a wingtip; each point keeps the strength it was made with. */
export class Ribbon {
  readonly mesh: Mesh<BufferGeometry, ShaderMaterial>;
  private readonly points: { pos: Vector3; strength: number; age: number }[];
  private head = 0;
  private count = 0;

  constructor(
    private readonly length = 90,
    private readonly life = 1.5,
    private readonly width = 0.16,
  ) {
    this.points = Array.from({ length }, () => ({ pos: new Vector3(), strength: 0, age: 0 }));
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(length * 6), 3).setUsage(DynamicDrawUsage));
    g.setAttribute('aAlpha', new BufferAttribute(new Float32Array(length * 4), 2).setUsage(DynamicDrawUsage));
    const index: number[] = [];
    for (let i = 0; i + 1 < length; i++) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    g.setIndex(index);
    this.mesh = new Mesh(
      g,
      new ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: DoubleSide,
        uniforms: { ...atmosphere },
        vertexShader: /* glsl */ `
          attribute vec2 aAlpha;
          varying vec2 vAlpha;
          varying vec3 vWorld;
          void main() {
            vAlpha = aAlpha;
            vWorld = position;
            gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
          }`,
        fragmentShader: /* glsl */ `
          varying vec2 vAlpha;
          varying vec3 vWorld;
          ${ATMOSPHERE_GLSL}
          void main() {
            float soft = 1.0 - vAlpha.y * vAlpha.y;
            gl_FragColor = vec4(applyAtmosphere(uCloudLit * 1.1 + uSunColor * 0.15, vWorld), vAlpha.x * soft);
          }`,
      }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 7;
  }

  add(pos: Vector3, strength: number): void {
    const p = this.points[this.head];
    p.pos.copy(pos);
    p.strength = strength;
    p.age = 0;
    this.head = (this.head + 1) % this.length;
    this.count = Math.min(this.count + 1, this.length);
  }

  update(camera: Vector3, dt: number): void {
    const position = this.mesh.geometry.getAttribute('position') as BufferAttribute;
    const alpha = this.mesh.geometry.getAttribute('aAlpha') as BufferAttribute;
    let any = false;
    for (let i = 0; i < this.length; i++) {
      // Newest first; unused slots collapse onto the last real point.
      const at = (n: number): number => (this.head - 1 - Math.min(n, Math.max(this.count - 1, 0)) + this.length * 2) % this.length;
      const p = this.points[at(i)];
      if (i < this.count) p.age += dt;
      const before = this.points[at(Math.max(i - 1, 0))];
      const after = this.points[at(i + 1)];
      along.subVectors(before.pos, after.pos);
      view.subVectors(camera, p.pos);
      side.crossVectors(along, view);
      const l = side.length();
      const w = this.width * (1 + p.age * 2.2);
      if (l > 1e-6) side.multiplyScalar(w / l);
      const a = i < this.count ? p.strength * clamp(1 - p.age / this.life, 0, 1) ** 1.4 : 0;
      any ||= a > 0.005;
      position.setXYZ(i * 2, p.pos.x + side.x, p.pos.y + side.y, p.pos.z + side.z);
      position.setXYZ(i * 2 + 1, p.pos.x - side.x, p.pos.y - side.y, p.pos.z - side.z);
      alpha.setXY(i * 2, a, 1);
      alpha.setXY(i * 2 + 1, a, -1);
    }
    this.mesh.visible = any;
    position.needsUpdate = true;
    alpha.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
