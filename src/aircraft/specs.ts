import { DEG } from '../core/math';
import type { Airframe } from '../physics/flight';

export type JetId = 'nighthawk' | 'raptor' | 'felon';

export interface JetSpec {
  id: JetId;
  name: string;
  nickname: string;
  role: string;
  blurb: string;
  frame: Airframe;
  /** 1 = ordinary fighter; lower shortens the range at which seekers and radars see it. */
  signature: number;
  /** Reach of search radars against it; 1 = not a stealth aircraft. */
  radarProfile: number;
  hull: number;
  missiles: number;
  flares: number;
  rounds: number;
  bombs: number;
  /** Menu bars, 0..1. */
  ratings: { speed: number; agility: number; stealth: number; payload: number };
  /** Muzzle, missile rails and wingtips in body space. */
  gun: [number, number, number];
  rails: [number, number, number][];
  wingtips: [number, number, number][];
  eye: [number, number, number];
}

export const JETS: Record<JetId, JetSpec> = {
  nighthawk: {
    id: 'nighthawk',
    name: 'F-117X',
    nickname: 'Nighthawk',
    role: 'Stealth strike',
    blurb: 'Faceted and matte. Search radars see it from 45% less far, seekers need three times as long, and it carries the most weapons.',
    frame: {
      mass: 17500,
      wingArea: 78,
      liftSlope: 3.7,
      stallAngle: 23 * DEG,
      drag0: 0.0165,
      dragInduced: 0.085,
      dragWave: 0.014,
      militaryThrust: 128e3,
      burnerThrust: 262e3,
      pitchRate: 0.95,
      rollRate: 3.1,
      yawRate: 0.3,
      gLimit: 8,
      cobraAngle: 72 * DEG,
      vectoring: 0,
    },
    signature: 0.3,
    radarProfile: 0.55,
    hull: 110,
    missiles: 28,
    flares: 64,
    rounds: 900,
    bombs: 10,
    ratings: { speed: 0.62, agility: 0.6, stealth: 1, payload: 1 },
    gun: [0, -0.5, -7],
    rails: [
      [-1.3, -0.9, 0],
      [1.3, -0.9, 0],
    ],
    wingtips: [
      [-6.6, 0.05, 6.8],
      [6.6, 0.05, 6.8],
    ],
    eye: [0, 1.55, -5.1],
  },
  raptor: {
    id: 'raptor',
    name: 'F-22R',
    nickname: 'Raptor',
    role: 'Air superiority',
    blurb: 'Vectored thrust and a clean wing. Turns hardest at speed and cruises at Mach 2 up high without the burner.',
    frame: {
      mass: 20500,
      wingArea: 80,
      liftSlope: 4.1,
      stallAngle: 26 * DEG,
      drag0: 0.0155,
      dragInduced: 0.07,
      dragWave: 0.0125,
      militaryThrust: 308e3,
      burnerThrust: 410e3,
      pitchRate: 1.25,
      rollRate: 4.2,
      yawRate: 0.4,
      gLimit: 10,
      cobraAngle: 82 * DEG,
      vectoring: 0.45,
    },
    signature: 0.6,
    radarProfile: 1,
    hull: 100,
    missiles: 22,
    flares: 56,
    rounds: 960,
    bombs: 6,
    ratings: { speed: 1, agility: 0.88, stealth: 0.7, payload: 0.72 },
    gun: [1.5, 0.45, -2.6],
    rails: [
      [-1.9, -0.7, -1],
      [1.9, -0.7, -1],
    ],
    wingtips: [
      [-6.75, 0.1, 4.3],
      [6.75, 0.1, 4.3],
    ],
    eye: [0, 1.02, -5.1],
  },
  felon: {
    id: 'felon',
    name: 'SU-57X',
    nickname: 'Felon',
    role: 'Super-manoeuvrable',
    blurb: 'The widest cobra of the three: the nose goes past vertical while the jet keeps flying forward.',
    frame: {
      mass: 20000,
      wingArea: 84,
      liftSlope: 4,
      stallAngle: 29 * DEG,
      drag0: 0.0165,
      dragInduced: 0.072,
      dragWave: 0.014,
      militaryThrust: 205e3,
      burnerThrust: 368e3,
      pitchRate: 1.45,
      rollRate: 3.9,
      yawRate: 0.5,
      gLimit: 9.5,
      cobraAngle: 90 * DEG,
      vectoring: 0.7,
    },
    signature: 0.8,
    radarProfile: 1,
    hull: 105,
    missiles: 24,
    flares: 56,
    rounds: 840,
    bombs: 6,
    ratings: { speed: 0.88, agility: 1, stealth: 0.45, payload: 0.82 },
    gun: [0.9, 0.3, -6],
    rails: [
      [-2.6, -0.75, 0],
      [2.6, -0.75, 0],
    ],
    wingtips: [
      [-7.05, 0.05, 4.6],
      [7.05, 0.05, 4.6],
    ],
    eye: [0, 1.1, -5.9],
  },
};

export const JET_IDS = Object.keys(JETS) as JetId[];
