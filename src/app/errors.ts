// What a person reads when a flow fails. Commands reject with the core's or
// the platform's own text ("io: No space left on device (os error 28)"),
// which means nothing to someone making a post; `friendlyError` turns the
// failures we know into plain words and everything else into one short
// sentence. The raw text goes to the log (`reportError`), never on screen.

import { errorMessage } from "../core/ipc";
import { MAX_NAME_CHARS } from "../core/types";
import { AutosaveError } from "../editor/autosave";

/** An error whose message is already written for people: shown as it is. */
export class UserError extends Error {}

export const GENERIC_ERROR = "Something went wrong. Please try again.";
export const NO_SPACE_ERROR = "Your phone is out of storage. Free some space and try again.";

/** Known raw texts, first match wins. `null`: not an error to show at all. */
const KNOWN: readonly (readonly [RegExp, string | null])[] = [
  // The user backed out (picker, share sheet): nothing went wrong.
  [/\bcancel+ed\b|\bAbortError\b/i, null],
  [/no space left|os error 28|ENOSPC|disk (is )?full|not enough (free )?space/i, NO_SPACE_ERROR],
  [/name must be \d+ to \d+ characters/i, `Names must be 1–${MAX_NAME_CHARS} characters.`],
  [/name contains a control character/i, "Names can't contain line breaks or tabs."],
  [/project \S+ is damaged/i, "This project needs repairing first: open it once, then try again."],
  [/no project \S+/i, "That project no longer exists."],
  [/permission denied|os error 13|SecurityException/i, "The phone didn't allow access to a file. Please try again."],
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

/** Log the raw error with what was being done; return the words to show (null: show nothing). */
export function reportError(doing: string, e: unknown): string | null {
  const words = friendlyError(e);
  if (words !== null) console.error(`CarouselStudio ${doing} failed:`, e);
  return words;
}
