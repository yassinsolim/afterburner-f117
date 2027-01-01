import {
  CanvasTexture,
  type DirectionalLight,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  SRGBColorSpace,
  type Texture,
  TorusGeometry,
  TubeGeometry,
  CatmullRomCurve3,
  Vector3,
  AmbientLight,
  Shape,
  ShapeGeometry,
  DoubleSide,
} from 'three';
import { loft, type Point } from '../aircraft/shapes';
import { FEET, KNOTS } from '../core/math';
import type { Craft } from '../game/sim';

/** The inside of the jet: canopy bow, glare shield and three lit displays. Drawn over the world. */
export interface Cockpit {
  readonly scene: Scene;
  readonly camera: PerspectiveCamera;
  update(player: Craft, time: number): void;
}

const GREEN = '#58ffb0';

export function createCockpit(environment: Texture | null, sun: DirectionalLight): Cockpit {
  const scene = new Scene();
  scene.environment = environment;
  scene.environmentIntensity = 0.35;
  const camera = new PerspectiveCamera(70, 1, 0.05, 20);
  scene.add(new AmbientLight(0x8899aa, 0.35));
  const light = sun.clone();
  light.castShadow = false;
  light.intensity *= 0.5;
  scene.add(light, light.target);

  const frame = new MeshStandardMaterial({ color: 0x15171a, roughness: 0.72, metalness: 0.3 });
  const padding = new MeshStandardMaterial({ color: 0x0b0c0e, roughness: 0.96 });
  const shell = new Group();
  scene.add(shell);

  // Canopy bow ahead of the pilot and the two rails beside him.
  const arch = new CatmullRomCurve3(
    [
      [-0.95, -0.62, -0.55],
      [-0.86, -0.1, -0.78],
      [-0.6, 0.42, -0.95],
      [0, 0.66, -1.02],
      [0.6, 0.42, -0.95],
      [0.86, -0.1, -0.78],
      [0.95, -0.62, -0.55],
    ].map(([x, y, z]) => new Vector3(x, y, z)),
  );
  shell.add(new Mesh(new TubeGeometry(arch, 60, 0.024, 8), frame));
  for (const side of [-1, 1]) {
    const rail = new CatmullRomCurve3([
      new Vector3(side * 0.62, -0.5, -1.5),
      new Vector3(side * 0.84, -0.46, -0.75),
      new Vector3(side * 0.92, -0.44, 0.2),
    ]);
    shell.add(new Mesh(new TubeGeometry(rail, 20, 0.045, 8), frame));
  }

  // Glare shield: a low hump that hides the nose.
  const hump = (z: number, w: number, top: number): Point[] => [
    [-w, -0.95, z],
    [-w, top - 0.16, z],
    [-w * 0.62, top - 0.03, z],
    [0, top, z],
    [w * 0.62, top - 0.03, z],
    [w, top - 0.16, z],
    [w, -0.95, z],
  ];
  shell.add(new Mesh(loft([hump(-1.35, 0.42, -0.42), hump(-1.05, 0.62, -0.385), hump(-0.86, 0.66, -0.4)], 0.9), padding));

  // Combiner glass of the head-up display.
  const pane = new Shape()
    .moveTo(-0.17, 0)
    .lineTo(-0.19, 0.3)
    .quadraticCurveTo(0, 0.37, 0.19, 0.3)
    .lineTo(0.17, 0)
    .lineTo(-0.17, 0) as Shape;
  const glass = new Mesh(
    new ShapeGeometry(pane, 12),
    new MeshBasicMaterial({ color: 0x3cffa8, transparent: true, opacity: 0.035, side: DoubleSide, depthWrite: false }),
  );
  glass.position.set(0, -0.385, -0.95);
  glass.rotation.x = -0.18;
  shell.add(glass);
  for (const side of [-1, 1]) {
    const post = new Mesh(new TorusGeometry(0.5, 0.006, 6, 14, 0.62), frame);
    post.position.set(side * 0.69, -0.42, -0.96);
    post.rotation.set(0, side > 0 ? Math.PI : 0, -0.1);
    shell.add(post);
  }

  const canvas = document.createElement('canvas');
  canvas.width = 768;
  canvas.height = 256;
  const g = canvas.getContext('2d')!;
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  const panel = new Mesh(new PlaneGeometry(1.02, 0.34), new MeshBasicMaterial({ map: texture }));
  panel.position.set(0, -0.6, -0.84);
  panel.rotation.x = -0.3;
  shell.add(panel);

  let drawn = -1;
  return {
    scene,
    camera,
    update(player, time) {
      // The displays refresh ten times a second.
      if (time - drawn < 0.1) return;
      drawn = time;
      const b = player.body;
      g.fillStyle = '#05090a';
      g.fillRect(0, 0, 768, 256);
      g.strokeStyle = '#26323a';
      g.lineWidth = 6;
      for (let i = 0; i < 3; i++) g.strokeRect(i * 256 + 8, 8, 240, 240);
      g.font = '600 24px ui-monospace, monospace';
      g.fillStyle = GREEN;
      g.strokeStyle = GREEN;
      g.lineWidth = 2;
      const rows: [string, string][] = [
        ['KTS', Math.round(b.airspeed * KNOTS).toString()],
        ['ALT', Math.round(b.pos.y * FEET).toString()],
        ['RPM', `${Math.round(b.spool * 100)}%`],
        ['AOA', (b.aoa * 57.3).toFixed(1)],
      ];
      rows.forEach(([k, v], i) => {
        g.textAlign = 'left';
        g.fillText(k, 30, 62 + i * 48);
        g.textAlign = 'right';
        g.fillText(v, 226, 62 + i * 48);
      });
      // Attitude ball.
      g.save();
      g.beginPath();
      g.arc(384, 128, 88, 0, Math.PI * 2);
      g.clip();
      g.translate(384, 128);
      g.rotate(-b.bank);
      const pitch = b.pitchAngle * 120;
      g.fillStyle = '#14506e';
      g.fillRect(-140, -300, 280, 300 + pitch);
      g.fillStyle = '#5b3a1c';
      g.fillRect(-140, pitch, 280, 300);
      g.fillStyle = '#dfe9ea';
      g.fillRect(-140, pitch - 1, 280, 2);
      g.restore();
      g.strokeStyle = '#ffd24a';
      g.beginPath();
      g.moveTo(330, 128);
      g.lineTo(366, 128);
      g.lineTo(384, 140);
      g.lineTo(402, 128);
      g.lineTo(438, 128);
      g.stroke();
      // Stores.
      g.fillStyle = GREEN;
      g.textAlign = 'left';
      g.fillText(`FOX-2  ${player.missiles}`, 540, 62);
      g.fillText(`GUN    ${player.rounds}`, 540, 110);
      g.fillText(`FLARE  ${player.flares}`, 540, 158);
      g.fillStyle = player.hp < player.maxHp * 0.4 ? '#ff5a46' : GREEN;
      g.fillRect(540, 184, (190 * player.hp) / player.maxHp, 18);
      texture.needsUpdate = true;
    },
  };
}
