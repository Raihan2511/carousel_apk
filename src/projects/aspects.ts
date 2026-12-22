// Slide sizes the New sheet offers, and the defaults (owner decisions).

import type { Aspect } from "../core/types";

/**
 * The size a new carousel starts with: 3:4, Instagram's tall portrait. One
 * constant on purpose: if Instagram crops 3:4 after all, 4:5 goes here.
 */
export const DEFAULT_ASPECT: Aspect = "portrait3x4";

/** Slides a new carousel starts with (the stepper allows MIN_SLIDES..MAX_SLIDES). */
export const DEFAULT_SLIDE_COUNT = 3;

/** Width : height of one slide, for CSS `aspect-ratio`. */
export const ASPECT_RATIO: Record<Aspect, [number, number]> = {
  portrait3x4: [3, 4],
  portrait4x5: [4, 5],
  square: [1, 1],
};

/** The New sheet's choices, in the order shown. */
export const ASPECT_OPTIONS: { aspect: Aspect; label: string; hint: string }[] = [
  { aspect: "portrait3x4", label: "3:4", hint: "tall, Instagram 2025" },
  { aspect: "portrait4x5", label: "4:5", hint: "portrait" },
  { aspect: "square", label: "1:1", hint: "square" },
];

export const cssAspect = (aspect: Aspect) => ASPECT_RATIO[aspect].join(" / ");
