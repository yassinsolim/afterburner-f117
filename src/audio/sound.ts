import type { Vector3 } from 'three';
import { clamp } from '../core/math';
import type { Craft, Sim, SimEvent } from '../game/sim';
import type { Warnings } from '../game/warnings';
import type { LockState } from '../weapons/guidance';

const SOUND_SPEED = 343;

interface Nodes {
  ctx: AudioContext;
  master: GainNode;
  world: GainNode;
  noise: AudioBuffer;
  turbine: OscillatorNode[];
  turbineGain: GainNode;
  hiss: GainNode;
  hissTone: BiquadFilterNode;
  rumble: GainNode;
  rumbleTone: BiquadFilterNode;
  wind: GainNode;
  windTone: BiquadFilterNode;
  gun: GainNode;
  growl: GainNode;
  growlTone: OscillatorNode;
  lock: GainNode;
  alarm: GainNode;
  alarmTone: OscillatorNode;
}

/** Every sound is synthesised here from oscillators and noise. */
export class Sound {
  private nodes: Nodes | null = null;
  private volume: number;
  private said = { text: '', at: 0 };

  constructor(volume: number) {
    this.volume = volume;
  }

  /** Browsers allow audio only after a click or key press; call this from one. */
  start(): void {
    this.nodes ??= this.build();
    void this.nodes.ctx.resume();
  }

  setVolume(v: number): void {
    this.volume = v;
    const n = this.nodes;
    if (n) n.master.gain.setTargetAtTime(v, n.ctx.currentTime, 0.05);
  }

  /** Fades everything that loops. */
  quiet(): void {
    const n = this.nodes;
    if (!n) return;
    for (const g of [n.turbineGain, n.hiss, n.rumble, n.wind, n.gun, n.growl, n.lock, n.alarm]) {
      g.gain.setTargetAtTime(0, n.ctx.currentTime, 0.06);
    }
    if ('speechSynthesis' in window) speechSynthesis.cancel();
  }

  private build(): Nodes {
    const ctx = new AudioContext();
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -14;
    limiter.ratio.value = 8;
    limiter.attack.value = 0.003;
    limiter.connect(ctx.destination);
    const gain = (to: AudioNode | AudioParam, value = 0): GainNode => {
      const g = ctx.createGain();
      g.gain.value = value;
      if (to instanceof AudioParam) g.connect(to);
      else g.connect(to);
      return g;
    };
    const filter = (to: AudioNode, type: BiquadFilterType, frequency: number, q = 0.7): BiquadFilterNode => {
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = frequency;
      f.Q.value = q;
      f.connect(to);
      return f;
    };
    const osc = (to: AudioNode, type: OscillatorType, frequency: number): OscillatorNode => {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = frequency;
      o.connect(to);
      o.start();
      return o;
    };
    const master = gain(limiter, this.volume);
    const world = gain(master, 1);

    const noise = ctx.createBuffer(1, ctx.sampleRate * 3, ctx.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    const loop = (to: AudioNode, rate = 1): void => {
      const s = ctx.createBufferSource();
      s.buffer = noise;
      s.loop = true;
      s.playbackRate.value = rate;
      s.connect(to);
      s.start(0, Math.random() * 3);
    };

    const turbineGain = gain(world);
    const turbineTone = filter(turbineGain, 'bandpass', 2400, 0.6);
    const turbine = [osc(turbineTone, 'sawtooth', 900), osc(turbineTone, 'sawtooth', 1357), osc(turbineTone, 'triangle', 2714)];
    const hiss = gain(world);
    const hissTone = filter(hiss, 'bandpass', 900, 0.5);
    loop(hissTone);
    const rumble = gain(world);
    const rumbleTone = filter(rumble, 'lowpass', 180, 0.8);
    loop(rumbleTone, 0.55);
    // Slow beating of the burner flame.
    const beat = gain(rumble.gain, 0.12);
    osc(beat, 'sine', 11);
    const wind = gain(world);
    const windTone = filter(wind, 'highpass', 1800);
    loop(windTone, 0.9);

    // Cannon: noise and a low thud chopped at the firing rate.
    const gun = gain(world);
    const chop = gain(gun, 0.5);
    osc(gain(chop.gain, 0.5), 'sawtooth', 60);
    loop(filter(chop, 'bandpass', 620, 0.5), 0.8);
    osc(gain(chop, 0.5), 'sawtooth', 60);

    // Seeker: a rough growl that turns into a clean high tone.
    const growl = gain(master);
    const rough = gain(filter(growl, 'lowpass', 1500), 0.5);
    osc(gain(rough.gain, 0.5), 'square', 27);
    const growlTone = osc(rough, 'sawtooth', 320);
    const lock = gain(master);
    osc(lock, 'triangle', 1480);
    osc(gain(lock, 0.35), 'sine', 2960);

    const alarm = gain(master);
    const alarmTone = osc(filter(alarm, 'lowpass', 3000), 'square', 1000);
    return {
      ctx, master, world, noise, turbine, turbineGain, hiss, hissTone, rumble, rumbleTone, wind, windTone, gun, growl, growlTone,
      lock, alarm, alarmTone,
    };
  }

  update(player: Craft, lock: LockState, hasTarget: boolean, warnings: Warnings, cockpit: boolean): void {
    const n = this.nodes;
    if (!n) return;
    const now = n.ctx.currentTime;
    const set = (p: AudioParam, v: number, time = 0.06): void => void p.setTargetAtTime(v, now, time);
    const b = player.body;
    const alive = player.alive ? 1 : 0;
    const muffle = cockpit ? 0.55 : 1;
    const spin = 0.35 + b.spool * 0.65;
    n.turbine.forEach((o, i) => set(o.frequency, [980, 1471, 2950][i] * spin));
    set(n.turbineGain.gain, alive * 0.035 * (0.4 + spin) * muffle);
    set(n.hiss.gain, alive * (0.05 + b.spool * 0.1) * muffle);
    set(n.hissTone.frequency, 500 + b.spool * 900);
    set(n.rumble.gain, alive * (0.18 + b.spool * 0.2 + b.burner * 0.75));
    set(n.rumbleTone.frequency, 110 + b.burner * 210);
    const pressure = clamp(b.airspeed / 500, 0, 1.3);
    set(n.wind.gain, alive * (pressure ** 2 * 0.05 + Math.min(Math.abs(b.g) / 10, 1) ** 2 * 0.07 + b.brake * 0.05));
    set(n.gun.gain, player.alive && player.firing && player.rounds > 0 ? 0.85 : 0, 0.012);

    const missile = warnings.missile !== null;
    set(n.growl.gain, alive && hasTarget && lock !== 'LOCKED' && !missile ? (lock === 'LOCKING' ? 0.07 : 0.018) : 0);
    set(n.growlTone.frequency, lock === 'LOCKING' ? 430 + player.lock.progress * 380 : 260);
    set(n.lock.gain, alive && lock === 'LOCKED' && !missile ? 0.055 : 0, 0.02);

    let on = 0;
    if (warnings.missile !== null) {
      // Faster as the missile gets closer.
      const period = clamp(warnings.missile * 0.06, 0.07, 0.3);
      on = now % period < period / 2 ? 0.085 : 0;
      set(n.alarmTone.frequency, 1180, 0.001);
      this.say('Missile! Missile!', 3);
    } else if (warnings.altitude) {
      on = now % 0.4 < 0.22 ? 0.06 : 0;
      set(n.alarmTone.frequency, 620, 0.001);
      this.say('Altitude! Pull up!', 3);
    } else if (warnings.stall) {
      on = now % 0.25 < 0.13 ? 0.05 : 0;
      set(n.alarmTone.frequency, 410, 0.001);
      this.say('Stall!', 3);
    }
    set(n.alarm.gain, alive * on, 0.006);
  }

  /** Spoken cockpit call, at most once per `gap` seconds for the same words. */
  say(text: string, gap = 0): void {
    const n = this.nodes;
    if (!n || this.volume === 0 || !('speechSynthesis' in window)) return;
    const now = n.ctx.currentTime;
    if (text === this.said.text && now - this.said.at < gap) return;
    this.said = { text, at: now };
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'en-US';
    u.rate = 1.25;
    u.pitch = 0.9;
    u.volume = this.volume;
    speechSynthesis.speak(u);
  }

  event(e: SimEvent, sim: Sim): void {
    switch (e.type) {
      case 'explosion':
        this.boom(e.pos, sim.player.pos, e.size);
        break;
      case 'launch':
        if (e.by === sim.player) this.burst({ type: 'bandpass', from: 2600, to: 380, length: 1.5, gain: 0.8 });
        break;
      case 'flares':
        if (e.pos.distanceTo(sim.player.pos) > 200) break;
        for (let i = 0; i < 4; i++) this.burst({ type: 'bandpass', from: 1500, to: 300, length: 0.13, gain: 0.7, delay: i * 0.06 });
        break;
      case 'damage':
        this.burst({ type: 'lowpass', from: 2400, to: 200, length: 0.25, gain: Math.min(1, 0.3 + e.amount / 40) });
        break;
      case 'gate':
        this.chime(e.passed ? [880, 1320] : [330, 220]);
        break;
      case 'kill':
        if (e.target !== sim.player) this.chime([660, 990, 1320]);
        break;
      case 'noLock':
        this.chime([240]);
        break;
      case 'spoofed':
        this.chime([1320, 990]);
        break;
      case 'bomb':
        this.burst({ type: 'lowpass', from: 500, to: 90, length: 0.25, gain: 0.9 });
        break;
      case 'alarm':
        this.chime([740, 520, 740, 520]);
        this.say('Radar! They see us!', 6);
        break;
      case 'deck':
        if (e.event.type === 'shot') {
          this.burst({ type: 'bandpass', from: 700, to: 3200, length: 2.4, gain: 1.3 });
          this.burst({ type: 'lowpass', from: 260, to: 50, length: 2.2, gain: 1.4, rate: 0.5 });
        } else if (e.event.type === 'touchdown' || e.event.type === 'wire') {
          this.burst({ type: 'lowpass', from: 420, to: 50, length: 0.5, gain: 1.4, rate: 0.6 });
          this.burst({ type: 'bandpass', from: 3400, to: 1500, length: e.event.type === 'wire' ? 1.8 : 0.3, gain: 0.5 });
        } else if (e.event.type === 'bolter') this.say('Bolter! Bolter! Bolter!');
        break;
    }
  }

  private boom(at: Vector3, ear: Vector3, size: number): void {
    const range = at.distanceTo(ear);
    if (range > 7000) return;
    const near = 1 / (1 + range / 320);
    this.burst({
      type: 'lowpass',
      from: 300 + 2600 * near,
      to: 45,
      length: 1.3 + size * 0.7,
      gain: Math.min(1.6, 2.6 * near * size),
      delay: Math.min(range / SOUND_SPEED, 2.5) * 0.5,
      rate: 0.6,
    });
  }

  private burst(o: { type: BiquadFilterType; from: number; to: number; length: number; gain: number; delay?: number; rate?: number }): void {
    const n = this.nodes;
    if (!n) return;
    const at = n.ctx.currentTime + (o.delay ?? 0);
    const source = n.ctx.createBufferSource();
    source.buffer = n.noise;
    source.playbackRate.value = o.rate ?? 1;
    const f = n.ctx.createBiquadFilter();
    f.type = o.type;
    f.frequency.setValueAtTime(o.from, at);
    f.frequency.exponentialRampToValueAtTime(o.to, at + o.length);
    const g = n.ctx.createGain();
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(o.gain, at + 0.008);
    g.gain.exponentialRampToValueAtTime(0.001, at + o.length);
    source.connect(f).connect(g).connect(n.world);
    source.start(at, Math.random());
    source.stop(at + o.length);
  }

  private chime(notes: number[]): void {
    const n = this.nodes;
    if (!n) return;
    notes.forEach((frequency, i) => {
      const at = n.ctx.currentTime + i * 0.085;
      const o = n.ctx.createOscillator();
      o.type = 'triangle';
      o.frequency.value = frequency;
      const g = n.ctx.createGain();
      g.gain.setValueAtTime(0.16, at);
      g.gain.exponentialRampToValueAtTime(0.001, at + 0.22);
      o.connect(g).connect(n.master);
      o.start(at);
      o.stop(at + 0.23);
    });
  }
}
