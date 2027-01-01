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
  PlaneGeometry,
  Quaternion,
  SphereGeometry,
  SRGBColorSpace,
  TorusGeometry,
  Vector3,
} from 'three';
import { loft, merge, type Point } from '../aircraft/shapes';
import { jetShape } from '../aircraft/models';
import type { Site } from '../game/sim';
import { CARRIER, type CarrierPlace } from '../missions/missions';
import { withAtmosphere } from '../render/atmosphere';

const paint = (color: number, roughness = 0.75, metalness = 0.2): MeshStandardMaterial =>
  withAtmosphere(new MeshStandardMaterial({ color, roughness, metalness }));

/** Deck markings, drawn once. */
function deckTexture(): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 2048;
  const g = canvas.getContext('2d')!;
  g.fillStyle = '#35383b';
  g.fillRect(0, 0, 512, 2048);
  for (let i = 0; i < 5000; i++) {
    g.fillStyle = `rgba(${i % 2 ? '0,0,0' : '190,190,180'},0.05)`;
    g.fillRect((i * 97.3) % 512, (i * 331.7) % 2048, 3 + (i % 7), 10 + (i % 31));
  }
  const line = (color: string, width: number, dash: number[], points: [number, number][]): void => {
    g.strokeStyle = color;
    g.lineWidth = width;
    g.setLineDash(dash);
    g.beginPath();
    points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.stroke();
  };
  // Angled landing strip, tyre marks and the two bow catapults.
  line('#e8e6da', 7, [], [[150, 2040], [30, 620]]);
  line('#e8e6da', 7, [], [[330, 2040], [200, 620]]);
  line('#e8e6da', 6, [44, 34], [[240, 2040], [115, 620]]);
  line('rgba(0,0,0,0.35)', 34, [], [[225, 1900], [165, 1150]]);
  line('rgba(0,0,0,0.3)', 26, [], [[262, 1900], [196, 1150]]);
  for (const x of [215, 335]) {
    line('#d8b93a', 5, [], [[x, 760], [x, 40]]);
    line('#15171a', 3, [], [[x + 9, 760], [x + 9, 40]]);
  }
  line('#c6452e', 8, [30, 20], [[382, 2040], [382, 60]]);
  for (let i = 0; i < 4; i++) line('#15171a', 4, [], [[150 - i * 5, 1760 - i * 70], [325 - i * 5, 1745 - i * 70]]);
  g.setLineDash([]);
  g.fillStyle = '#e8e6da';
  g.font = '700 120px sans-serif';
  g.textAlign = 'center';
  g.fillText('17', 275, 300);
  const t = new CanvasTexture(canvas);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

export interface CarrierView {
  readonly root: Group;
  update(time: number): void;
}

/** Aircraft carrier, bow to -Z. Returns the group and the parts that move. */
export function createCarrier(at: CarrierPlace): CarrierView {
  const root = new Group();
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
  const deckRing = (y: number): Point[] => [
    [-15, y, -half - 3],
    [17, y, -half - 3],
    [30, y, -half + 70],
    [36, y, -20],
    [36, y, half - 30],
    [26, y, half],
    [-24, y, half],
    [-37, y, half - 70],
    [-37, y, -10],
    [-24, y, -half + 80],
  ];
  root.add(new Mesh(loft([deckRing(CARRIER.deck - 3), deckRing(CARRIER.deck - 0.1)], 0.3), paint(0x3c4145, 0.9)));
  const plate = new Mesh(
    new PlaneGeometry(66, CARRIER.length - 8).rotateX(-Math.PI / 2),
    withAtmosphere(new MeshStandardMaterial({ map: deckTexture(), roughness: 0.92, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8 })),
  );
  plate.position.set(-1, CARRIER.deck, 0);
  // The bow is narrower than the plate; keep only what lies on the deck.
  plate.scale.x = 0.95;
  plate.visible = true;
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
  const dish = new Mesh(merge([box(9, 3, 0.7, 0, 0, 0)]).translate(0, -CARRIER.deck, 0), paint(0x8a949b));
  dish.position.set(28, CARRIER.deck + 41.5, 30);
  root.add(dish);

  // Parked aircraft along the edge.
  const shape = jetShape('raptor');
  const spots: [number, number, number][] = [
    [25, -70, -2.3],
    [25, -48, -2.3],
    [25, -26, -2.3],
    [26, 84, -2],
    [26, 106, -2],
    [-4, 140, 0.4],
  ];
  const parked = new InstancedMesh(shape.hull, paint(0x66717b, 0.5, 0.4), spots.length);
  const cockpits = new InstancedMesh(shape.glass, paint(0x8a6420, 0.1, 0.8), spots.length);
  const m = new Matrix4();
  const q = new Quaternion();
  const up = new Vector3(0, 1, 0);
  const unit = new Vector3(1, 1, 1);
  spots.forEach(([x, z, yaw], i) => {
    m.compose(new Vector3(x, CARRIER.deck + 1.7, z), q.setFromAxisAngle(up, yaw), unit);
    parked.setMatrixAt(i, m);
    cockpits.setMatrixAt(i, m);
  });
  root.add(parked, cockpits);

  const bulbs: Vector3[] = [];
  for (let z = -half + 10; z < half; z += 16) bulbs.push(new Vector3(-16 - 0.06 * (half - z) * 0.3, CARRIER.deck + 0.3, z), new Vector3(20, CARRIER.deck + 0.3, z));
  const lamps = new InstancedMesh(new SphereGeometry(0.45, 6, 5), new MeshBasicMaterial({ color: new Color(2.4, 1.7, 0.7) }), bulbs.length);
  bulbs.forEach((b, i) => lamps.setMatrixAt(i, m.makeTranslation(b)));
  root.add(lamps);
  const beacon = new Mesh(new SphereGeometry(0.9, 8, 6), new MeshBasicMaterial({ color: new Color(6, 0.5, 0.3) }));
  beacon.position.set(28, CARRIER.deck + 44.5, 30);
  root.add(beacon);

  return {
    root,
    update(time) {
      dish.rotation.y = time * 1.1;
      beacon.visible = time % 1.5 < 0.75;
    },
  };
}

/** Radar dish or missile launcher on its pad. */
export class SiteView {
  readonly root = new Group();
  private readonly turning = new Group();
  private readonly lamp: Mesh<SphereGeometry, MeshBasicMaterial>;
  private wrecked = false;

  constructor(private readonly site: Site) {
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
    this.lamp.position.y = site.kind === 'radar' ? 25 : 12;
    root.add(this.lamp);
  }

  update(time: number, player: Vector3): void {
    const { site, turning, lamp } = this;
    if (!site.alive) {
      if (this.wrecked) return;
      this.wrecked = true;
      lamp.visible = false;
      turning.rotation.set(0.5, turning.rotation.y, 0.7);
      turning.position.y *= 0.45;
      const soot = new Color(0x15130f);
      this.root.traverse((o) => {
        if (o instanceof Mesh && o.material instanceof MeshStandardMaterial) o.material.color.copy(soot);
      });
      return;
    }
    const { lock } = site;
    if (site.kind === 'radar') turning.rotation.y = time * 1.4;
    else turning.rotation.y = Math.atan2(-(player.x - site.pos.x), -(player.z - site.pos.z));
    const alert = lock.progress > 0 && time % 0.3 < 0.15;
    lamp.material.color.setRGB(alert ? 9 : 3.2, alert ? 1.6 : 0.35, 0.2);
  }
}
