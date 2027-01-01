import {
  BoxGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Quaternion,
  Shape,
  ShapeGeometry,
  SphereGeometry,
  SRGBColorSpace,
  Vector3,
} from 'three';
import { jetShape } from '../aircraft/models';
import { loft, merge, type Point } from '../aircraft/shapes';
import { CARRIER, CATAPULT, type CarrierPlace, DECK_OUTLINE, type FlightDeck, HOOK, meatball, STRIP } from '../carrier/deck';
import { damp } from '../core/math';
import type { FlightBody } from '../physics/flight';
import { withAtmosphere } from '../render/atmosphere';

const paint = (color: number, roughness = 0.75, metalness = 0.2): MeshStandardMaterial =>
  withAtmosphere(new MeshStandardMaterial({ color, roughness, metalness }));

/** Ship coordinates of a point on the landing strip: metres past the stern, and right of the centre line. */
function onStrip(along: number, side: number, y = 0): Vector3 {
  const s = Math.sin(STRIP.angle);
  const c = Math.cos(STRIP.angle);
  return new Vector3(STRIP.x - s * along + c * side, CARRIER.deck + y, STRIP.z - c * along - s * side);
}

/** Half size of the painted area, metres. */
const PLATE = { x: 38, z: 170 };
/** The second bow catapult, port side; only for show. */
const PORT_CATAPULT = -7.5;

/** Deck markings, drawn once, in metres. */
function deckTexture(): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 4096;
  const g = canvas.getContext('2d')!;
  g.fillStyle = '#35383b';
  g.fillRect(0, 0, 1024, 4096);
  for (let i = 0; i < 9000; i++) {
    g.fillStyle = `rgba(${i % 2 ? '0,0,0' : '190,190,180'},0.05)`;
    g.fillRect((i * 97.3) % 1024, (i * 331.7) % 4096, 5 + (i % 11), 14 + (i % 47));
  }
  g.scale(1024 / (PLATE.x * 2), 4096 / (PLATE.z * 2));
  g.translate(PLATE.x, PLATE.z);
  const line = (color: string, width: number, dash: number[], points: [number, number][]): void => {
    g.strokeStyle = color;
    g.lineWidth = width;
    g.setLineDash(dash);
    g.beginPath();
    points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.stroke();
  };
  for (const x of [CATAPULT.x, PORT_CATAPULT]) {
    const end = CATAPULT.start - CATAPULT.stroke;
    line('#1a1c1f', 2.2, [], [[x, CATAPULT.start + 4], [x, end]]);
    line('#777b7e', 0.25, [], [[x, CATAPULT.start + 4], [x, end]]);
    for (const side of [-6.5, 6.5]) line('#d8b93a', 0.35, [3, 2], [[x + side, CATAPULT.start + 4], [x + side * 0.6, end]]);
  }
  g.fillStyle = '#e8e6da';
  g.font = '700 15px sans-serif';
  g.textAlign = 'center';
  g.fillText('17', 1, -151);

  // The strip in its own frame: up the canvas is along the landing direction.
  g.translate(STRIP.x, STRIP.z);
  g.rotate(-STRIP.angle);
  const w = STRIP.halfWidth;
  g.fillStyle = 'rgba(0,0,0,0.25)';
  g.fillRect(-w, -STRIP.length, w * 2, STRIP.length);
  for (const x of [-w, w]) line('#e8e6da', 0.8, [], [[x, 0], [x, -STRIP.length]]);
  line('#e8e6da', 0.9, [6, 5], [[0, 0], [0, -STRIP.length]]);
  line('#c6452e', 0.5, [3, 2], [[w + 2, 0], [w + 2, -STRIP.length]]);
  for (const x of [-2.1, 2.1]) line('rgba(0,0,0,0.45)', 1.5, [], [[x, -40], [x, -130]]);
  for (let i = -w; i < w; i += 4) line('#e8e6da', 1.4, [], [[i + 2, -2], [i + 2, -12]]);
  const t = new CanvasTexture(canvas);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

function deckPlate(): ShapeGeometry {
  const shape = new Shape();
  DECK_OUTLINE.forEach(([x, z], i) => (i ? shape.lineTo(x, -z) : shape.moveTo(x, -z)));
  const g = new ShapeGeometry(shape);
  const uv = g.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / (PLATE.x * 2) + 0.5, uv.getY(i) / (PLATE.z * 2) + 0.5);
  return g.rotateX(-Math.PI / 2);
}

const along = new Vector3(0, 0, 1);
const gap = new Vector3();
const hook = new Vector3();

/** One arresting wire: two straight pieces that meet in the middle, or at the hook. */
class Wire {
  private readonly halves: { mesh: Mesh; end: Vector3 }[];
  private readonly rest: Vector3;
  private readonly middle: Vector3;

  constructor(root: Group, at: number, material: MeshStandardMaterial) {
    const shape = new BoxGeometry(0.14, 0.14, 1);
    this.rest = onStrip(at, 0, 0.14);
    this.middle = this.rest.clone();
    this.halves = [-1, 1].map((side) => {
      const mesh = new Mesh(shape, material);
      root.add(mesh);
      return { mesh, end: onStrip(at, side * (STRIP.halfWidth + 2), 0.14) };
    });
    this.place();
  }

  private place(): void {
    for (const { mesh, end } of this.halves) {
      gap.subVectors(this.middle, end);
      const length = gap.length();
      mesh.position.copy(end).addScaledVector(gap, 0.5);
      mesh.scale.z = length;
      mesh.quaternion.setFromUnitVectors(along, gap.divideScalar(length));
    }
  }

  /** `to` is the hook that holds the wire, or null. */
  update(to: Vector3 | null): void {
    if (to) this.middle.copy(to);
    else if (this.middle.equals(this.rest)) return;
    else this.middle.lerp(this.rest, 0.08);
    this.place();
  }
}

/** Landing aid: the amber ball stands above or below the green line as the aircraft is off the slope. */
class Lens {
  private readonly ball: Mesh<SphereGeometry, MeshBasicMaterial>;
  private static readonly SPAN = 1.9;

  constructor(root: Group) {
    const stand = new Group();
    stand.position.copy(onStrip(104, -19));
    stand.rotation.y = STRIP.angle;
    const box = new MeshStandardMaterial({ color: 0x15181a, roughness: 0.9 });
    stand.add(new Mesh(new BoxGeometry(2, 5.6, 0.8).translate(0, 3.6, -0.6), withAtmosphere(box)));
    const green = new MeshBasicMaterial({ color: new Color(0.3, 3.4, 1.1) });
    for (const side of [-1, 1]) {
      for (let i = 0; i < 4; i++) stand.add(new Mesh(new SphereGeometry(0.34, 8, 6).translate(side * (1.8 + i * 1.1), 3.6, 0), green));
    }
    this.ball = new Mesh(new SphereGeometry(0.62, 12, 8), new MeshBasicMaterial());
    stand.add(this.ball);
    root.add(stand);
  }

  update(glide: number): void {
    const k = meatball(glide);
    this.ball.position.y = 3.6 + k * Lens.SPAN;
    if (k <= -0.8) this.ball.material.color.setRGB(6, 0.5, 0.2);
    else this.ball.material.color.setRGB(5, 3, 0.5);
  }
}

/** Aircraft carrier, bow to -Z. */
export class CarrierView {
  readonly root = new Group();
  private readonly dish: Mesh;
  private readonly beacon: Mesh;
  private readonly shield: Mesh;
  private readonly shuttle: Mesh;
  private readonly wires: Wire[];
  private readonly lens: Lens;
  private readonly markings = deckTexture();

  constructor(private readonly at: CarrierPlace) {
    const { root } = this;
    root.position.set(at.x, 0, at.z);
    const half = CARRIER.length / 2;
    const hullRing = (z: number, top: number, water: number): Point[] => [
      [-top, CARRIER.deck - 2, z],
      [top, CARRIER.deck - 2, z],
      [water, -6, z],
      [-water, -6, z],
    ];
    const hull = loft(
      [hullRing(-half, 13, 1.5), hullRing(-half + 40, 22, 11), hullRing(-half + 100, 27, 20), hullRing(half - 20, 27, 21), hullRing(half, 25, 18)],
      0.3,
    );
    root.add(new Mesh(hull, paint(0x59636b)));
    const deckRing = (y: number): Point[] => DECK_OUTLINE.map(([x, z]): Point => [x, y, z]);
    root.add(new Mesh(loft([deckRing(CARRIER.deck - 3), deckRing(CARRIER.deck - 0.1)], 0.3), paint(0x3c4145, 0.9)));
    const plate = new Mesh(
      deckPlate(),
      withAtmosphere(new MeshStandardMaterial({ map: this.markings, roughness: 0.92, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8 })),
    );
    plate.position.y = CARRIER.deck;
    plate.receiveShadow = true;
    root.add(plate);

    const box = (w: number, h: number, d: number, x: number, y: number, z: number): BoxGeometry =>
      new BoxGeometry(w, h, d).translate(x, CARRIER.deck + y, z) as BoxGeometry;
    const island = merge([
      box(11, 15, 40, 28, 7.5, 34),
      box(13, 5, 30, 28, 17, 32),
      box(10, 7, 20, 28, 22, 30),
      box(3, 16, 3, 28, 32, 30),
      box(12, 0.8, 1, 28, 34, 30),
      box(8, 0.6, 0.8, 28, 38, 30),
      box(7, 8, 9, 28, 19, 48),
    ]);
    root.add(new Mesh(island, paint(0x6b757d)));
    root.add(new Mesh(merge([box(13.4, 1.5, 30.4, 28, 17.6, 32), box(10.4, 1.3, 20.4, 28, 23.4, 30)]), paint(0x0a1014, 0.15, 0.8)));
    this.dish = new Mesh(new BoxGeometry(9, 3, 0.7), paint(0x8a949b));
    this.dish.position.set(28, CARRIER.deck + 41.5, 30);
    root.add(this.dish);

    this.parkJets();
    this.lights();
    this.beacon = new Mesh(new SphereGeometry(0.9, 8, 6), new MeshBasicMaterial({ color: new Color(6, 0.5, 0.3) }));
    this.beacon.position.set(28, CARRIER.deck + 44.5, 30);
    root.add(this.beacon);

    const steel = paint(0x8d9396, 0.45, 0.7);
    this.shuttle = new Mesh(merge([new BoxGeometry(1, 0.5, 2.4), new CylinderGeometry(0.16, 0.16, 1.6, 8).rotateX(0.5).translate(0, 0.7, 0.3)]), steel);
    root.add(this.shuttle);
    // Hinged at its front edge, so it folds flat into the deck.
    this.shield = new Mesh(new BoxGeometry(10, 0.25, 4).translate(0, 0, 2), paint(0x595f63, 0.8, 0.4));
    this.shield.position.set(CATAPULT.x, CARRIER.deck + 0.02, CATAPULT.start + 11);
    root.add(this.shield);
    const cable = paint(0x24272a, 0.5, 0.6);
    this.wires = STRIP.wires.map((w) => new Wire(root, w, cable));
    this.lens = new Lens(root);
  }

  private parkJets(): void {
    const shape = jetShape('raptor');
    const spots: [number, number, number][] = [
      [26, -70, -2.3],
      [26, -48, -2.3],
      [26, -26, -2.3],
      [27, 84, -2],
      [27, 106, -2],
      [26, 128, -2],
    ];
    const parked = new InstancedMesh(shape.hull, paint(0x66717b, 0.5, 0.4), spots.length);
    const glass = new InstancedMesh(shape.glass, paint(0x8a6420, 0.1, 0.8), spots.length);
    const m = new Matrix4();
    const q = new Quaternion();
    const up = new Vector3(0, 1, 0);
    const unit = new Vector3(1, 1, 1);
    spots.forEach(([x, z, yaw], i) => {
      m.compose(new Vector3(x, CARRIER.deck + 1.7, z), q.setFromAxisAngle(up, yaw), unit);
      parked.setMatrixAt(i, m);
      glass.setMatrixAt(i, m);
    });
    this.root.add(parked, glass);
  }

  private lights(): void {
    const bulbs: Vector3[] = [];
    for (let a = 4; a < STRIP.length; a += 14) {
      for (const side of [-STRIP.halfWidth - 1, 0, STRIP.halfWidth + 1]) bulbs.push(onStrip(a, side, 0.12));
    }
    for (let z = CATAPULT.start; z > -165; z -= 14) bulbs.push(new Vector3(CATAPULT.x - 7.5, CARRIER.deck + 0.12, z), new Vector3(CATAPULT.x + 6.5, CARRIER.deck + 0.12, z));
    const lamps = new InstancedMesh(new SphereGeometry(0.28, 6, 5), new MeshBasicMaterial({ color: new Color(2.4, 1.7, 0.7) }), bulbs.length);
    const m = new Matrix4();
    bulbs.forEach((b, i) => lamps.setMatrixAt(i, m.makeTranslation(b)));
    this.root.add(lamps);
  }

  update(time: number, dt: number, deck: FlightDeck | null, body: FlightBody | null): void {
    this.dish.rotation.y = time * 1.1;
    this.beacon.visible = time % 1.5 < 0.75;
    this.lens.update(deck && body && deck.state === 'air' ? deck.approach(body.pos).glide : 0);
    const launching = deck?.state === 'ready' || deck?.state === 'stroke';
    this.shield.rotation.x = damp(this.shield.rotation.x, launching ? -0.75 : 0, 2.5, dt);
    // The shuttle sits under the nose gear and stays at the bow after the shot.
    this.shuttle.position.set(CATAPULT.x, CARRIER.deck + 0.2, CATAPULT.start - 4.6 - (deck?.stroke ?? 0) * CATAPULT.stroke);
    const held = deck && body && (deck.state === 'trap' || deck.state === 'stopped') ? deck.wire : 0;
    if (held && body) {
      hook.copy(HOOK).applyQuaternion(body.quat).add(body.pos);
      hook.x -= this.at.x;
      hook.z -= this.at.z;
      hook.y = Math.max(hook.y, CARRIER.deck + 0.14);
    }
    this.wires.forEach((w, i) => w.update(i + 1 === held ? hook : null));
  }

  /** The scene disposes of the meshes and materials; the texture is ours. */
  dispose(): void {
    this.markings.dispose();
  }
}
