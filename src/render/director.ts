import { type PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { clamp, damp, smoothstep } from '../core/math';
import type { Sim } from '../game/sim';

export type ViewMode = 'chase' | 'cockpit';

const eye = new Vector3();
const offset = new Vector3();
const jitter = new Quaternion();
const axis = new Vector3();
const swing = new Quaternion();
const RIGHT = new Vector3(1, 0, 0);

/** Camera work: chase view with lag, cockpit view, shake, and the long look at a wreck. */
export class Director {
  mode: ViewMode = 'chase';
  /** Interpolated place of the player's jet in this frame. */
  readonly pos = new Vector3();
  readonly quat = new Quaternion();
  private readonly lag = new Quaternion();
  private fov = 60;
  private distance = 20;
  private knock = 0;
  private time = 0;
  private fresh = true;

  constructor(private readonly camera: PerspectiveCamera) {}

  hit(strength: number): void {
    this.knock = Math.min(1.5, this.knock + strength);
  }

  update(sim: Sim, alpha: number, dt: number): void {
    const { camera } = this;
    const b = sim.player.body;
    this.time += dt;
    this.knock = damp(this.knock, 0, 3.5, dt);
    this.pos.lerpVectors(b.prevPos, b.pos, alpha);
    this.quat.slerpQuaternions(b.prevQuat, b.quat, alpha);
    if (this.fresh) {
      this.lag.copy(this.quat);
      this.fresh = false;
    }
    if (!sim.player.alive) {
      camera.up.set(0, 1, 0);
      camera.position.y = Math.max(camera.position.y, sim.ground(camera.position.x, camera.position.z) + 12);
      camera.lookAt(this.pos);
      camera.updateMatrixWorld();
      return;
    }

    const pace = smoothstep(120, 560, b.airspeed);
    const wide = camera.aspect < 1 ? 16 : 0;
    const fov = (this.mode === 'chase' ? 54 : 62) + pace * 12 + b.burner * 6 + wide;
    this.fov = damp(this.fov, fov, 3, dt);
    camera.fov = this.fov;
    camera.updateProjectionMatrix();

    const shake =
      smoothstep(5, 10, Math.abs(b.g)) * 0.0045 +
      b.burner * 0.0012 +
      (b.stalled ? 0.006 : 0) +
      (Math.abs(b.mach - 1) < 0.03 ? 0.003 : 0) +
      b.brake * 0.001 +
      this.knock * 0.02;
    const t = this.time;
    axis.set(Math.sin(t * 61) + Math.sin(t * 37.3), Math.sin(t * 53 + 2) + Math.sin(t * 31.7), Math.sin(t * 43 + 4)).multiplyScalar(shake * 0.5);
    jitter.set(axis.x / 2, axis.y / 2, axis.z / 2, 1).normalize();

    if (this.mode === 'cockpit') {
      this.lag.copy(this.quat);
      camera.quaternion.copy(this.quat).multiply(jitter);
      camera.position.copy(eye.fromArray(sim.player.spec.eye).applyQuaternion(this.quat).add(this.pos));
    } else {
      // In a cobra the camera stays on the flight path, so the nose swings up in the picture.
      swing.setFromAxisAngle(RIGHT, -b.aoa * smoothstep(0.5, 0.9, b.aoa));
      this.lag.slerp(swing.premultiply(this.quat), 1 - Math.exp(-5.5 * dt));
      this.distance = damp(this.distance, 20 + b.burner * 2.5 + pace * 2 - b.brake * 3, 2.5, dt);
      offset.set(0, 5.1, this.distance).applyQuaternion(this.lag);
      camera.position.copy(this.pos).add(offset);
      const floor = sim.ground(camera.position.x, camera.position.z) + 3;
      camera.position.y = Math.max(camera.position.y, floor);
      camera.quaternion.copy(this.lag).multiply(jitter);
    }
    camera.updateMatrixWorld();
  }
}

/** Free camera around the jet for photo mode. */
export class PhotoOrbit {
  private yaw = 0.7;
  private pitch = 0.16;
  private distance = 24;

  drag(dx: number, dy: number): void {
    this.yaw -= dx * 0.005;
    this.pitch = clamp(this.pitch + dy * 0.005, -1.4, 1.4);
  }

  zoom(factor: number): void {
    this.distance = clamp(this.distance * factor, 11, 140);
  }

  apply(camera: PerspectiveCamera, centre: Vector3, ground: (x: number, z: number) => number): void {
    camera.fov = 45;
    camera.updateProjectionMatrix();
    camera.up.set(0, 1, 0);
    camera.position
      .set(Math.sin(this.yaw) * Math.cos(this.pitch), Math.sin(this.pitch), Math.cos(this.yaw) * Math.cos(this.pitch))
      .multiplyScalar(this.distance)
      .add(centre);
    camera.position.y = Math.max(camera.position.y, ground(camera.position.x, camera.position.z) + 2.5);
    camera.lookAt(centre);
    camera.updateMatrixWorld();
  }
}
