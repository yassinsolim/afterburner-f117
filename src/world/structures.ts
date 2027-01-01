import {
  AdditiveBlending,
  BoxGeometry,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  ShaderMaterial,
  SphereGeometry,
  TorusGeometry,
  Vector3,
} from 'three';
import { merge } from '../aircraft/shapes';
import { lerp } from '../core/math';
import type { Site } from '../game/sim';
import { withAtmosphere } from '../render/atmosphere';
import { SWEEP } from '../weapons/radar';

const paint = (color: number, roughness = 0.75, metalness = 0.2): MeshStandardMaterial =>
  withAtmosphere(new MeshStandardMaterial({ color, roughness, metalness }));

/** Faces of the volume a search radar looks at, without its far end: one unit long, pointing to -Z. */
function beamShape(): BufferGeometry {
  const { halfWidth, top } = SWEEP;
  const corners: [azimuth: number, elevation: number][] = [[-1, 0], [1, 0], [1, 1], [-1, 1], [-1, 0]];
  const steps = 8;
  const at = (azimuth: number, elevation: number): number[] => [
    Math.sin(azimuth) * Math.cos(elevation),
    Math.sin(elevation),
    -Math.cos(azimuth) * Math.cos(elevation),
  ];
  const points: number[] = [];
  for (let side = 0; side < 4; side++) {
    const [a, b] = [corners[side], corners[side + 1]];
    for (let i = 0; i < steps; i++) {
      points.push(0, 0, 0);
      for (const k of [i / steps, (i + 1) / steps]) points.push(...at(lerp(a[0], b[0], k) * halfWidth, lerp(a[1], b[1], k) * top));
    }
  }
  return new BufferGeometry().setAttribute('position', new Float32BufferAttribute(points, 3));
}

/** Red light that fades along the beam, with rings that mark the distance. */
function beamMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    blending: AdditiveBlending,
    vertexShader: /* glsl */ `
      varying vec3 vAt;
      void main() {
        vAt = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vAt;
      void main() {
        float r = length(vAt);
        float rings = 0.55 + 0.45 * smoothstep(0.35, 0.5, abs(fract(r * 12.0) - 0.5));
        gl_FragColor = vec4(vec3(0.5, 0.09, 0.05) * 0.22 * rings * (1.1 - 0.7 * r), 1.0);
      }`,
  });
}

/** A ground target: radar, launcher, search radar or bunker. */
export class SiteView {
  readonly root = new Group();
  private readonly turning = new Group();
  private readonly lamp: Mesh<SphereGeometry, MeshBasicMaterial>;
  private readonly beam: Mesh | null = null;
  private wrecked = false;

  /** `reach` is the distance at which a search radar sees the player. */
  constructor(
    private readonly site: Site,
    reach: number,
  ) {
    const { root, turning } = this;
    root.position.copy(site.pos).y -= 6;
    const wall = paint(0x77786c, 0.9);
    const steel = paint(0x515a55, 0.6, 0.4);
    root.add(new Mesh(new CylinderGeometry(24, 30, 5, 8).translate(0, -1.6, 0), paint(0x8a8678, 0.95)));
    if (site.kind === 'radar') {
      root.add(new Mesh(new CylinderGeometry(4, 6.5, 12, 8).translate(0, 6, 0), wall));
      root.add(new Mesh(new BoxGeometry(12, 5, 9).translate(14, 2.5, 4), wall));
      turning.position.y = 14;
      const bowl = new SphereGeometry(8, 24, 8, 0, Math.PI * 2, 0, 0.9).rotateX(Math.PI / 2).translate(0, 2.5, -5.5);
      const bowlMesh = new Mesh(bowl, paint(0x9aa39c, 0.5, 0.5));
      bowlMesh.material.side = 2;
      turning.add(bowlMesh, new Mesh(new CylinderGeometry(0.3, 0.3, 8).rotateX(Math.PI / 2).translate(0, 2.5, 3), steel));
      turning.add(new Mesh(new TorusGeometry(6.3, 0.35, 6, 32).translate(0, 2.5, -0.5), steel));
    } else if (site.kind === 'search') {
      root.add(new Mesh(new CylinderGeometry(3, 7, 18, 6).translate(0, 9, 0), wall));
      turning.position.y = 20;
      const ribs = [new BoxGeometry(22, 8, 0.6).translate(0, 4, -1.2)];
      for (let x = -10; x <= 10; x += 4) ribs.push(new BoxGeometry(0.5, 8.6, 2.4).translate(x, 4, 0.2));
      turning.add(new Mesh(merge(ribs), steel));
      this.beam = new Mesh(beamShape(), beamMaterial());
      this.beam.scale.setScalar(reach);
      this.beam.renderOrder = 6;
      turning.add(this.beam);
    } else if (site.kind === 'bunker') {
      root.add(new Mesh(new CylinderGeometry(15, 21, 9, 6).translate(0, 4, 0), wall));
      root.add(new Mesh(new CylinderGeometry(9, 11, 4, 6).translate(0, 10.4, 0), wall));
      root.add(new Mesh(merge([new BoxGeometry(9, 6, 6).translate(0, 3, 17), new BoxGeometry(1, 9, 1).translate(7, 15, -3)]), steel));
      // Firing slits, lit from inside.
      const glow = new MeshBasicMaterial({ color: new Color(2.6, 1.3, 0.35) });
      for (let i = 0; i < 6; i++) root.add(new Mesh(new BoxGeometry(5, 0.7, 0.5).translate(0, 10.6, 9).rotateY((i * Math.PI) / 3 + Math.PI / 6), glow));
    } else {
      root.add(new Mesh(new BoxGeometry(8, 4, 13).translate(0, 2.6, 0), wall));
      turning.position.y = 6;
      const tubes = [];
      for (const x of [-2.4, -0.8, 0.8, 2.4]) {
        for (const y of [0, 1.7]) tubes.push(new CylinderGeometry(0.72, 0.72, 10, 10).rotateX(Math.PI / 2).translate(x, y, 0));
      }
      const rack = new Mesh(merge(tubes), steel);
      rack.rotation.x = 0.6;
      turning.add(rack);
    }
    root.add(turning);
    this.lamp = new Mesh(new SphereGeometry(0.9, 8, 6), new MeshBasicMaterial());
    this.lamp.position.y = { radar: 25, search: 31, launcher: 12, bunker: 15 }[site.kind];
    root.add(this.lamp);
  }

  update(time: number, player: Vector3): void {
    const { site, turning, lamp, beam } = this;
    if (!site.alive) {
      if (this.wrecked) return;
      this.wrecked = true;
      lamp.visible = false;
      if (beam) beam.visible = false;
      turning.rotation.set(0.5, turning.rotation.y, 0.7);
      turning.position.y *= 0.45;
      if (site.kind === 'bunker') this.root.scale.y = 0.45;
      const soot = new Color(0x15130f);
      this.root.traverse((o) => {
        if (o instanceof Mesh && o.material instanceof MeshStandardMaterial) o.material.color.copy(soot);
      });
      return;
    }
    const { lock } = site;
    if (site.kind === 'radar') turning.rotation.y = time * 1.4;
    else if (site.kind === 'search') turning.rotation.y = -site.azimuth;
    else turning.rotation.y = Math.atan2(-(player.x - site.pos.x), -(player.z - site.pos.z));
    const alert = lock.progress > 0 && time % 0.3 < 0.15;
    lamp.material.color.setRGB(alert ? 9 : 3.2, alert ? 1.6 : 0.35, 0.2);
  }
}
