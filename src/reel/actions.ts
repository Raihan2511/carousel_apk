// Make, stop, save and share a Panorama Reel. A reel belongs to the export
// its slides came from: `currentReel` offers it only while that export is
// still the current one, so a reel never shows an older canvas.

import { create } from "zustand";

import { reportError } from "../app/errors";
import { run } from "../app/run";
import * as ipc from "../core/ipc";
import type { ReelResult } from "../core/types";
import { useEditor } from "../editor/store";
import type { ReelLength } from "./pan";

export interface MadeReel extends ReelResult {
  /** The export's slides it was made from (the array itself, not a copy). */
  from: string[];
  saved: boolean;
}

interface ReelState {
  phase: "idle" | "making" | "stopping";
  /** 0..1 while making. */
  progress: number;
  reel: MadeReel | null;
}

export const useReel = create<ReelState>()(() => ({ phase: "idle", progress: 0, reel: null }));

const POLL_MS = 200;

/** The reel of this export at this length, if it has been made. */
export function currentReel(reel: MadeReel | null, files: string[] | undefined, seconds: number): MadeReel | null {
  return reel && reel.from === files && reel.seconds === seconds ? reel : null;
}

export async function makeReel(seconds: ReelLength): Promise<void> {
  const files = useEditor.getState().exportResult?.files;
  if (!files?.length || useReel.getState().phase !== "idle") return;
  useReel.setState({ phase: "making", progress: 0, reel: null });
  useEditor.getState().patch({ error: null });
  const poll = setInterval(() => {
    // Asked again on every tick: a stop pressed before the encoder has
    // started would otherwise be forgotten when it does.
    if (useReel.getState().phase === "stopping") void ipc.cancelReel().catch(() => undefined);
    else void ipc.reelProgress().then((progress) => useReel.setState({ progress }), () => undefined);
  }, POLL_MS);
  try {
    const made = await ipc.makeReel(files, seconds);
    const wanted = useReel.getState().phase === "making" && useEditor.getState().exportResult?.files === files;
    if (wanted) useReel.setState({ reel: { ...made, from: files, saved: false } });
  } catch (e) {
    if (useReel.getState().phase === "making") useEditor.getState().patch({ error: reportError("Making the reel", e) });
  } finally {
    clearInterval(poll);
    useReel.setState({ phase: "idle", progress: 0 });
  }
}

/** Stop the reel being made; does nothing if none is. */
export function stopReel(): void {
  if (useReel.getState().phase !== "making") return;
  useReel.setState({ phase: "stopping" });
  void ipc.cancelReel().catch(() => undefined);
}

export function saveReel(reel: MadeReel) {
  return run("Saving to gallery…", async () => {
    await ipc.saveToGallery([reel.file]);
    if (useReel.getState().reel === reel) useReel.setState({ reel: { ...reel, saved: true } });
  });
}

export function shareReel(reel: MadeReel) {
  return run("Sharing…", async () => {
    await ipc.shareSlides([reel.file]);
  });
}
