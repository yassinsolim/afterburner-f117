import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, RGBAFormat } from 'three';
import { lerp, seeded } from '../core/math';

const SIZE = 256;

/** Tileable fractal noise, a different field in each channel. */
function makeNoise(): DataTexture {
  const data = new Uint8Array(SIZE * SIZE * 4);
  for (let channel = 0; channel < 4; channel++) {
    const field = new Float32Array(SIZE * SIZE);
    for (let octave = 0; octave < 6; octave++) {
      const cells = 4 << octave;
      const rand = seeded(channel * 97 + octave * 13 + 5);
      const lattice = Float32Array.from({ length: cells * cells }, rand);
      const amp = 0.52 ** octave;
      for (let y = 0; y < SIZE; y++) {
        const fy = (y / SIZE) * cells;
        const y0 = Math.floor(fy);
        const ty = fy - y0;
        const v = ty * ty * (3 - 2 * ty);
        const row0 = (y0 % cells) * cells;
        const row1 = ((y0 + 1) % cells) * cells;
        for (let x = 0; x < SIZE; x++) {
          const fx = (x / SIZE) * cells;
          const x0 = Math.floor(fx);
          const tx = fx - x0;
          const u = tx * tx * (3 - 2 * tx);
          const a = x0 % cells;
          const b = (x0 + 1) % cells;
          field[y * SIZE + x] +=
            amp * lerp(lerp(lattice[row0 + a], lattice[row0 + b], u), lerp(lattice[row1 + a], lattice[row1 + b], u), v);
        }
      }
    }
    let lo = Infinity;
    let hi = -Infinity;
    for (const v of field) {
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
    for (let i = 0; i < field.length; i++) data[i * 4 + channel] = ((field[i] - lo) / (hi - lo)) * 255;
  }
  const t = new DataTexture(data, SIZE, SIZE, RGBAFormat);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.magFilter = LinearFilter;
  t.minFilter = LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

export const noiseTexture = { value: makeNoise() };
