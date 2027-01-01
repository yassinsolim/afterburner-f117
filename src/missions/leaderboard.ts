import type { JetId } from '../aircraft/specs';

export interface Run {
  jet: JetId;
  time: number;
  splits: number[];
  date: string;
}

const KEY = 'afterburner.canyon.v1';
const KEEP = 5;

type Store = Pick<Storage, 'getItem' | 'setItem'>;

function isRun(v: unknown): v is Run {
  const r = v as Run | null;
  return typeof r?.time === 'number' && Number.isFinite(r.time) && Array.isArray(r.splits) && typeof r.jet === 'string';
}

/** Best canyon runs in this browser, fastest first. */
export function loadRuns(store: Store): Run[] {
  try {
    const data: unknown = JSON.parse(store.getItem(KEY) ?? '[]');
    return Array.isArray(data) ? data.filter(isRun).sort((a, b) => a.time - b.time) : [];
  } catch {
    // Unreadable or blocked storage: start with an empty board.
    return [];
  }
}

/** Adds a run and returns its place from 1, or null when it did not make the board. */
export function saveRun(store: Store, run: Run): number | null {
  const runs = [...loadRuns(store), run].sort((a, b) => a.time - b.time).slice(0, KEEP);
  const at = runs.indexOf(run);
  if (at < 0) return null;
  try {
    store.setItem(KEY, JSON.stringify(runs));
  } catch {
    // Private mode without storage: the run still shows in the debrief.
  }
  return at + 1;
}
