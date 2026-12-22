// Undo/redo as named snapshots (Phase 1 plan D2). The Project is immutable:
// an edit replaces the objects it changes and shares the rest, so keeping the
// whole project before and after each step costs a few KB, and no operation
// needs a hand-written inverse.
//
// `past` and `future` are both stacks with their newest entry last: undo
// takes the end of `past`, redo the end of `future`.

import type { Project } from "../core/types";

export const HISTORY_LIMIT = 200;

export interface HistoryEntry {
  /** Shown to the user, e.g. "Move photo". */
  label: string;
  before: Project;
  after: Project;
}

export interface History {
  past: readonly HistoryEntry[];
  future: readonly HistoryEntry[];
}

export const emptyHistory: History = { past: [], future: [] };

/** A new step: everything that was undone is gone, and the oldest step drops off at the limit. */
export function record(h: History, e: HistoryEntry): History {
  const past = [...h.past, e];
  return { past: past.length > HISTORY_LIMIT ? past.slice(past.length - HISTORY_LIMIT) : past, future: [] };
}

export function undoStep(h: History): { history: History; project: Project; label: string } | null {
  const e = h.past[h.past.length - 1];
  if (!e) return null;
  return { history: { past: h.past.slice(0, -1), future: [...h.future, e] }, project: e.before, label: e.label };
}

export function redoStep(h: History): { history: History; project: Project; label: string } | null {
  const e = h.future[h.future.length - 1];
  if (!e) return null;
  return { history: { past: [...h.past, e], future: h.future.slice(0, -1) }, project: e.after, label: e.label };
}
