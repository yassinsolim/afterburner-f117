import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DataTexture,
  FloatType,
  LinearFilter,
  Mesh,
  RedFormat,
  ShaderMaterial,
  Vector2,
  Vector4,
} from 'three';
import { ATMOSPHERE_GLSL, atmosphere } from '../render/atmosphere';
import { noiseTexture } from '../render/noise';
import type { CarrierPlace } from '../missions/missions';
import type { Terrain } from './terrain';

const RINGS = 150;
const SPOKES = 220;
const NEAR = 6;
const FAR = 70000;

/** Disc with rings that grow with distance, so triangles stay about the same size on screen. */
function discGeometry(): BufferGeometry {
  const position = new Float32Array((RINGS * SPOKES + 1) * 3);
  const index: number[] = [];
  for (let r = 0; r < RINGS; r++) {
    const radius = NEAR * (FAR / NEAR) ** (r / (RINGS - 1));
    for (let s = 0; s < SPOKES; s++) {
      const a = ((s + (r % 2) * 0.5) / SPOKES) * Math.PI * 2;
      const i = 1 + r * SPOKES + s;
      position[i * 3] = Math.cos(a) * radius;
      position[i * 3 + 2] = Math.sin(a) * radius;
      const next = 1 + r * SPOKES + ((s + 1) % SPOKES);
      if (r === 0) index.push(0, next, i);
      else {
        const inner = i - SPOKES;
        const innerNext = next - SPOKES;
        if (r % 2 === 1) index.push(inner, innerNext, i, innerNext, next, i);
        else index.push(inner, next, i, inner, innerNext, next);
      }
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(position, 3));
  g.setIndex(index);
  return g;
}

/** Terrain height baked for shallow water and surf. */
function depthMap(terrain: Terrain, extent: number, size: number): DataTexture {
  const data = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      data[y * size + x] = terrain.height(((x + 0.5) / size - 0.5) * extent, ((y + 0.5) / size - 0.5) * extent);
    }
  }
  const t = new DataTexture(data, size, size, RedFormat, FloatType);
  t.magFilter = t.minFilter = LinearFilter;
  t.needsUpdate = true;
  return t;
}

export interface OceanOptions {
  water: number;
  shallow: number;
  /** Bakes the shoreline of this terrain over a square of `extent` metres. */
  shore?: { terrain: Terrain; extent: number };
  carrier?: CarrierPlace | null;
  /** Wave layers in the fragment shader. */
  detail: number;
}

export class Ocean {
  readonly mesh: Mesh<BufferGeometry, ShaderMaterial>;
  private readonly depth: DataTexture | null;

  constructor(o: OceanOptions) {
    this.depth = o.shore ? depthMap(o.shore.terrain, o.shore.extent, 640) : null;
    this.mesh = new Mesh(
      discGeometry(),
      new ShaderMaterial({
        uniforms: {
          ...atmosphere,
          uNoise: noiseTexture,
          uWater: { value: new Color(o.water) },
          uShallow: { value: new Color(o.shallow) },
          uDepth: { value: this.depth },
          uExtent: { value: o.shore?.extent ?? 0 },
          uCarrier: { value: o.carrier ? new Vector4(o.carrier.x, o.carrier.z, 1, 0) : new Vector4() },
          uDrift: { value: new Vector2() },
        },
        defines: { LAYERS: o.detail },
        vertexShader: /* glsl */ `
          varying vec3 vWorld;
          uniform float uTime;
          uniform vec2 uDrift;
          void main() {
            vec3 p = (modelMatrix * vec4(position, 1.0)).xyz;
            vec2 q = p.xz + uDrift;
            float near = 1.0 - smoothstep(500.0, 2600.0, distance(p.xz, cameraPosition.xz));
            p.y += near * (sin(dot(q, vec2(0.021, 0.013)) + uTime * 0.9) * 0.9
              + sin(dot(q, vec2(-0.017, 0.034)) + uTime * 1.25) * 0.55
              + sin(dot(q, vec2(0.061, -0.029)) + uTime * 1.9) * 0.25);
            vWorld = p;
            gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
          }`,
        fragmentShader: /* glsl */ `
          varying vec3 vWorld;
          uniform sampler2D uNoise, uDepth;
          uniform vec3 uWater, uShallow;
          uniform float uExtent;
          uniform vec4 uCarrier;
          uniform vec2 uDrift;
          ${ATMOSPHERE_GLSL}

          // Sum of sharp-crested directional waves: height in x, slope in yz.
          vec3 waves(vec2 p, float dist) {
            float freq = 0.018, amp = 1.0, speed = 0.9, angle = 0.4;
            vec3 sum = vec3(0.0);
            vec2 warp = vec2(0.0);
            for (int i = 0; i < LAYERS; i++) {
              // Layers finer than a pixel turn into roughness further down.
              float keep = 1.0 - smoothstep(0.25, 1.0, dist * freq * 0.0032);
              vec2 dir = vec2(cos(angle), sin(angle));
              float phase = dot(p + warp, dir) * freq + uTime * speed;
              float w = exp(sin(phase) - 1.0);
              float slope = w * cos(phase) * freq * amp;
              sum += keep * vec3(w * amp, dir * slope);
              warp -= dir * w * cos(phase) * amp * 1.4 * keep;
              freq *= 1.42;
              amp *= 0.71;
              speed *= 1.13;
              angle += 2.399;
            }
            return sum;
          }

          void main() {
            vec3 toCam = cameraPosition - vWorld;
            float dist = length(toCam);
            vec3 v = toCam / dist;
            vec2 p = vWorld.xz + uDrift;
            vec4 gust = texture2D(uNoise, p * 0.00021 + uTime * 0.0009);
            vec3 w = waves(p, dist);
            float steep = mix(1.1, 2.3, gust.r);
            vec3 n = normalize(vec3(-w.y * steep * 2.4, 1.0, -w.z * steep * 2.4));
            // Seen at a low angle only the facing slopes show.
            float grazing = clamp(v.y, 0.0, 1.0);
            n = normalize(mix(vec3(0.0, 1.0, 0.0), n, mix(0.45, 1.0, smoothstep(0.0, 0.25, grazing))));

            float facing = max(dot(n, v), 0.0);
            float fresnel = 0.02 + 0.98 * pow(1.0 - facing, 5.0);
            fresnel = min(fresnel, 0.72);
            vec3 r = reflect(-v, n);
            r.y = abs(r.y) + 0.015;
            vec3 mirror = skyBase(normalize(r));

            float ground = -60.0;
            if (uExtent > 0.0) {
              vec2 uv = vWorld.xz / uExtent + 0.5;
              if (uv.x > 0.0 && uv.x < 1.0 && uv.y > 0.0 && uv.y < 1.0) ground = texture2D(uDepth, uv).r;
            }
            float shallow = exp(min(ground, 0.0) * 0.1);
            float day = 1.0 - uNight * 0.82;
            vec3 body = mix(uWater, uShallow, shallow * 0.85);
            // Light through the crests.
            body += uShallow * smoothstep(0.9, 2.4, w.x) * 0.16 * (0.3 + 0.7 * day);
            body *= 0.35 + 0.9 * max(uSunDir.y, 0.15) + 0.35 * day;
            vec3 c = mix(body, mirror, fresnel);

            // Glitter: wide and soft far away, sharp close by.
            vec3 h = normalize(v + uSunDir);
            float gloss = mix(900.0, 110.0, smoothstep(200.0, 9000.0, dist));
            float spec = pow(max(dot(n, h), 0.0), gloss) * (gloss + 8.0) * 0.011;
            c += uSunColor * spec * mix(1.0, 0.12, uNight) * (0.5 + gust.g);

            vec4 f = texture2D(uNoise, p * 0.021 + uTime * 0.004);
            vec4 g = texture2D(uNoise, p * 0.0063 - uTime * 0.002);
            float foam = smoothstep(1.75, 2.7, w.x * (0.5 + gust.b * 0.9)) * smoothstep(0.5, 0.85, f.r * 0.55 + g.b * 0.45) * 0.6;
            float surge = 0.5 + 0.5 * sin(uTime * 0.7 + ground * 0.55 + g.r * 9.0);
            foam += smoothstep(-9.0, -0.5, ground) * smoothstep(0.35, 0.7, f.g * 0.6 + surge * 0.45);
            if (uCarrier.z > 0.0) {
              vec2 rel = vWorld.xz - uCarrier.xy;
              float behind = rel.y - 150.0;
              float width = 24.0 + max(behind, 0.0) * 0.09;
              float wake = exp(-max(behind, 0.0) / 900.0) * step(0.0, behind) * (1.0 - smoothstep(width * 0.7, width, abs(rel.x)));
              float hull = (1.0 - smoothstep(0.0, 14.0, abs(abs(rel.x) - 24.0))) * step(abs(rel.y), 165.0) * 0.8;
              foam += max(wake, hull) * smoothstep(0.25, 0.65, f.r * 0.5 + g.g * 0.5);
            }
            foam = clamp(foam, 0.0, 1.0);
            vec3 foamColor = mix(uHorizon * 0.5 + uSunColor * 0.5, vec3(0.02, 0.55, 0.62), uNight);
            c = mix(c, foamColor, foam * mix(0.75, 0.35, uNight));
            gl_FragColor = vec4(applyAtmosphere(c, vWorld), 1.0);
          }`,
      }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -50;
  }

  /** Scrolls the water under a scene that stays in place. */
  drift(x: number, z: number): void {
    (this.mesh.material.uniforms.uDrift.value as Vector2).set(x, z);
  }

  follow(x: number, z: number): void {
    this.mesh.position.set(x, 0, z);
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.depth?.dispose();
  }
}
