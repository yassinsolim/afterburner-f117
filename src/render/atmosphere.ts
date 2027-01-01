import { Color, type Material, Vector3 } from 'three';
import { DEG } from '../core/math';
import type { SkyId } from '../missions/missions';

/**
 * One analytic sky shared by everything: the dome draws it, water reflects it and distance fades into
 * it, so the horizon has no seam.
 */
interface Palette {
  /** Elevation and compass azimuth of the sun or moon, degrees. */
  elevation: number;
  azimuth: number;
  zenith: number;
  mid: number;
  horizon: number;
  glow: number;
  light: number;
  lightPower: number;
  /** Strength of the sky as a light source. */
  ambient: number;
  fog: number;
  night: number;
  water: number;
  shallow: number;
  cloudLit: number;
  cloudShade: number;
  exposure: number;
}

const PALETTES: Record<SkyId, Palette> = {
  golden: {
    elevation: 13,
    azimuth: -34,
    zenith: 0x1d4f95,
    mid: 0x6f9cc4,
    horizon: 0xf0bd85,
    glow: 0xffa24a,
    light: 0xffc48a,
    lightPower: 4.6,
    ambient: 0.75,
    fog: 0.000046,
    night: 0,
    water: 0x04283c,
    shallow: 0x1f9a94,
    cloudLit: 0xffe2bd,
    cloudShade: 0x7288a8,
    exposure: 0.86,
  },
  sunset: {
    elevation: 9,
    azimuth: -18,
    zenith: 0x1b2258,
    mid: 0x8d4b74,
    horizon: 0xff8a45,
    glow: 0xff6a22,
    light: 0xff9c5c,
    lightPower: 4.8,
    ambient: 0.85,
    fog: 0.00006,
    night: 0.12,
    water: 0x10202e,
    shallow: 0x35686a,
    cloudLit: 0xffa878,
    cloudShade: 0x5a4470,
    exposure: 0.9,
  },
  midnight: {
    elevation: 31,
    azimuth: -28,
    zenith: 0x01040d,
    mid: 0x04121f,
    horizon: 0x0d3340,
    glow: 0x3f7f96,
    light: 0xa9d4ff,
    lightPower: 1.5,
    ambient: 1.1,
    fog: 0.00005,
    night: 1,
    water: 0x010910,
    shallow: 0x0a5a5c,
    cloudLit: 0x5d7f94,
    cloudShade: 0x0a1722,
    exposure: 1.25,
  },
};

export const atmosphere = {
  uSunDir: { value: new Vector3(0, 1, 0) },
  uSunColor: { value: new Color() },
  uZenith: { value: new Color() },
  uMid: { value: new Color() },
  uHorizon: { value: new Color() },
  uGlow: { value: new Color() },
  uCloudLit: { value: new Color() },
  uCloudShade: { value: new Color() },
  uFog: { value: 0 },
  uNight: { value: 0 },
  uTime: { value: 0 },
};

/** Points the shared uniforms at a time of day and returns the rest of its settings. */
export function setSky(id: SkyId): Palette {
  const p = PALETTES[id];
  const a = p.azimuth * DEG;
  const e = p.elevation * DEG;
  atmosphere.uSunDir.value.set(Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e));
  atmosphere.uSunColor.value.set(p.light);
  atmosphere.uZenith.value.set(p.zenith);
  atmosphere.uMid.value.set(p.mid);
  atmosphere.uHorizon.value.set(p.horizon);
  atmosphere.uGlow.value.set(p.glow);
  atmosphere.uCloudLit.value.set(p.cloudLit);
  atmosphere.uCloudShade.value.set(p.cloudShade);
  atmosphere.uFog.value = p.fog;
  atmosphere.uNight.value = p.night;
  return p;
}

export const ATMOSPHERE_GLSL = /* glsl */ `
uniform vec3 uSunDir, uSunColor, uZenith, uMid, uHorizon, uGlow, uCloudLit, uCloudShade;
uniform float uFog, uNight, uTime;

vec3 skyBase(vec3 d) {
  float h = max(d.y, 0.0);
  float s = max(dot(d, uSunDir), 0.0);
  vec3 c = mix(uHorizon, uMid, 1.0 - exp(-h * 7.5));
  c = mix(c, uZenith, 1.0 - exp(-h * 2.7));
  // The side of the sky away from the sun is duller.
  float away = 0.5 - 0.5 * dot(normalize(d.xz + 1e-5), normalize(uSunDir.xz));
  c = mix(c, mix(uMid, uZenith, 0.35), away * 0.55 * exp(-h * 3.0) * (1.0 - uNight * 0.6));
  float day = 1.0 - uNight * 0.75;
  c += uGlow * (pow(s, 5.0) * 0.34 * exp(-h * 2.5) + pow(s, 40.0) * 0.55 + pow(s, 420.0) * 1.1) * day;
  return c;
}

// Exponential haze that thins with height, towards the sky colour behind it.
vec3 applyAtmosphere(vec3 color, vec3 world) {
  vec3 v = world - cameraPosition;
  float dist = length(v);
  vec3 d = v / max(dist, 0.001);
  float k = 1.0 / 1900.0;
  float fall = d.y * dist * k;
  float column = abs(fall) < 0.001 ? 1.0 : (1.0 - exp(-fall)) / fall;
  float amount = 1.0 - exp(-uFog * dist * exp(-max(cameraPosition.y, 0.0) * k) * column);
  return mix(color, skyBase(normalize(vec3(d.x, max(d.y, 0.012), d.z))), clamp(amount, 0.0, 1.0));
}
`;

interface Injection {
  /** Extra uniforms for the two snippets. */
  uniforms?: Record<string, { value: unknown }>;
  /** Fragment declarations. */
  head?: string;
  /** Runs after the base colour is known; may change `diffuseColor` and use `vWorld`, `vWorldNormal`, `vLocal`. */
  color?: string;
  /** Runs after `roughnessFactor`, `metalnessFactor` and the view-space `normal` are known. */
  surface?: string;
  key: string;
}

/** Adds haze, and optionally procedural surface code, to a standard material. */
export function withAtmosphere<M extends Material>(material: M, inject: Injection = { key: 'plain' }): M {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, atmosphere, inject.uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWorld, vWorldNormal, vLocal;')
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vec4 placed = vec4(transformed, 1.0);
        vec3 placedNormal = objectNormal;
        #ifdef USE_INSTANCING
          placed = instanceMatrix * placed;
          placedNormal = mat3(instanceMatrix) * placedNormal;
        #endif
        vLocal = position;
        vWorld = (modelMatrix * placed).xyz;
        vWorldNormal = mat3(modelMatrix) * placedNormal;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>\nvarying vec3 vWorld, vWorldNormal, vLocal;\n${ATMOSPHERE_GLSL}\n${inject.head ?? ''}`,
      )
      .replace('#include <color_fragment>', `#include <color_fragment>\n${inject.color ?? ''}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${inject.surface ?? ''}`)
      .replace(
        '#include <opaque_fragment>',
        '#include <opaque_fragment>\ngl_FragColor.rgb = applyAtmosphere(gl_FragColor.rgb, vWorld);',
      );
  };
  material.customProgramCacheKey = () => `atmosphere-${inject.key}`;
  return material;
}
