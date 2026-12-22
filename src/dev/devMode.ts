// Developer mode: the numbers Phase 0 measured (fps, preview memory, export
// timings) and the stress buttons, hidden unless the Projects title is tapped
// DEV_TAPS times in a row. Remembered across launches.

import { create } from "zustand";

const STORAGE_KEY = "carouselStudio.devMode";
export const DEV_TAPS = 7;
/** Taps further apart than this start counting again. */
const TAP_GAP_MS = 700;

export const useDevMode = create<{ on: boolean }>()(() => ({ on: localStorage.getItem(STORAGE_KEY) === "1" }));

export function setDevMode(on: boolean) {
  if (on) localStorage.setItem(STORAGE_KEY, "1");
  else localStorage.removeItem(STORAGE_KEY);
  useDevMode.setState({ on });
}

let taps = 0;
let lastTapAt = -Infinity;

/** Count a tap on the title; the DEV_TAPS-th in a row toggles dev mode and returns true. */
export function tapTitle(now = performance.now()): boolean {
  taps = now - lastTapAt <= TAP_GAP_MS ? taps + 1 : 1;
  lastTapAt = now;
  if (taps < DEV_TAPS) return false;
  taps = 0;
  setDevMode(!useDevMode.getState().on);
  return true;
}
