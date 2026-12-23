// Words on the Projects screen: card subtitles and project-name checks.

import { MAX_NAME_CHARS, type ProjectSummary } from "../core/types";
import { ASPECT_RATIO } from "./aspects";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "just now", "5 min ago", "2 h ago", "3 d ago", else the date. */
export function formatAgo(ms: number, now: number): string {
  const age = Math.max(0, now - ms);
  if (age < MINUTE) return "just now";
  if (age < HOUR) return `${Math.floor(age / MINUTE)} min ago`;
  if (age < DAY) return `${Math.floor(age / HOUR)} h ago`;
  if (age < 7 * DAY) return `${Math.floor(age / DAY)} d ago`;
  return new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

/**
 * The card's two subtitle lines: ["3 slides · 3:4", "edited 2 h ago"]. Two
 * lines because half a 360 px screen, less the ⋮ button, fits about 15
 * characters of small text.
 */
export function cardSubtitle(p: ProjectSummary, now: number): [string, string] {
  return [
    `${p.slideCount} ${p.slideCount === 1 ? "slide" : "slides"} · ${ASPECT_RATIO[p.aspect].join(":")}`,
    `edited ${formatAgo(p.modifiedMs, now)}`,
  ];
}

// Rust `char::is_control`: Unicode category Cc.
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * Why `rename_project` would refuse `name`, in plain words; null if it is
 * fine. Same rules as the core: trimmed, 1..=MAX_NAME_CHARS characters, no
 * control characters.
 */
export function nameProblem(name: string): string | null {
  const trimmed = name.trim();
  if (trimmed.length === 0) return "Type a name.";
  // Characters, not UTF-16 units: the core counts `chars()`.
  if ([...trimmed].length > MAX_NAME_CHARS) return `Keep it to ${MAX_NAME_CHARS} characters.`;
  if (CONTROL.test(trimmed)) return "The name has an invisible control character in it.";
  return null;
}
