import { type Quaternion, Vector3 } from 'three';
import type { Settings } from '../app/settings';
import { angleBetween, clamp } from '../core/math';
import type { Guidance } from '../missions/missions';
import { approachAssist, autoThrottle, noviceAssist, steerToward } from '../physics/autopilot';
import { type Controls, type FlightBody, neutralControls } from '../physics/flight';
import { TouchPad } from './touch';

export type Action = 'missile' | 'bomb' | 'flares' | 'gear' | 'camera' | 'target' | 'photo' | 'pause' | 'mouse';

const KEY_ACTIONS: Record<string, Action> = {
  KeyF: 'missile',
  KeyB: 'bomb',
  KeyX: 'flares',
  KeyG: 'gear',
  KeyC: 'camera',
  KeyT: 'target',
  KeyP: 'photo',
  KeyM: 'mouse',
  Escape: 'pause',
};

/** Standard gamepad layout. */
const PAD_ACTIONS: Record<number, Action> = {
  1: 'missile', 2: 'photo', 3: 'target', 4: 'flares', 9: 'pause', 11: 'camera', 12: 'bomb', 13: 'gear',
};
const PAD = { a: 0, rb: 5, lt: 6, rt: 7, leftStick: 10 };

const FLIGHT_KEYS = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'KeyR', 'KeyH', 'KeyV', 'KeyZ', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft',
  'ArrowRight', 'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight',
]);

const MAX_AIM = 1.1;
const right = new Vector3();
const up = new Vector3();
const nose = new Vector3();
const axis = new Vector3();

const curve = (v: number): number => {
  const a = Math.abs(v);
  return a < 0.1 ? 0 : Math.sign(v) * ((a - 0.1) / 0.9) ** 1.4;
};

/** Merges keyboard, mouse, gamepad and touch into one set of flight controls. */
export class Input {
  gun = false;
  /** Where mouse aim points, world space; null when it is off. */
  aim: Vector3 | null = null;
  readonly touch: TouchPad;
  /** True while a mission takes the keys. */
  active = false;
  private readonly keys = new Set<string>();
  private readonly raw = neutralControls();
  private readonly soft = { pitch: 0, roll: 0, yaw: 0 };
  private throttle = 0.8;
  private mouseX = 0;
  private mouseY = 0;
  private mouseGun = false;
  private padBefore: boolean[] = [];

  constructor(
    surface: HTMLElement,
    touchRoot: HTMLElement,
    private readonly settings: Settings,
    private readonly onAction: (a: Action) => void,
  ) {
    this.touch = new TouchPad(touchRoot, onAction);
    window.addEventListener('keydown', (e) => {
      if (!this.active) return;
      const action = KEY_ACTIONS[e.code];
      if (!action && !FLIGHT_KEYS.has(e.code)) return;
      e.preventDefault();
      if (action) {
        if (!e.repeat) this.onAction(action);
      } else this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.release());
    surface.addEventListener('contextmenu', (e) => e.preventDefault());
    surface.addEventListener('pointerdown', (e) => {
      if (!this.active || e.pointerType !== 'mouse') return;
      if (e.button === 0) this.mouseGun = true;
      if (e.button === 2) this.onAction('missile');
      if (this.settings.mouseAim) this.capture(surface);
    });
    window.addEventListener('pointerup', (e) => {
      if (e.button === 0) this.mouseGun = false;
    });
    window.addEventListener('mousemove', (e) => {
      if (!this.active || !this.settings.mouseAim) return;
      this.mouseX += e.movementX;
      this.mouseY += e.movementY;
    });
    surface.addEventListener(
      'wheel',
      (e) => {
        if (!this.active) return;
        e.preventDefault();
        this.throttle = clamp(this.throttle - Math.sign(e.deltaY) * 0.05, 0, 1);
      },
      { passive: false },
    );
  }

  capture(surface: HTMLElement): void {
    if (document.pointerLockElement === surface) return;
    // Refused right after Escape or without a click; mouse aim then works while the pointer is over the page.
    const asked = surface.requestPointerLock() as Promise<void> | undefined;
    asked?.catch(() => undefined);
  }

  reset(): void {
    this.release();
    this.throttle = 0.8;
    this.touch.throttle = null;
    this.aim = null;
  }

  private release(): void {
    this.keys.clear();
    this.mouseGun = false;
    this.mouseX = this.mouseY = 0;
  }

  private key(...codes: string[]): number {
    return codes.some((c) => this.keys.has(c)) ? 1 : 0;
  }

  /** Reads the devices once per frame. */
  sample(body: FlightBody, view: Quaternion, dt: number): void {
    const { soft, raw, touch } = this;
    const ramp = (name: 'pitch' | 'roll' | 'yaw', to: number): void => {
      const rate = to === 0 ? 9 : 5;
      soft[name] += clamp(to - soft[name], -rate * dt, rate * dt);
    };
    // W and stick forward push the nose down, as in an aircraft.
    ramp('pitch', this.key('KeyS', 'ArrowDown') - this.key('KeyW', 'ArrowUp'));
    ramp('roll', this.key('KeyD', 'ArrowRight') - this.key('KeyA', 'ArrowLeft'));
    ramp('yaw', this.key('KeyE') - this.key('KeyQ'));
    let { pitch, roll, yaw } = soft;
    let burner = this.key('ShiftLeft', 'ShiftRight') === 1 || touch.held.has('burner');
    let brake = this.key('ControlLeft', 'ControlRight', 'KeyZ') === 1 || touch.held.has('brake');
    let cobra = this.key('KeyV') === 1 || touch.held.has('cobra');
    let gun = this.key('Space') === 1 || this.mouseGun || touch.held.has('gun');
    this.throttle = clamp(this.throttle + (this.key('KeyR') - this.key('KeyH')) * dt * 0.7, 0, 1);
    if (touch.throttle !== null) this.throttle = touch.throttle;
    pitch += curve(touch.y);
    roll += curve(touch.x);

    const pad = navigator.getGamepads().find((p) => p?.connected && p.mapping === 'standard');
    if (pad) {
      roll += curve(pad.axes[0]);
      pitch += curve(pad.axes[1]);
      yaw += curve(pad.axes[2]);
      this.throttle = clamp(this.throttle - curve(pad.axes[3]) * dt * 0.8, 0, 1);
      burner ||= pad.buttons[PAD.a].pressed || pad.buttons[PAD.rb].pressed;
      brake ||= pad.buttons[PAD.lt].value > 0.3;
      cobra ||= pad.buttons[PAD.leftStick]?.pressed === true;
      gun ||= pad.buttons[PAD.rt].value > 0.3;
      pad.buttons.forEach((b, i) => {
        if (b.pressed && !this.padBefore[i] && PAD_ACTIONS[i]) this.onAction(PAD_ACTIONS[i]);
        this.padBefore[i] = b.pressed;
      });
    }
    raw.pitch = clamp(this.settings.invert ? -pitch : pitch, -1, 1);
    raw.roll = clamp(roll, -1, 1);
    raw.yaw = clamp(yaw, -1, 1);
    raw.throttle = this.throttle;
    raw.burner = burner;
    raw.brake = brake;
    raw.cobra = cobra;
    this.gun = gun;

    if (this.settings.mouseAim) {
      const aim = (this.aim ??= body.forward(new Vector3()));
      right.set(1, 0, 0).applyQuaternion(view);
      up.set(0, 1, 0).applyQuaternion(view);
      aim.addScaledVector(right, this.mouseX * 0.0016).addScaledVector(up, -this.mouseY * 0.0016).normalize();
      // Keep it within reach of the nose, and on the screen.
      body.forward(nose);
      const off = angleBetween(nose, aim);
      if (off > MAX_AIM) aim.applyAxisAngle(axis.crossVectors(nose, aim).normalize(), MAX_AIM - off);
    } else this.aim = null;
    this.mouseX = this.mouseY = 0;
  }

  /** Turns the sampled input into controls for one physics step. `guide` is set with the landing gear down. */
  resolve(body: FlightBody, out: Controls, guide: Guidance | null): void {
    const { raw } = this;
    Object.assign(out, raw);
    const byHand = Math.abs(raw.pitch) + Math.abs(raw.roll) > 0.05;
    const novice = this.settings.scheme === 'novice';
    // The cobra needs the stick for itself.
    if (this.aim && !byHand && !raw.cobra) {
      steerToward(body, this.aim, out);
      if (Math.abs(raw.yaw) > 0.05) out.yaw = raw.yaw;
    } else {
      // Flying by hand takes the aim point along.
      if (this.aim) body.forward(this.aim);
      if (novice && guide) approachAssist(body, guide.path, guide.heading, guide.bank, out);
      else if (novice) noviceAssist(body, out);
    }
    if (novice && guide && !raw.burner) {
      if (guide.power) out.throttle = 1;
      else autoThrottle(body, out);
    }
  }
}
