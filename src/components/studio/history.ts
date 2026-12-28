/**
 * Undo and redo for unsaved editing. Saved versions live on the server; this covers what happened since.
 * Quick changes of the same kind (typing in one field) collapse into one step.
 */
export interface History<T> {
  past: T[];
  present: T;
  future: T[];
  /** Key and time of the last change, for collapsing. */
  last: { key: string; at: number } | null;
}

const MAX = 100;
const MERGE_MS = 1200;

export function startHistory<T>(present: T): History<T> {
  return { past: [], present, future: [], last: null };
}

export function push<T>(h: History<T>, next: T, key = "", now = Date.now()): History<T> {
  if (next === h.present) return h;
  const merge = Boolean(key) && h.last?.key === key && now - h.last.at < MERGE_MS && h.past.length > 0;
  return {
    past: merge ? h.past : [...h.past, h.present].slice(-MAX),
    present: next,
    future: [],
    last: { key, at: now },
  };
}

export function undo<T>(h: History<T>): History<T> {
  if (!h.past.length) return h;
  return { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future], last: null };
}

export function redo<T>(h: History<T>): History<T> {
  if (!h.future.length) return h;
  return { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1), last: null };
}
