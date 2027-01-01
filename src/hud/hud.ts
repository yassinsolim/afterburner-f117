import { type PerspectiveCamera, Vector3 } from 'three';
import { clamp, DEG, FEET, headingOf, KNOTS, wrapAngle } from '../core/math';
import { Craft, type SimEvent } from '../game/sim';
import type { Warnings } from '../game/warnings';
import { bracket, lsoCall, meatball, STRIP } from '../carrier/deck';
import { CanyonMission, CarrierMission, type Mission, StealthMission } from '../missions/missions';
import { ON_SPEED_AOA, type PilotStrain } from '../physics/flight';
import type { ViewMode } from '../render/director';
import { GLIDE_BOMB } from '../weapons/bomb';
import { radarRange, SWEEP } from '../weapons/radar';

const GREEN = '#4dffb4';
const CYAN = '#6fe9ff';
const RED = '#ff5340';
const AMBER = '#ffc54a';
const SHADE = 'rgba(0, 16, 14, 0.5)';
const FONT = '"Bahnschrift", "DIN Alternate", "Roboto Condensed", "Arial Narrow", ui-sans-serif, sans-serif';

export interface HudFrame {
  mission: Mission;
  camera: PerspectiveCamera;
  view: ViewMode;
  strain: PilotStrain;
  warnings: Warnings;
  /** Mouse aim direction. */
  aim: Vector3 | null;
  touch: boolean;
  dt: number;
}

interface Spot {
  x: number;
  y: number;
  /** In front of the camera. */
  front: boolean;
}

type Align = 'left' | 'center' | 'right';

const v = new Vector3();
const level = new Vector3();
const across = new Vector3();
const point = new Vector3();
const nose = new Vector3();
const rim = new Vector3();
const carrierSpot = new Vector3();

/** Short distance text: metres below 1 km, then kilometres. */
const distanceText = (m: number): string => (m < 1000 ? `${Math.round(m / 10) * 10} M` : `${(m / 1000).toFixed(1)} KM`);

/** Head-up display, drawn on its own canvas over the picture. */
export class Hud {
  private readonly g: CanvasRenderingContext2D;
  private w = 0;
  private h = 0;
  /** Size unit: 1 on a 1280x720 window. */
  private s = 1;
  private messages: { text: string; color: string; left: number }[] = [];
  private flash = 0;
  private hitMark = 0;
  private time = 0;

  constructor(readonly canvas: HTMLCanvasElement) {
    this.g = canvas.getContext('2d')!;
    this.resize();
  }

  resize(): void {
    const ratio = Math.min(window.devicePixelRatio, 2);
    this.w = window.innerWidth;
    this.h = window.innerHeight;
    this.canvas.width = Math.round(this.w * ratio);
    this.canvas.height = Math.round(this.h * ratio);
    this.g.setTransform(ratio, 0, 0, ratio, 0, 0);
    this.s = clamp(Math.min(this.w / 1180, this.h / 720), 0.62, 1.5);
  }

  reset(): void {
    this.messages = [];
    this.flash = this.hitMark = 0;
    this.clear();
  }

  clear(): void {
    this.g.clearRect(0, 0, this.w, this.h);
  }

  handle(events: readonly SimEvent[], mission: Mission): void {
    for (const e of events) {
      if (e.type === 'damage') this.flash = Math.min(1, this.flash + 0.2 + e.amount / 60);
      else if (e.type === 'message') this.say(e.text, e.tone === 'bad' ? RED : e.tone === 'good' ? GREEN : CYAN);
      else if (e.type === 'noLock') this.say('NO LOCK', AMBER, 0.8);
      else if (e.type === 'spoofed') this.say('MISSILE DECOYED', GREEN, 1.4);
      else if (e.type === 'spark') this.hitMark = Math.max(this.hitMark, e.pos.distanceTo(mission.sim.player.target?.pos ?? e.pos) < 30 ? 0.15 : 0);
      else if (e.type === 'kill' && e.target !== mission.sim.player) this.say(`${e.target.callsign} DESTROYED`, GREEN);
      else if (e.type === 'alarm') this.say('DETECTED BY RADAR', RED);
      else if (e.type === 'bomb') this.say('BOMB AWAY', CYAN, 1.3);
      else if (e.type === 'gate' && e.passed && mission instanceof CanyonMission && mission.delta !== null) {
        const d = mission.delta;
        this.say(`${d > 0 ? '+' : '-'}${Math.abs(d).toFixed(2)}`, d > 0 ? RED : GREEN, 1.3);
      }
    }
  }

  private say(text: string, color: string, left = 2.6): void {
    this.messages = this.messages.filter((m) => m.text !== text).slice(-2);
    this.messages.push({ text, color, left });
  }

  private project(p: Vector3, camera: PerspectiveCamera, direction = false): Spot {
    v.copy(p);
    if (direction) v.multiplyScalar(5000).add(camera.position);
    v.applyMatrix4(camera.matrixWorldInverse);
    const front = v.z < -0.1;
    // Behind the camera the projection mirrors; keep the side it is really on.
    const depth = Math.max(Math.abs(v.z), 0.1);
    const f = this.h / 2 / Math.tan((camera.fov * DEG) / 2);
    return { x: this.w / 2 + (v.x / depth) * f, y: this.h / 2 - (v.y / depth) * f, front };
  }

  private text(t: string, x: number, y: number, size: number, color: string, align: Align = 'left', weight = 600): void {
    const { g } = this;
    g.font = `${weight} ${size * this.s}px ${FONT}`;
    g.textAlign = align;
    g.textBaseline = 'middle';
    g.lineWidth = 3 * this.s;
    g.lineJoin = 'round';
    g.strokeStyle = SHADE;
    g.strokeText(t, x, y);
    g.fillStyle = color;
    g.fillText(t, x, y);
  }

  /** Strokes a path twice, dark below, so it reads on bright sky and on dark water. */
  private line(color: string, width: number, draw: (p: Path2D) => void): void {
    const { g } = this;
    const path = new Path2D();
    draw(path);
    g.strokeStyle = SHADE;
    g.lineWidth = (width + 2) * this.s;
    g.stroke(path);
    g.strokeStyle = color;
    g.lineWidth = width * this.s;
    g.stroke(path);
  }

  draw(f: HudFrame): void {
    const { g } = this;
    this.time += f.dt;
    this.flash = Math.max(0, this.flash - f.dt * 1.8);
    this.hitMark = Math.max(0, this.hitMark - f.dt);
    this.clear();
    this.strain(f);
    const { player } = f.mission.sim;
    if (player.alive) {
      g.save();
      this.ladder(f);
      this.symbols(f);
      g.restore();
      this.targets(f);
      if (f.mission instanceof StealthMission) this.bombSight(f);
      this.landingAid(f);
      this.gateMarker(f);
      this.tapes(f);
      this.threatArrow(f);
      this.warningText(f);
    }
    this.radar(f);
    this.status(f);
    this.messageList(f.dt);
  }

  private strain(f: HudFrame): void {
    const { g, w, h } = this;
    const shade = (color: string, amount: number, inner: number): void => {
      if (amount < 0.02) return;
      const r = Math.hypot(w, h) / 2;
      const fill = g.createRadialGradient(w / 2, h / 2, r * inner, w / 2, h / 2, r);
      fill.addColorStop(0, `rgba(${color}, ${Math.max(0, amount - 0.55) * 1.3})`);
      fill.addColorStop(1, `rgba(${color}, ${Math.min(1, amount * 1.25)})`);
      g.fillStyle = fill;
      g.fillRect(0, 0, w, h);
    };
    const { blackout, redout } = f.strain;
    shade('0, 0, 0', blackout * 0.95, 0.75 * (1 - blackout));
    shade('140, 0, 0', redout * 0.85, 0.7 * (1 - redout));
    shade('255, 40, 20', this.flash * 0.4, 0.55);
  }

  private ladder(f: HudFrame): void {
    const { s } = this;
    const body = f.mission.sim.player.body;
    body.forward(nose);
    level.copy(nose).setY(0);
    // Straight up or down the nose has no heading; the belly or the spine has.
    if (level.lengthSq() < 1e-4) body.up(level).setY(0).multiplyScalar(-Math.sign(nose.y));
    level.normalize();
    across.set(-level.z, 0, level.x);
    const centre = this.project(nose, f.camera, true);
    const reach = 205 * s;
    const pitch = body.pitchAngle / DEG;
    const at = (deg: number, side: number): Spot => {
      point.copy(level).multiplyScalar(Math.cos(deg * DEG)).addScaledVector(across, side);
      point.y += Math.sin(deg * DEG);
      return this.project(point, f.camera, true);
    };
    const from = Math.ceil((pitch - 24) / 10) * 10;
    for (let deg = from; deg <= pitch + 24; deg += 10) {
      if (Math.abs(deg) > 90) continue;
      const wide = deg === 0 ? 0.34 : 0.15;
      const gap = 0.06;
      const mid = at(deg, 0);
      const off = Math.hypot(mid.x - centre.x, mid.y - centre.y);
      if (!mid.front || off > reach) continue;
      const a = at(deg, -wide);
      const b = at(deg, -gap);
      const c = at(deg, gap);
      const d = at(deg, wide);
      const tick = at(deg + (deg > 0 ? -1.4 : 1.4), -wide);
      const tx = tick.x - a.x;
      const ty = tick.y - a.y;
      this.g.globalAlpha = clamp((reach - off) / (40 * s), 0, 1) * 0.9;
      this.g.setLineDash(deg < 0 ? [7 * s, 5 * s] : []);
      this.line(GREEN, deg === 0 ? 1.6 : 1.4, (p) => {
        p.moveTo(a.x, a.y);
        p.lineTo(b.x, b.y);
        p.moveTo(c.x, c.y);
        p.lineTo(d.x, d.y);
        if (deg === 0) return;
        p.moveTo(a.x, a.y);
        p.lineTo(a.x + tx, a.y + ty);
        p.moveTo(d.x, d.y);
        p.lineTo(d.x + tx, d.y + ty);
      });
      this.g.setLineDash([]);
      if (deg !== 0) {
        const ux = (a.x - b.x) * 0.18;
        const uy = (a.y - b.y) * 0.18;
        this.text(String(Math.abs(deg)), a.x + ux, a.y + uy, 12, GREEN, 'center');
        this.text(String(Math.abs(deg)), d.x - ux, d.y - uy, 12, GREEN, 'center');
      }
    }
    this.g.globalAlpha = 1;
  }

  private symbols(f: HudFrame): void {
    const { s } = this;
    const { sim } = f.mission;
    const { player } = sim;
    const body = player.body;
    // Boresight.
    const n = this.project(body.forward(nose), f.camera, true);
    if (n.front) {
      this.line(GREEN, 1.6, (p) => {
        p.moveTo(n.x - 18 * s, n.y);
        p.lineTo(n.x - 6 * s, n.y);
        p.lineTo(n.x, n.y + 6 * s);
        p.lineTo(n.x + 6 * s, n.y);
        p.lineTo(n.x + 18 * s, n.y);
      });
      const lock = player.lock;
      if (player.target && lock.state !== 'LOCKED') {
        // Seeker cone.
        this.g.globalAlpha = 0.35;
        const r = (Math.tan(lock.spec.cone) * this.h) / 2 / Math.tan((f.camera.fov * DEG) / 2);
        this.line(GREEN, 1, (p) => p.arc(n.x, n.y, r, 0, Math.PI * 2));
        this.g.globalAlpha = 1;
      }
    }
    // Flight path marker.
    if (body.airspeed > 20) {
      const m = this.project(point.copy(body.vel).normalize(), f.camera, true);
      if (m.front) {
        const r = 7 * s;
        this.line(CYAN, 1.5, (p) => {
          p.arc(m.x, m.y, r, 0, Math.PI * 2);
          p.moveTo(m.x - r, m.y);
          p.lineTo(m.x - r * 2.4, m.y);
          p.moveTo(m.x + r, m.y);
          p.lineTo(m.x + r * 2.4, m.y);
          p.moveTo(m.x, m.y - r);
          p.lineTo(m.x, m.y - r * 1.9);
        });
      }
    }
    if (f.aim) {
      const a = this.project(f.aim, f.camera, true);
      if (a.front) {
        this.line('#ffffff', 1.6, (p) => {
          p.arc(a.x, a.y, 15 * s, 0, Math.PI * 2);
          p.moveTo(a.x + 2 * s, a.y);
          p.arc(a.x, a.y, 1.5 * s, 0, Math.PI * 2);
        });
      }
    }
    // Lead-computing sight.
    const shot = sim.gunSolution(point);
    if (shot) {
      const a = this.project(point, f.camera);
      if (a.front) {
        const inRange = shot.range < 1300;
        const color = inRange ? RED : AMBER;
        const r = 17 * s;
        this.line(color, 1.8, (p) => {
          p.arc(a.x, a.y, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * clamp(1 - shot.range / 2200, 0.05, 1));
          p.moveTo(a.x + 2.2 * s, a.y);
          p.arc(a.x, a.y, 2.2 * s, 0, Math.PI * 2);
          for (let i = 0; i < 4; i++) {
            const k = (i * Math.PI) / 2;
            p.moveTo(a.x + Math.cos(k) * r, a.y + Math.sin(k) * r);
            p.lineTo(a.x + Math.cos(k) * (r + 6 * s), a.y + Math.sin(k) * (r + 6 * s));
          }
        });
        if (this.hitMark > 0) {
          this.line('#ffffff', 2, (p) => {
            for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
              p.moveTo(a.x + x * 7 * s, a.y + y * 7 * s);
              p.lineTo(a.x + x * 14 * s, a.y + y * 14 * s);
            }
          });
        }
      }
    }
  }

  private targets(f: HudFrame): void {
    const { s } = this;
    const { sim } = f.mission;
    const { player } = sim;
    for (const t of sim.targets()) {
      const p = this.project(t.pos, f.camera);
      const main = t === player.target;
      const range = t.pos.distanceTo(player.pos);
      const color = t.ace ? RED : main ? GREEN : CYAN;
      if (p.front && p.x > 0 && p.x < this.w && p.y > 0 && p.y < this.h) {
        const r = (main ? 19 : 11) * s;
        if (main) {
          const { lock } = player;
          const locked = lock.state === 'LOCKED';
          // Brackets, then a diamond that closes in on them as the seeker locks.
          this.line(locked ? RED : color, 1.8, (q) => {
            for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
              q.moveTo(p.x + x * r, p.y + y * r * 0.45);
              q.lineTo(p.x + x * r, p.y + y * r);
              q.lineTo(p.x + x * r * 0.45, p.y + y * r);
            }
          });
          if (lock.state !== 'SEARCH') {
            const k = r * (locked ? 1.45 : 1.45 + (1 - lock.progress) * 3.5);
            this.line(locked ? RED : AMBER, 2, (q) => {
              q.moveTo(p.x, p.y - k);
              q.lineTo(p.x + k, p.y);
              q.lineTo(p.x, p.y + k);
              q.lineTo(p.x - k, p.y);
              q.closePath();
            });
          }
          this.text(t.callsign, p.x + r + 7 * s, p.y - 9 * s, 13, color);
          this.text(distanceText(range), p.x + r + 7 * s, p.y + 6 * s, 13, color);
          const bar = 46 * s;
          this.g.fillStyle = SHADE;
          this.g.fillRect(p.x + r + 7 * s, p.y + 16 * s, bar, 4 * s);
          this.g.fillStyle = color;
          this.g.fillRect(p.x + r + 7 * s, p.y + 16 * s, bar * (t.hp / t.maxHp), 4 * s);
          const state = locked ? 'LOCKED' : lock.state === 'LOCKING' ? 'LOCKING' : 'SEARCH';
          this.text(state, p.x, p.y + r * 1.45 + 14 * s, 13, locked ? RED : AMBER, 'center', 700);
        } else {
          this.line(color, 1.3, (q) => q.rect(p.x - r, p.y - r, r * 2, r * 2));
          this.text(distanceText(range), p.x, p.y + r + 10 * s, 11, color, 'center');
        }
      } else if (main) {
        this.pointer(p, color, `${t.callsign} ${distanceText(range)}`, 0.62);
      }
    }
  }

  /** Arrow on an ellipse between the tapes that points at something off the screen. */
  private pointer(p: Spot, color: string, label: string, spread: number): void {
    const { s, w, h } = this;
    const a = Math.atan2(p.y - h / 2, p.x - w / 2);
    const x = w / 2 + Math.cos(a) * Math.min(w / 2 - 84 * s, 300 * s) * 1.3 * spread;
    const y = h / 2 + Math.sin(a) * h * 0.46 * spread;
    this.line(color, 2.4, (q) => {
      for (const k of [0, -8]) {
        const cx = x + Math.cos(a) * k * s;
        const cy = y + Math.sin(a) * k * s;
        q.moveTo(cx + Math.cos(a + 2.4) * 15 * s, cy + Math.sin(a + 2.4) * 15 * s);
        q.lineTo(cx + Math.cos(a) * 8 * s, cy + Math.sin(a) * 8 * s);
        q.lineTo(cx + Math.cos(a - 2.4) * 15 * s, cy + Math.sin(a - 2.4) * 15 * s);
      }
    });
    if (label) this.text(label, x - Math.cos(a) * 34 * s, y - Math.sin(a) * 26 * s, 12, color, 'center');
  }

  /** The next gate, or the place a mission wants the player to go. */
  private gateMarker(f: HudFrame): void {
    const { mission } = f;
    const gated = mission instanceof CanyonMission || mission instanceof CarrierMission;
    const at = gated ? mission.gates[mission.next]?.pos : mission instanceof StealthMission ? mission.goal : null;
    if (!at) return;
    const name = gated ? `${mission instanceof CanyonMission ? 'GATE' : 'BEACON'} ${mission.next + 1}` : 'EXFIL';
    const range = at.distanceTo(mission.sim.player.pos);
    const p = this.project(at, f.camera);
    if (p.front && p.x > 0 && p.x < this.w && p.y > 0 && p.y < this.h) {
      if (range < 260) return;
      this.text(name, p.x, p.y - 30 * this.s, 12, CYAN, 'center');
      this.text(distanceText(range), p.x, p.y + 30 * this.s, 12, CYAN, 'center');
    } else this.pointer(p, CYAN, name, 0.6);
  }

  /** Where a bomb dropped now would land, with the fall line from the flight path marker. */
  private bombSight(f: HudFrame): void {
    const { s } = this;
    const { sim } = f.mission;
    const { body, bombs } = sim.player;
    const sight = bombs > 0 ? sim.bombSight(point) : null;
    if (!sight) return;
    const ring = (radius: number): void => {
      // A circle on the ground, so the reticle lies on the terrain.
      const spots: Spot[] = [];
      for (let i = 0; i < 24; i++) {
        const a = (i / 24) * Math.PI * 2;
        rim.set(point.x + Math.cos(a) * radius, 0, point.z + Math.sin(a) * radius);
        rim.y = sim.ground(rim.x, rim.z) + 1;
        spots.push(this.project(rim, f.camera));
      }
      if (spots.some((q) => !q.front)) return;
      this.line(color, 1.8, (p) => {
        spots.forEach((q, i) => (i ? p.lineTo(q.x, q.y) : p.moveTo(q.x, q.y)));
        p.closePath();
      });
    };
    const color = sight.site ? RED : AMBER;
    const a = this.project(point, f.camera);
    if (!a.front) return;
    const m = this.project(rim.copy(body.vel).normalize(), f.camera, true);
    this.g.globalAlpha = 0.7;
    if (m.front) {
      this.line(color, 1.2, (p) => {
        p.moveTo(m.x, m.y + 7 * s);
        p.lineTo(a.x, a.y);
      });
    }
    this.g.globalAlpha = 1;
    ring(GLIDE_BOMB.capture);
    this.line(color, 2, (p) => {
      p.moveTo(a.x - 15 * s, a.y);
      p.lineTo(a.x + 15 * s, a.y);
      p.moveTo(a.x, a.y - 15 * s);
      p.lineTo(a.x, a.y + 15 * s);
      p.moveTo(a.x + 8 * s, a.y);
      p.arc(a.x, a.y, 8 * s, 0, Math.PI * 2);
    });
    // On the left: the target box has its text on the right.
    this.text(sight.site ? 'DROP (B)' : 'CCIP', a.x - 42 * s, a.y - 10 * s, 14, color, 'right', 800);
    this.text(`${sight.time.toFixed(1)} S`, a.x - 42 * s, a.y + 8 * s, 12, color, 'right');
  }

  /** Meatball, angle of attack indexer and the officer's calls for the approach to the carrier. */
  private landingAid(f: HudFrame): void {
    const { s, w, h, g } = this;
    const { mission } = f;
    if (!(mission instanceof CarrierMission)) return;
    const { body } = mission.sim.player;
    const a = mission.approach;
    if (mission.deck.state === 'ready') {
      if (this.time % 1 < 0.7) this.text(f.touch ? 'HOLD AB TO LAUNCH' : 'HOLD SHIFT TO LAUNCH', w / 2, h * 0.64, 24, AMBER, 'center', 800);
      return;
    }
    if (!a || mission.next < mission.gates.length) return;
    const mid = h / 2;
    const lx = w / 2 - Math.min(205 * s, w * 0.3);
    const ball = meatball(a.glide);
    const half = 62 * s;
    g.fillStyle = 'rgba(0, 14, 12, 0.62)';
    g.fillRect(lx - 11 * s, mid - half - 10 * s, 22 * s, half * 2 + 20 * s);
    // Datum lights: a centred ball is level with them.
    g.fillStyle = GREEN;
    for (const side of [-1, 1]) {
      for (let i = 0; i < 3; i++) {
        g.beginPath();
        g.arc(lx + side * (20 + i * 11) * s, mid, 3.6 * s, 0, Math.PI * 2);
        g.fill();
      }
    }
    g.fillStyle = ball <= -0.8 ? RED : AMBER;
    g.beginPath();
    g.arc(lx, mid - ball * half, 9 * s, 0, Math.PI * 2);
    g.fill();
    // Line-up: the runway line against the centre tick.
    const ly = mid + half + 26 * s;
    const reach = 40 * s;
    const off = clamp(-a.course / 3, -1, 1) * reach;
    this.line(GREEN, 1.3, (p) => {
      p.moveTo(lx - reach, ly);
      p.lineTo(lx + reach, ly);
      p.moveTo(lx, ly - 6 * s);
      p.lineTo(lx, ly + 6 * s);
    });
    this.line(Math.abs(a.course) < 0.8 ? GREEN : AMBER, 3, (p) => {
      p.moveTo(lx + off, ly - 8 * s);
      p.lineTo(lx + off, ly + 8 * s);
    });
    this.text(distanceText(Math.max(0, STRIP.aim - a.along)), lx, ly + 20 * s, 12, GREEN, 'center');

    // Indexer: top chevron slow, ring on speed, bottom chevron fast.
    const ix = w / 2 + Math.min(205 * s, w * 0.3);
    const speed = bracket(body.aoa);
    const lamp = (on: boolean, color: string, draw: (p: Path2D) => void): void => {
      g.globalAlpha = on ? 1 : 0.22;
      this.line(color, on ? 4 : 2, draw);
      g.globalAlpha = 1;
    };
    const chevron = (y: number, up: 1 | -1) => (p: Path2D) => {
      p.moveTo(ix - 11 * s, y - 6 * s * up);
      p.lineTo(ix, y + 6 * s * up);
      p.lineTo(ix + 11 * s, y - 6 * s * up);
    };
    lamp(speed === 'slow', RED, chevron(mid - 32 * s, 1));
    lamp(speed === 'on speed', AMBER, (p) => p.arc(ix, mid, 9 * s, 0, Math.PI * 2));
    lamp(speed === 'fast', GREEN, chevron(mid + 32 * s, -1));
    this.text(speed.toUpperCase(), ix, mid + 62 * s, 12, speed === 'on speed' ? GREEN : AMBER, 'center');

    // The bracket beside the flight path marker: its centre is the approach angle of attack.
    const m = this.project(point.copy(body.vel).normalize(), f.camera, true);
    if (m.front) {
      const y = m.y + clamp((body.aoa - ON_SPEED_AOA) / DEG, -5, 5) * 9 * s;
      const x = m.x - 26 * s;
      this.line(speed === 'on speed' ? GREEN : AMBER, 1.8, (p) => {
        for (const d of [-14, 0, 14]) {
          p.moveTo(x - 9 * s, y + d * s);
          p.lineTo(x, y + d * s);
        }
        p.moveTo(x - 9 * s, y - 14 * s);
        p.lineTo(x - 9 * s, y + 14 * s);
      });
    }
    if (!body.gearDown) this.text('GEAR AND HOOK (G)', w / 2, h * 0.64, 22, this.time % 0.5 < 0.3 ? RED : AMBER, 'center', 800);
    else if (a.along > -2500) {
      const call = lsoCall(a, body.aoa);
      this.text(call, w / 2, h * 0.64, 19, call === 'ON THE BALL' ? GREEN : call === 'WAVE OFF' ? RED : AMBER, 'center', 800);
    }
  }

  private tape(x: number, value: number, step: number, perUnit: number, side: 1 | -1): void {
    const { g, s, h } = this;
    const half = 118 * s;
    const mid = h / 2;
    g.save();
    g.beginPath();
    g.rect(side > 0 ? x - 2 * s : x - 72 * s, mid - half, 74 * s, half * 2);
    g.clip();
    const first = Math.ceil((value - half / perUnit) / step) * step;
    this.line(GREEN, 1.3, (p) => {
      p.moveTo(x, mid - half);
      p.lineTo(x, mid + half);
      for (let t = first; t < value + half / perUnit; t += step) {
        if (t < 0) continue;
        const y = mid - (t - value) * perUnit;
        p.moveTo(x, y);
        p.lineTo(x + side * (Math.round(t / step) % 5 === 0 ? 12 : 6) * s, y);
      }
    });
    for (let t = first; t < value + half / perUnit; t += step) {
      if (t < 0 || Math.round(t / step) % 5 !== 0) continue;
      const y = mid - (t - value) * perUnit;
      if (Math.abs(y - mid) > 17 * s) this.text(String(t), x + side * 16 * s, y, 12, GREEN, side > 0 ? 'left' : 'right');
    }
    g.restore();
  }

  private readout(x: number, y: number, value: string, side: 1 | -1): void {
    const { g, s } = this;
    const w = 74 * s;
    const h = 13 * s;
    const box = new Path2D();
    box.moveTo(x, y);
    box.lineTo(x + side * 9 * s, y - h);
    box.lineTo(x + side * w, y - h);
    box.lineTo(x + side * w, y + h);
    box.lineTo(x + side * 9 * s, y + h);
    box.closePath();
    g.fillStyle = 'rgba(0, 18, 15, 0.72)';
    g.fill(box);
    g.strokeStyle = GREEN;
    g.lineWidth = 1.5 * s;
    g.stroke(box);
    this.text(value, x + side * (w - 6 * s), y + s, 18, GREEN, side > 0 ? 'right' : 'left', 700);
  }

  private tapes(f: HudFrame): void {
    const { s, w, h, g } = this;
    const { player } = f.mission.sim;
    const b = player.body;
    const reach = Math.min(300 * s, w / 2 - 84 * s);
    const left = w / 2 - reach;
    const right = w / 2 + reach;
    const mid = h / 2;
    const knots = b.airspeed * KNOTS;
    const feet = b.pos.y * FEET;
    this.tape(left, knots, 10, 1.15 * s, -1);
    this.tape(right, feet, 100, 0.115 * s, 1);
    this.readout(left, mid, String(Math.round(knots)), -1);
    this.readout(right, mid, String(Math.max(0, Math.round(feet))), 1);
    this.text('KTS', left - 4 * s, mid - 130 * s, 12, GREEN, 'right');
    this.text('FT', right + 4 * s, mid - 130 * s, 12, GREEN);
    const below = mid + 134 * s;
    this.text(`M ${b.mach.toFixed(2)}`, left, below, 15, b.mach >= 1 ? CYAN : GREEN, 'right');
    const hard = Math.abs(b.g) > 7;
    this.text(`G ${b.g.toFixed(1)}`, left, below + 19 * s, 15, hard ? AMBER : GREEN, 'right');
    this.text(`AOA ${(b.aoa / DEG).toFixed(0)}`, left, below + 38 * s, 13, b.stalled ? RED : GREEN, 'right');
    const climb = Math.round((b.vel.y * FEET * 60) / 100) * 100;
    this.text(`VS ${climb > 0 ? '+' : ''}${climb}`, right, below, 13, GREEN);
    const over = (b.pos.y - f.mission.sim.ground(b.pos.x, b.pos.z)) * FEET;
    this.text(`RA ${Math.round(over)}`, right, below + 18 * s, 13, over < 200 ? AMBER : GREEN);

    // Throttle, with the burner as the part above the gap.
    const tx = left - 92 * s;
    const length = 150 * s;
    const top = mid - length / 2;
    if (tx > 8) {
      g.fillStyle = SHADE;
      g.fillRect(tx, top, 7 * s, length);
      g.fillStyle = GREEN;
      const dry = length * 0.76;
      g.fillRect(tx, top + length - dry * b.spool, 7 * s, dry * b.spool);
      g.fillStyle = AMBER;
      const wet = length * 0.22 * b.burner;
      g.fillRect(tx, top + length * 0.22 - wet, 7 * s, wet);
      this.text(b.burner > 0.4 ? 'AB' : `${Math.round(b.spool * 100)}`, tx + 3.5 * s, top + length + 11 * s, 12, b.burner > 0.4 ? AMBER : GREEN, 'center');
      if (b.brake > 0.2) this.text('BRK', tx + 3.5 * s, top - 11 * s, 12, AMBER, 'center');
    }

    // Heading.
    const heading = headingOf(b.forward(nose)) / DEG;
    const hy = 30 * s;
    const per = 4.2 * s;
    // On touch screens the buttons start right of the compass.
    const half = f.touch ? Math.min(70, w * 0.2) : Math.min(150 * s, w * 0.2);
    g.save();
    g.beginPath();
    g.rect(w / 2 - half, 0, half * 2, 52 * s);
    g.clip();
    const start = Math.ceil((heading - half / per) / 5) * 5;
    this.line(GREEN, 1.3, (p) => {
      for (let d = start; d < heading + half / per; d += 5) {
        const x = w / 2 + (d - heading) * per;
        p.moveTo(x, hy);
        p.lineTo(x, hy - (d % 10 === 0 ? 9 : 5) * s);
      }
    });
    for (let d = start; d < heading + half / per; d += 5) {
      if (d % 30 !== 0) continue;
      const deg = (d + 720) % 360;
      const name = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' }[deg] ?? String(deg / 10).padStart(2, '0');
      this.text(name, w / 2 + (d - heading) * per, hy - 18 * s, 13, GREEN, 'center');
    }
    g.restore();
    this.text(`${String(Math.round(heading) % 360).padStart(3, '0')}°`, w / 2, hy + 17 * s, 15, GREEN, 'center', 700);
    this.line(GREEN, 1.5, (p) => {
      p.moveTo(w / 2 - 5 * s, hy + 8 * s);
      p.lineTo(w / 2, hy + 2 * s);
      p.lineTo(w / 2 + 5 * s, hy + 8 * s);
    });
  }

  private radar(f: HudFrame): void {
    const { g, s, h } = this;
    const { sim } = f.mission;
    const r = (f.touch ? 62 : 84) * s;
    const x = 22 * s + r;
    const y = f.touch ? 78 * s + r : h - 30 * s - r;
    const range = f.mission instanceof CanyonMission ? 3000 : 8000;
    const heading = headingOf(sim.player.body.forward(nose));
    g.fillStyle = 'rgba(0, 24, 20, 0.5)';
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
    this.line(GREEN, 1.3, (p) => p.arc(x, y, r, 0, Math.PI * 2));
    g.globalAlpha = 0.4;
    this.line(GREEN, 1, (p) => {
      p.arc(x, y, r / 2, 0, Math.PI * 2);
      for (const a of [-Math.PI / 2 - 0.3, -Math.PI / 2 + 0.3]) {
        p.moveTo(x, y);
        p.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
      }
    });
    g.globalAlpha = 1;
    // Sweep.
    const sweep = this.time * 2.2;
    g.save();
    g.beginPath();
    g.moveTo(x, y);
    g.arc(x, y, r, sweep - 0.7, sweep);
    g.closePath();
    const fade = g.createConicGradient(sweep - 0.7, x, y);
    fade.addColorStop(0, 'rgba(77, 255, 180, 0)');
    fade.addColorStop(0.7 / (Math.PI * 2), 'rgba(77, 255, 180, 0.28)');
    fade.addColorStop(0.7 / (Math.PI * 2) + 0.001, 'rgba(77, 255, 180, 0)');
    g.fillStyle = fade;
    g.fill();
    g.restore();

    const place = (p: Vector3): { x: number; y: number; edge: boolean } => {
      const dx = p.x - sim.player.pos.x;
      const dz = p.z - sim.player.pos.z;
      const a = wrapAngle(Math.atan2(dx, -dz) - heading);
      const raw = Math.hypot(dx, dz) / range;
      const d = Math.min(raw, 1) * (r - 5 * s);
      return { x: x + Math.sin(a) * d, y: y - Math.cos(a) * d, edge: raw > 1 };
    };
    if (f.mission instanceof CanyonMission || f.mission instanceof CarrierMission) {
      const { gates, next } = f.mission;
      gates.slice(next, next + 4).forEach((gate, i) => {
        const p = place(gate.pos);
        if (p.edge && i > 0) return;
        g.globalAlpha = i === 0 ? 1 : 0.5;
        this.line(CYAN, 1.6, (q) => q.arc(p.x, p.y, 4 * s, 0, Math.PI * 2));
      });
      g.globalAlpha = 1;
    }
    // Beams of the search radars, as far as they see this aircraft.
    const reach = (radarRange(sim.player.spec) / range) * (r - 5 * s);
    g.fillStyle = 'rgba(255, 83, 64, 0.3)';
    g.save();
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.clip();
    for (const t of sim.sites) {
      if (t.kind !== 'search' || !t.alive) continue;
      const dx = t.pos.x - sim.player.pos.x;
      const dz = t.pos.z - sim.player.pos.z;
      const a = Math.atan2(dx, -dz) - heading;
      const d = (Math.hypot(dx, dz) / range) * (r - 5 * s);
      const px = x + Math.sin(a) * d;
      const py = y - Math.cos(a) * d;
      const beam = t.azimuth - heading - Math.PI / 2;
      g.beginPath();
      g.moveTo(px, py);
      g.arc(px, py, reach, beam - SWEEP.halfWidth, beam + SWEEP.halfWidth);
      g.fill();
    }
    g.restore();
    if (f.mission.carrier) {
      const p = place(carrierSpot.set(f.mission.carrier.x, 0, f.mission.carrier.z));
      this.line(GREEN, 1.6, (q) => q.rect(p.x - 2 * s, p.y - 5 * s, 4 * s, 10 * s));
    }
    for (const t of sim.targets()) {
      const p = place(t.pos);
      g.fillStyle = t === sim.player.target ? RED : AMBER;
      g.globalAlpha = p.edge ? 0.45 : 1;
      const k = (t === sim.player.target ? 4.2 : 3.2) * s;
      g.beginPath();
      if (t instanceof Craft) {
        g.moveTo(p.x, p.y - k);
        g.lineTo(p.x + k, p.y + k);
        g.lineTo(p.x - k, p.y + k);
      } else g.rect(p.x - k * 0.8, p.y - k * 0.8, k * 1.6, k * 1.6);
      g.fill();
    }
    g.globalAlpha = 1;
    for (const m of sim.missiles) {
      const hostile = m.target === sim.player;
      if (hostile && this.time % 0.25 < 0.1) continue;
      const p = place(m.pos);
      g.fillStyle = hostile ? '#ffffff' : CYAN;
      g.beginPath();
      g.arc(p.x, p.y, 2.4 * s, 0, Math.PI * 2);
      g.fill();
    }
    this.line(GREEN, 1.8, (p) => {
      p.moveTo(x, y - 6 * s);
      p.lineTo(x + 4.5 * s, y + 5 * s);
      p.lineTo(x, y + 2.5 * s);
      p.lineTo(x - 4.5 * s, y + 5 * s);
      p.closePath();
    });
    if (!f.touch) this.text(`${range / 1000} KM`, x + r * 0.78, y + r * 0.9, 11, GREEN);
  }

  private status(f: HudFrame): void {
    const { g, s, w, h } = this;
    const { mission } = f;
    const { sim } = mission;
    const p = sim.player;
    this.text(mission.progress(), 22 * s, 26 * s, 17, GREEN, 'left', 700);
    this.text(mission.objective.toUpperCase(), 22 * s, 47 * s, 12, CYAN);
    this.text(String(sim.score).padStart(6, '0'), w - 22 * s, 26 * s, 21, GREEN, 'right', 700);
    if (mission instanceof CanyonMission) {
      const d = mission.delta;
      if (d !== null) this.text(`${d > 0 ? '+' : '-'}${Math.abs(d).toFixed(2)}`, w - 22 * s, 48 * s, 14, d > 0 ? RED : GREEN, 'right');
    } else if (mission instanceof CarrierMission) {
      const { gear, gearDown } = p.body;
      const moving = gear > 0 && gear < 1;
      this.text(moving ? 'GEAR MOVING' : gearDown ? 'GEAR + HOOK DOWN' : 'GEAR UP', w - 22 * s, 48 * s, 13, moving ? AMBER : gearDown ? GREEN : CYAN, 'right');
    } else this.text(`KILLS ${sim.kills}`, w - 22 * s, 48 * s, 13, CYAN, 'right');

    const rows: [string, string, boolean][] = [
      ['GUN', String(p.rounds), p.rounds === 0],
      ['FOX-2', String(p.missiles), p.missiles === 0],
      ['FLARE', String(p.flares), p.flares === 0],
    ];
    const right = w - 22 * s;
    if (mission instanceof StealthMission) rows.unshift(['BOMB', String(p.bombs), p.bombs === 0]);
    let y = f.touch ? 74 * s : h - (43 + 23 * rows.length) * s;
    for (const [name, value, out] of rows) {
      const color = out ? RED : GREEN;
      this.text(name, right - 88 * s, y, 13, color, 'right');
      this.text(value, right, y, 17, color, 'right', 700);
      if (name === 'FOX-2') {
        // Reload of the two rails.
        p.rails.forEach((left, i) => {
          const x = right - (76 - i * 17) * s;
          g.fillStyle = SHADE;
          g.fillRect(x, y - 3 * s, 14 * s, 6 * s);
          g.fillStyle = left > 0 ? AMBER : color;
          if (!out) g.fillRect(x, y - 3 * s, 14 * s * (1 - left / 3), 6 * s);
        });
      }
      y += 23 * s;
    }
    const hp = clamp(p.hp / p.maxHp, 0, 1);
    const width = 128 * s;
    g.fillStyle = SHADE;
    g.fillRect(right - width, y - 3 * s, width, 9 * s);
    g.fillStyle = hp < 0.35 ? RED : hp < 0.65 ? AMBER : GREEN;
    g.fillRect(right - width, y - 3 * s, width * hp, 9 * s);
    this.text('HULL', right - width - 8 * s, y + 2 * s, 11, GREEN, 'right');
  }

  private threatArrow(f: HudFrame): void {
    const { threat } = f.mission.sim;
    if (!threat) return;
    const p = this.project(threat.pos, f.camera);
    const near = clamp(1 - (f.warnings.missile ?? 10) / 8, 0, 1);
    if (this.time % 0.3 < 0.2 || near > 0.7) {
      if (p.front && p.x > 0 && p.x < this.w && p.y > 0 && p.y < this.h) {
        const k = 15 * this.s;
        this.line(RED, 2.4, (q) => {
          q.moveTo(p.x, p.y - k);
          q.lineTo(p.x + k, p.y + k * 0.8);
          q.lineTo(p.x - k, p.y + k * 0.8);
          q.closePath();
        });
      } else this.pointer(p, RED, distanceText(threat.pos.distanceTo(f.mission.sim.player.pos)), 0.42);
    }
  }

  private warningText(f: HudFrame): void {
    const { s, w, h } = this;
    const { warnings: k, mission } = f;
    const blink = this.time % 0.36 < 0.24;
    const y = h / 2 - 148 * s;
    const box = (t: string, color: string): void => {
      if (!blink) return;
      this.text(t, w / 2, y, 26, color, 'center', 800);
    };
    if (k.missile !== null) box('MISSILE!', RED);
    else if (k.altitude) box('PULL UP', RED);
    else if (k.stall) box('STALL', AMBER);
    else if (mission.returnTime !== null) box(`RETURN TO COMBAT AREA  ${Math.ceil(mission.returnTime)}`, AMBER);
    else if (mission.sim.player.body.cobra) this.text('COBRA', w / 2, y, 20, AMBER, 'center', 800);
    else if (mission.sim.alarm > 0) this.text(`DETECTED  ${Math.ceil(mission.sim.alarm)}`, w / 2, y, 20, RED, 'center', 800);
    else if (mission.sim.exposure > 0) this.text('RADAR BEAM: GET LOW', w / 2, y, 16, AMBER, 'center', 800);
    else if (mission.sim.spike > 0) this.text(mission.sim.spike >= 1 ? 'SPIKED' : 'RADAR CONTACT', w / 2, y, 14, AMBER, 'center');
    if (k.damage && k.missile === null && blink) this.text('DAMAGE CRITICAL', w / 2, y + 24 * s, 14, RED, 'center');
  }

  private messageList(dt: number): void {
    const { s, w, h } = this;
    this.messages = this.messages.filter((m) => (m.left -= dt) > 0);
    this.messages.forEach((m, i) => {
      this.g.globalAlpha = clamp(m.left * 3, 0, 1);
      this.text(m.text, w / 2, h * 0.72 + i * 27 * s, 21, m.color, 'center', 700);
    });
    this.g.globalAlpha = 1;
  }
}
