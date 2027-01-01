import type { JetId } from '../aircraft/specs';
import { JET_IDS } from '../aircraft/specs';
import { MISSION_IDS, type MissionId } from '../missions/missions';
import type { Quality } from '../render/stage';

export type Scheme = 'novice' | 'expert';

export interface Settings {
  jet: JetId;
  mission: MissionId;
  scheme: Scheme;
  mouseAim: boolean;
  /** Up on the stick or W raises the nose. */
  invert: boolean;
  /** 0..1 */
  volume: number;
  quality: Quality;
}

export const QUALITIES: readonly Quality[] = ['high', 'medium', 'low'];
const KEY = 'afterburner.settings.v1';

function defaults(): Settings {
  const phone = matchMedia('(pointer: coarse)').matches;
  return {
    jet: 'raptor',
    mission: 'dogfight',
    scheme: 'novice',
    mouseAim: false,
    invert: false,
    volume: 0.7,
    quality: phone ? 'medium' : 'high',
  };
}

const oneOf = <T>(list: readonly T[], v: unknown, other: T): T => (list.includes(v as T) ? (v as T) : other);

export function loadSettings(): Settings {
  const d = defaults();
  let saved: Partial<Settings> = {};
  try {
    saved = (JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Settings> | null) ?? {};
  } catch {
    // Blocked or damaged storage: defaults.
  }
  const volume = typeof saved.volume === 'number' && saved.volume >= 0 && saved.volume <= 1 ? saved.volume : d.volume;
  return {
    jet: oneOf(JET_IDS, saved.jet, d.jet),
    mission: oneOf(MISSION_IDS, saved.mission, d.mission),
    scheme: oneOf(['novice', 'expert'] as const, saved.scheme, d.scheme),
    mouseAim: saved.mouseAim === true,
    invert: saved.invert === true,
    volume,
    quality: oneOf(QUALITIES, saved.quality, d.quality),
  };
}

export function saveSettings(s: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // Blocked storage: the choice lasts until the page closes.
  }
}
