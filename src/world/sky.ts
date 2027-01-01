import {
  BackSide,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  PlaneGeometry,
  ShaderMaterial,
  SphereGeometry,
  type Vector3,
} from 'three';
import { seeded } from '../core/math';
import { ATMOSPHERE_GLSL, atmosphere } from '../render/atmosphere';
import { noiseTexture } from '../render/noise';

/** Dome with the sun or moon, stars and a thin high cloud layer. Drawn first, without depth. */
export function createSkyDome(): Mesh {
  const mesh = new Mesh(
    new SphereGeometry(1, 48, 32),
    new ShaderMaterial({
      side: BackSide,
      depthTest: false,
      depthWrite: false,
      uniforms: { ...atmosphere, uNoise: noiseTexture },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = position;
          // On the far plane, so the near plane never cuts the dome.
          gl_Position = (projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0)).xyww;
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vDir;
        uniform sampler2D uNoise;
        ${ATMOSPHERE_GLSL}
        float hash(vec3 p) {
          p = fract(p * 0.3183099 + 0.1);
          p *= 17.0;
          return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
        }
        void main() {
          vec3 d = normalize(vDir);
          vec3 c = skyBase(d);
          float s = dot(d, uSunDir);
          if (uNight > 0.05) {
            vec3 g = d * 210.0;
            vec3 cell = floor(g);
            float r = hash(cell);
            float star = smoothstep(0.5, 0.0, length(fract(g) - 0.5)) * step(0.9875, r);
            float twinkle = 0.7 + 0.3 * sin(uTime * 3.0 + r * 900.0);
            float band = texture2D(uNoise, d.xz * 0.6 + d.y).r;
            c += star * twinkle * vec3(0.8, 0.92, 1.0) * uNight * smoothstep(0.02, 0.3, d.y) * 1.6;
            c += vec3(0.05, 0.08, 0.13) * uNight * smoothstep(0.55, 1.0, band) * smoothstep(0.1, 0.5, d.y) * 0.5;
          }
          // Sun disc by day, a cratered moon at night.
          float disc = smoothstep(0.99986, 0.99993, s);
          float moon = smoothstep(0.99962, 0.99968, s);
          float face = 0.65 + 0.35 * texture2D(uNoise, (d.xy - uSunDir.xy) * 14.0).g;
          float night = step(0.5, uNight);
          c += uSunColor * disc * 26.0 * (1.0 - night);
          c = mix(c, vec3(0.82, 0.9, 1.0) * 1.9 * face, moon * night);

          if (d.y > 0.015) {
            vec2 p = d.xz / (d.y + 0.06);
            vec2 wind = vec2(uTime * 0.0006, uTime * 0.0003);
            float a = texture2D(uNoise, p * vec2(0.045, 0.1) + wind).r;
            float b = texture2D(uNoise, p * vec2(0.16, 0.34) + a * 0.25 + wind * 2.0).g;
            float cover = smoothstep(0.52, 0.95, a * 0.68 + b * 0.42);
            vec3 lit = mix(uCloudShade, uCloudLit, 0.35 + 0.65 * pow(max(s, 0.0), 2.0));
            lit += uGlow * pow(max(s, 0.0), 18.0) * 0.9 * (1.0 - uNight);
            c = mix(c, lit, cover * 0.62 * smoothstep(0.015, 0.2, d.y));
          }
          gl_FragColor = vec4(c, 1.0);
        }`,
    }),
  );
  mesh.renderOrder = -100;
  mesh.frustumCulled = false;
  return mesh;
}

/** Cumulus made of lit puffs that can be flown through. One draw call, sorted far to near. */
export class Clouds {
  readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private readonly source: Float32Array;
  private readonly shade: Float32Array;
  private readonly side: Float32Array;
  private readonly order: number[];
  private readonly distance: Float32Array;
  private frame = 0;

  constructor(seed: number, clusters: number, extent: number, base: number) {
    const rand = seeded(seed);
    const puffs: number[] = [];
    const shades: number[] = [];
    const sides: number[] = [];
    for (let c = 0; c < clusters; c++) {
      const a = rand() * Math.PI * 2;
      const r = Math.sqrt(rand()) * extent;
      const cx = Math.sin(a) * r;
      const cz = Math.cos(a) * r;
      const width = 260 + rand() ** 2 * 900;
      const height = width * (0.28 + rand() * 0.4);
      const y = base + rand() * 700;
      const count = 16 + Math.floor((width / 1160) * 14);
      for (let i = 0; i < count; i++) {
        const t = rand() * Math.PI * 2;
        const q = Math.sqrt(rand());
        // Wide flat bottom, piled up in the middle.
        const up = rand() * (1 - q * q);
        const size = width * (0.34 + 0.34 * rand()) * (1 - 0.4 * q);
        puffs.push(cx + Math.cos(t) * q * width, y + up * height + size * 0.25, cz + Math.sin(t) * q * width * 0.8, size);
        shades.push(0.35 + 0.65 * up + 0.12 * (rand() - 0.5), rand());
        // Which way this part of the cloud faces, for light across the whole cloud instead of per puff.
        sides.push(Math.cos(t) * q, up * 1.3 - 0.25, Math.sin(t) * q);
      }
    }
    this.source = Float32Array.from(puffs);
    this.shade = Float32Array.from(shades);
    this.side = Float32Array.from(sides);
    const n = puffs.length / 4;
    this.order = Array.from({ length: n }, (_, i) => i);
    this.distance = new Float32Array(n);

    const quad = new PlaneGeometry(2, 2);
    const g = new InstancedBufferGeometry();
    g.index = quad.index;
    g.setAttribute('position', quad.getAttribute('position'));
    g.setAttribute('aPuff', new InstancedBufferAttribute(new Float32Array(n * 4), 4));
    g.setAttribute('aShade', new InstancedBufferAttribute(new Float32Array(n * 2), 2));
    g.setAttribute('aSide', new InstancedBufferAttribute(new Float32Array(n * 3), 3));
    g.instanceCount = n;
    this.mesh = new Mesh(
      g,
      new ShaderMaterial({
        transparent: true,
        depthWrite: false,
        uniforms: { ...atmosphere, uNoise: noiseTexture },
        vertexShader: /* glsl */ `
          attribute vec4 aPuff;
          attribute vec2 aShade;
          attribute vec3 aSide;
          varying vec2 vUv, vShade;
          varying vec3 vWorld, vRight, vUp, vSide;
          varying float vNear;
          void main() {
            vSide = aSide;
            vUv = position.xy;
            vShade = aShade;
            vRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
            vUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
            vWorld = aPuff.xyz + (vRight * position.x + vUp * position.y) * aPuff.w;
            float dist = distance(cameraPosition, aPuff.xyz);
            vNear = smoothstep(aPuff.w * 0.15, aPuff.w * 1.3, dist);
            gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
          }`,
        fragmentShader: /* glsl */ `
          varying vec2 vUv, vShade;
          varying vec3 vWorld, vRight, vUp, vSide;
          varying float vNear;
          uniform sampler2D uNoise;
          ${ATMOSPHERE_GLSL}
          void main() {
            float r = length(vUv);
            if (r > 1.0) discard;
            vec2 q = vUv * 0.16 + vShade.y * 7.0;
            vec4 n = texture2D(uNoise, q + uTime * 0.0004);
            vec4 m = texture2D(uNoise, q * 2.7 + n.rg * 0.12);
            vec4 k = texture2D(uNoise, q * 6.1 + m.rg * 0.1);
            float body = (1.0 - r) * 1.5 - 1.05 * (n.r * 0.5 + m.g * 0.32 + k.b * 0.18);
            float density = smoothstep(0.0, 0.85, body);
            if (density < 0.01) discard;
            vec2 b = vUv + (vec2(n.g, m.r) - 0.5) * 0.9;
            vec3 facing = normalize(cameraPosition - vWorld);
            vec3 normal = normalize(vSide * 1.5 + (vRight * b.x + vUp * b.y) * 0.55 + facing * 0.3);
            float sun = clamp(dot(normal, uSunDir) * 0.55 + 0.45, 0.0, 1.0);
            float lit = sun * mix(0.35, 1.0, vShade.x) * (0.72 + 0.4 * m.b);
            float toward = max(dot(-facing, uSunDir), 0.0);
            vec3 c = mix(uCloudShade * 0.85, uCloudLit * 1.25, lit);
            // Thin edges glow when the sun is behind them.
            c += uSunColor * pow(toward, 10.0) * (0.35 + 0.65 * vShade.x) * 0.5 * (1.0 - uNight * 0.7);
            c = applyAtmosphere(c, vWorld);
            gl_FragColor = vec4(c, density * 0.8 * vNear);
          }`,
      }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
  }

  update(camera: Vector3): void {
    // Order changes slowly; a fresh sort every few frames is enough.
    if (this.frame++ % 6 !== 0) return;
    const { source, shade, side, order, distance } = this;
    for (let i = 0; i < distance.length; i++) {
      distance[i] =
        (source[i * 4] - camera.x) ** 2 + (source[i * 4 + 1] - camera.y) ** 2 + (source[i * 4 + 2] - camera.z) ** 2;
    }
    order.sort((a, b) => distance[b] - distance[a]);
    const puff = this.mesh.geometry.getAttribute('aPuff') as InstancedBufferAttribute;
    const facing = this.mesh.geometry.getAttribute('aSide') as InstancedBufferAttribute;
    const tone = this.mesh.geometry.getAttribute('aShade') as InstancedBufferAttribute;
    for (let i = 0; i < order.length; i++) {
      const o = order[i];
      puff.setXYZW(i, source[o * 4], source[o * 4 + 1], source[o * 4 + 2], source[o * 4 + 3]);
      facing.setXYZ(i, side[o * 3], side[o * 3 + 1], side[o * 3 + 2]);
      tone.setXY(i, shade[o * 2], shade[o * 2 + 1]);
    }
    puff.needsUpdate = true;
    tone.needsUpdate = true;
    facing.needsUpdate = true;
  }
}
