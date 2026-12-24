// What a person reads when a flow fails. Commands reject with the core's or
// the platform's own text ("io: No space left on device (os error 28)"),
// which means nothing to someone making a post; `friendlyError` turns the
// failures we know into plain words and everything else into one short
// sentence. The raw text goes to the log (`reportError`), never on screen.
// A failed autosave has its own words (`saveFailureWords`): the edits are
// still there, and saying so matters more than what went wrong.

import { errorMessage } from "../core/ipc";
import { MAX_NAME_CHARS } from "../core/types";

/** An error whose message is already written for people: shown as it is. */
export class UserError extends Error {}

/**
 * Thrown by `flushAutosave` when the current edits could not be saved. Its
 * message is already plain words (`saveFailureWords`). Lives here, not in
 * autosave.ts (which re-exports it), so errors.ts imports nothing of the editor.
 */
export class AutosaveError extends Error {}

export const GENERIC_ERROR = "Something went wrong. Please try again.";
export const NO_SPACE_ERROR = "Your phone is out of storage. Free some space and try again.";
export const NEWER_SCHEMA_ERROR =
  "This project was made with a newer version of Carousel Studio. Update the app to open it.";
export const SAVE_NO_SPACE_ERROR = "Your phone is out of storage, so changes can't be saved. Free some space.";
export const SAVE_GENERIC_ERROR = "Couldn't save your changes. They're kept while the app is open.";

const NO_SPACE = /no space left|os error 28|ENOSPC|disk (is )?full|not enough (free )?space/i;
const NO_PERMISSION = /permission denied|os error 13|SecurityException/i;

/** Known raw texts, first match wins. `null`: not an error to show at all. */
const KNOWN: readonly (readonly [RegExp, string | null])[] = [
  // The user backed out (picker, share sheet): nothing went wrong.
  [/\bcancel+ed\b|\bAbortError\b/i, null],
  [NO_SPACE, NO_SPACE_ERROR],
  // Core `Error::NewerSchema`: "project file is from a newer app (schemaVersion 3, …)".
  [/from a newer app/i, NEWER_SCHEMA_ERROR],
  [/name must be \d+ to \d+ characters/i, `Names must be 1–${MAX_NAME_CHARS} characters.`],
  [/name contains a control character/i, "Names can't contain line breaks or tabs."],
  [/project \S+ is damaged/i, "This project needs repairing first: open it once, then try again."],
  [/no project \S+/i, "That project no longer exists."],
  [NO_PERMISSION, "The phone didn't allow access to a file. Please try again."],
  [/only available on Android/i, "This works on Android phones only."],
  [/asset missing/i, "A photo this project uses is missing from the app's storage."],
];

/** Raw texts that are already plain words (android-media plugin): shown as they are. */
const PLAIN: readonly RegExp[] = [/^Saving to the gallery needs Android \d+ or newer$/];

/**
 * Plain words for `e`, or null when there is nothing to tell the user (they
 * cancelled). Our own plain messages (`UserError`, a failed autosave) pass
 * through unchanged.
 */
export function friendlyError(e: unknown): string | null {
  if (e instanceof UserError || e instanceof AutosaveError) return e.message;
  if (e instanceof DOMException && e.name === "AbortError") return null;
  const raw = errorMessage(e);
  if (PLAIN.some((p) => p.test(raw))) return raw;
  for (const [pattern, words] of KNOWN) if (pattern.test(raw)) return words;
  return GENERIC_ERROR;
}

/** What a failed save's raw text means for the user's edits, first match wins. */
const SAVE_KNOWN: readonly (readonly [RegExp, string])[] = [
  [NO_SPACE, SAVE_NO_SPACE_ERROR],
  [NO_PERMISSION, "The phone didn't allow saving your changes. They're kept while the app is open."],
];

/** Plain words for a failed autosave (the message of its `AutosaveError`). */
export function saveFailureWords(e: unknown): string {
  const raw = errorMessage(e);
  for (const [pattern, words] of SAVE_KNOWN) if (pattern.test(raw)) return words;
  return SAVE_GENERIC_ERROR;
}

/** Log the raw error with what was being done; return the words to show (null: show nothing). */
export function reportError(doing: string, e: unknown): string | null {
  const words = friendlyError(e);
  if (words !== null) console.error(`CarouselStudio ${doing} failed:`, e);
  return words;
}
