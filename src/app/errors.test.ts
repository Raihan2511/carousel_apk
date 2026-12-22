// Plain-words errors: what `run` puts on screen when a flow fails, and that
// the raw core / platform text only reaches the log.

import { afterEach, describe, expect, it, vi } from "vitest";

import { AutosaveError } from "../editor/autosave";
import { useEditor } from "../editor/store";
import { friendlyError, GENERIC_ERROR, NO_SPACE_ERROR, reportError, UserError } from "./errors";
import { run } from "./run";

afterEach(() => {
  vi.restoreAllMocks();
  useEditor.getState().patch({ error: null, busy: null });
});

describe("friendlyError", () => {
  it("says the phone is full for every way the core and Android report it", () => {
    for (const raw of [
      "io: No space left on device (os error 28)",
      "export folder: No space left on device (os error 28)",
      "saveToGallery: ENOSPC (No space left on device)",
      new Error("disk full"),
    ]) {
      expect(friendlyError(raw)).toBe(NO_SPACE_ERROR);
    }
  });

  it("shows nothing when the user cancelled", () => {
    expect(friendlyError("pickImages: cancelled")).toBeNull();
    expect(friendlyError("shareSlides: Canceled by user")).toBeNull();
    expect(friendlyError(new DOMException("The user aborted a request.", "AbortError"))).toBeNull();
  });

  it("explains the core's name rules", () => {
    expect(friendlyError("project file invalid: name must be 1 to 80 characters, got 81")).toBe(
      "Names must be 1–80 characters.",
    );
    expect(friendlyError("project file invalid: name contains a control character")).toBe(
      "Names can't contain line breaks or tabs.",
    );
  });

  it("names missing and damaged projects, and refused file access", () => {
    expect(friendlyError("project file invalid: no project 0193abc")).toBe("That project no longer exists.");
    expect(friendlyError("project file invalid: project 0193abc is damaged")).toMatch(/open it once/);
    expect(friendlyError("io: Permission denied (os error 13)")).toBe(
      "The phone didn't allow access to a file. Please try again.",
    );
  });

  it("passes our own plain messages through unchanged", () => {
    const autosave = "Autosave failed: No space left on device (os error 28). Your edits are kept; retrying.";
    expect(friendlyError(new AutosaveError(autosave))).toBe(autosave);
    expect(friendlyError(new UserError("Close the open project first."))).toBe("Close the open project first.");
    expect(friendlyError("Saving to the gallery needs Android 10 or newer")).toBe(
      "Saving to the gallery needs Android 10 or newer",
    );
  });

  it("turns anything else into one short sentence", () => {
    expect(friendlyError("render: engine panicked: index out of bounds")).toBe(GENERIC_ERROR);
    expect(friendlyError(new TypeError("Cannot read properties of undefined"))).toBe(GENERIC_ERROR);
    expect(friendlyError({ code: 7 })).toBe(GENERIC_ERROR);
  });
});

describe("reportError and run", () => {
  it("logs the raw text and shows the plain words", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await run("Exporting…", async () => {
      throw "render failed: engine panicked: tile 3";
    });
    expect(useEditor.getState().error).toBe(GENERIC_ERROR);
    expect(useEditor.getState().busy).toBeNull();
    expect(log).toHaveBeenCalledWith("CarouselStudio Exporting failed:", "render failed: engine panicked: tile 3");
  });

  it("a cancel clears the error line and logs nothing", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    useEditor.getState().patch({ error: "an older problem" });
    await run("Sharing…", async () => {
      throw "shareSlides: cancelled";
    });
    expect(useEditor.getState().error).toBeNull();
    expect(reportError("Sharing", "cancelled")).toBeNull();
    expect(log).not.toHaveBeenCalled();
  });
});
