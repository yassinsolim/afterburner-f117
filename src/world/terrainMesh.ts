import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
} from 'three';
import { seeded, smoothstep } from '../core/math';
import { withAtmosphere } from '../render/atmosphere';
import { noiseTexture } from '../render/noise';
import { Archipelago, Canyon, type Island } from './terrain';

const HEAD = /* glsl */ `
uniform sampler2D uNoise;
vec3 bump(vec2 p, float scale, float strength) {
  const float e = 1.0 / 256.0;
  float a = texture2D(uNoise, p * scale).r;
  float b = texture2D(uNoise, p * scale + vec2(e, 0.0)).r;
  float c = texture2D(uNoise, p * scale + vec2(0.0, e)).r;
  return vec3(a - b, 0.0, a - c) * strength;
}`;

/** Shared tail: bends the normal with the noise so that flat triangles look like rock. */
const ROUGHEN = /* glsl */ `
float near = 1.0 - smoothstep(600.0, 5000.0, distance(cameraPosition, vWorld));
vec3 relief = bump(wrapped, 0.0045, 5.0) + bump(wrapped, 0.031, 2.6) * near;
normal = normalize(normal + mat3(viewMatrix) * relief * 0.8);
roughnessFactor = 0.94;
`;

const islandMaterial = (): MeshStandardMaterial =>
  withAtmosphere(new MeshStandardMaterial({ roughness: 1 }), {
    key: 'island',
    uniforms: { uNoise: noiseTexture },
    head: HEAD,
    color: /* glsl */ `
      vec2 wrapped = vWorld.xz + vWorld.y * vec2(0.83, 0.56);
      vec4 broad = texture2D(uNoise, wrapped * 0.0013);
      vec4 fine = texture2D(uNoise, wrapped * 0.016);
      float up = normalize(vWorldNormal).y;
      vec3 rock = mix(vec3(0.15, 0.125, 0.11), vec3(0.34, 0.28, 0.225), fine.r * 0.7 + broad.g * 0.3);
      rock *= 0.78 + 0.3 * sin(vWorld.y * 0.16 + broad.r * 11.0);
      vec3 green = mix(vec3(0.045, 0.085, 0.022), vec3(0.15, 0.17, 0.05), fine.g * 0.55 + broad.b * 0.45);
      vec3 sand = mix(vec3(0.55, 0.44, 0.28), vec3(0.74, 0.63, 0.43), fine.b);
      float lush = smoothstep(0.6, 0.78, up + (fine.r - 0.5) * 0.28) * (1.0 - smoothstep(380.0, 620.0, vWorld.y + broad.r * 200.0));
      vec3 ground = mix(rock, green, lush);
      ground = mix(mix(sand * 0.5, sand, smoothstep(0.0, 3.0, vWorld.y)), ground, smoothstep(6.0, 15.0, vWorld.y + (fine.g - 0.5) * 12.0));
      diffuseColor.rgb = ground;`,
    surface: ROUGHEN,
  });

const canyonMaterial = (): MeshStandardMaterial =>
  withAtmosphere(new MeshStandardMaterial({ roughness: 1 }), {
    key: 'canyon',
    uniforms: { uNoise: noiseTexture },
    head: HEAD,
    color: /* glsl */ `
      vec2 wrapped = vWorld.xz + vWorld.y * vec2(0.83, 0.56);
      vec4 broad = texture2D(uNoise, wrapped * 0.0011);
      vec4 fine = texture2D(uNoise, wrapped * 0.014);
      float up = normalize(vWorldNormal).y;
      // Sediment layers, slightly tilted and broken.
      float layer = vWorld.y * 0.0085 + broad.r * 0.5 + vWorld.x * 0.00012;
      float band = texture2D(uNoise, vec2(layer, 0.37)).g;
      float thin = texture2D(uNoise, vec2(layer * 3.1, 0.71)).b;
      vec3 rock = mix(vec3(0.33, 0.15, 0.085), vec3(0.58, 0.31, 0.17), band * 0.6 + broad.b * 0.4);
      rock = mix(rock, vec3(0.78, 0.5, 0.3), smoothstep(0.5, 0.85, thin) * smoothstep(0.35, 0.65, broad.g) * 0.5);
      rock *= 0.7 + 0.5 * fine.r;
      // Dark streaks down the cliffs.
      float streak = texture2D(uNoise, vec2((vWorld.x + vWorld.z) * 0.013, vWorld.y * 0.0012)).a;
      rock *= mix(1.0, 0.62, smoothstep(0.55, 0.85, streak) * (1.0 - up));
      vec3 dust = mix(vec3(0.5, 0.26, 0.13), vec3(0.66, 0.4, 0.22), fine.g);
      vec3 scrub = vec3(0.16, 0.15, 0.06);
      dust = mix(dust, scrub, smoothstep(0.6, 0.8, fine.b) * 0.5);
      vec3 ground = mix(rock, dust, smoothstep(0.72, 0.92, up + (fine.r - 0.5) * 0.15));
      diffuseColor.rgb = mix(ground * vec3(0.42, 0.45, 0.42), ground, smoothstep(0.0, 5.0, vWorld.y));`,
    surface: ROUGHEN,
  });

function gridGeometry(columns: number, rows: number, vertex: (c: number, r: number, out: Vector3) => void): BufferGeometry {
  const position = new Float32Array(columns * rows * 3);
  const index = new Uint32Array((columns - 1) * (rows - 1) * 6);
  const p = new Vector3();
  let k = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      vertex(c, r, p);
      p.toArray(position, (r * columns + c) * 3);
      if (c === columns - 1 || r === rows - 1) continue;
      const a = r * columns + c;
      const b = a + columns;
      index[k++] = a;
      index[k++] = b;
      index[k++] = a + 1;
      index[k++] = a + 1;
      index[k++] = b;
      index[k++] = b + 1;
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(position, 3));
  g.setIndex(new BufferAttribute(index, 1));
  g.computeVertexNormals();
  return g;
}

/** Polar grid around an island's centre, dense where the relief is. */
function islandGeometry(field: Archipelago, s: Island): BufferGeometry {
  const spokes = Math.round(Math.min(260, 110 + s.radius * 0.1));
  const rings = Math.round(Math.min(150, 60 + s.radius * 0.055));
  const reach = s.radius * 1.42;
  return gridGeometry(spokes + 1, rings, (c, r, out) => {
    const a = ((c % spokes) / spokes) * Math.PI * 2;
    const d = (r / (rings - 1)) * reach;
    const x = s.x + Math.cos(a) * d;
    const z = s.z - Math.sin(a) * d;
    out.set(x - s.x, field.height(x, z), z - s.z);
  });
}

const CANYON_START = 3200;
const CANYON_END = -26500;
const CHUNKS = 14;

/** Distances from the centre line, right to left so that the triangles face up: fine on the walls, coarse on the plateau. */
function canyonColumns(): number[] {
  const side: number[] = [14, 26, 36, 48, 62, 78, 92, 104];
  for (let d = 112; d <= 400; d += 7) side.push(d);
  for (let d = 430; d < 12000; d *= 1.16) side.push(d);
  return [...[...side].reverse(), 0, ...side.map((d) => -d)];
}

function canyonGeometry(field: Canyon, from: number, to: number, columns: number[]): BufferGeometry {
  const rows = Math.round((from - to) / 20) + 1;
  return gridGeometry(columns.length, rows, (c, r, out) => {
    const along = from + ((to - from) * r) / (rows - 1);
    const u = columns[c];
    const slope = field.slope(along);
    // Lean the rows with the bend only near the canyon, or they would cross far out.
    const len = Math.hypot(1, slope);
    const lean = 1 - smoothstep(300, 1400, Math.abs(u));
    const x = field.centre(along) + (u / len) * (1 + (len * len - 1) * (1 - lean));
    const z = along - (u / len) * slope * lean;
    out.set(x, field.height(x, z), z);
  });
}

const up = new Vector3(0, 1, 0);

/** Scatters squashed low-poly blobs: trees on islands, scrub and boulders in the desert. */
function scatter(
  spots: { pos: Vector3; size: number; tall: number; color: Color }[],
  key: string,
): InstancedMesh {
  const material = withAtmosphere(new MeshStandardMaterial({ roughness: 1, flatShading: true }), { key });
  const mesh = new InstancedMesh(new IcosahedronGeometry(1, 1), material, spots.length);
  const m = new Matrix4();
  const q = new Quaternion();
  const scale = new Vector3();
  spots.forEach((s, i) => {
    q.setFromAxisAngle(up, i * 2.4);
    m.compose(s.pos, q, scale.set(s.size, s.size * s.tall, s.size));
    mesh.setMatrixAt(i, m);
    mesh.setColorAt(i, s.color);
  });
  mesh.computeBoundingSphere();
  return mesh;
}

export function createTerrainMesh(field: Archipelago | Canyon, density: number): Group {
  const group = new Group();
  const rand = seeded(41);
  if (field instanceof Archipelago) {
    const material = islandMaterial();
    const total = field.islands.reduce((n, s) => n + s.radius, 0);
    for (const s of field.islands) {
      const mesh = new Mesh(islandGeometry(field, s), material);
      mesh.position.set(s.x, 0, s.z);
      group.add(mesh);
      // One instanced mesh per island, so the ones out of view are culled.
      const spots = [];
      const wanted = Math.round((7000 * density * s.radius) / total);
      for (let tries = 0; spots.length < wanted && tries < wanted * 6; tries++) {
        const a = rand() * Math.PI * 2;
        const d = Math.sqrt(rand()) * s.radius;
        const x = s.x + Math.cos(a) * d;
        const z = s.z + Math.sin(a) * d;
        const y = field.height(x, z);
        const steep = Math.hypot(field.height(x + 6, z) - y, field.height(x, z + 6) - y) / 6;
        if (y < 9 || y > 420 || steep > 0.7) continue;
        if (field.pads.some((p) => Math.hypot(p.x - x, p.z - z) < p.radius * 1.3)) continue;
        const size = 3 + rand() * 4.5;
        const tone = 0.5 + rand() * 0.7;
        spots.push({
          pos: new Vector3(x, y + size * 0.6, z),
          size,
          tall: 0.8 + rand() * 0.7,
          color: new Color(0.05 * tone, 0.1 * tone, 0.028 * tone),
        });
      }
      if (spots.length > 0) group.add(scatter(spots, 'foliage'));
    }
    return group;
  }
  const material = canyonMaterial();
  const columns = canyonColumns();
  const length = (CANYON_START - CANYON_END) / CHUNKS;
  for (let i = 0; i < CHUNKS; i++) {
    const from = CANYON_START - i * length;
    group.add(new Mesh(canyonGeometry(field, from, from - length, columns), material));
    const spots = [];
    for (let k = 0; k < 420 * density; k++) {
      const z = from - rand() * length;
      const side = rand() < 0.5 ? -1 : 1;
      const d = 46 + rand() * 74;
      const len = Math.hypot(1, field.slope(z));
      const x = field.centre(z) + side * d * len;
      const rock = rand() < 0.45;
      const size = rock ? 1.5 + rand() ** 3 * 9 : 1 + rand() * 2.2;
      const tone = 0.7 + rand() * 0.5;
      spots.push({
        pos: new Vector3(x, field.height(x, z) + size * 0.25, z),
        size,
        tall: rock ? 0.75 : 0.6,
        color: rock ? new Color(0.45 * tone, 0.2 * tone, 0.1 * tone) : new Color(0.12 * tone, 0.13 * tone, 0.05 * tone),
      });
    }
    group.add(scatter(spots, 'foliage'));
  }
  return group;
}
