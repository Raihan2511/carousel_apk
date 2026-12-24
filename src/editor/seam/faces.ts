// Where the faces are in each photo (Phase 3, Slice F). The core finds them
// (`find_faces`, on the device) and remembers them on disk; here they are kept
// by asset for the session. A photo not looked at yet, or that failed, simply
// has no faces known: nothing waits for it for long.

import { create } from "zustand";

import { reportError } from "../../app/errors";
import { faceCutIssues, frameFaces } from "../../core/geometry";
import { findFaces } from "../../core/ipc";
import type { FaceBox, FaceCuts, Project } from "../../core/types";

/** Photos looked at together: each keeps one processor core busy. */
const AT_ONCE = 2;
/** How long making a project waits for photos still being looked at (ms). */
export const FACES_WAIT_MS = 4000;

const known = new Map<string, FaceBox[]>();
const failed = new Set<string>();
/** Being looked at or waiting for their turn; each settles, never rejects. */
const pending = new Map<string, Promise<void>>();
const waiting: (() => void)[] = [];
let running = 0;

/** Bumped when a photo with faces has been looked at, so what depends on them is worked out again. */
export const useFacesVersion = create<{ version: number }>()(() => ({ version: 0 }));

async function look(asset: string): Promise<void> {
  if (running >= AT_ONCE) await new Promise<void>((go) => waiting.push(go));
  else running++;
  try {
    const faces = await findFaces(asset);
    known.set(asset, faces);
    if (faces.length > 0) useFacesVersion.setState((s) => ({ version: s.version + 1 }));
  } catch (e) {
    // Nothing to tell the user: the photo goes unchecked, as before.
    reportError("Looking for faces", e);
    failed.add(asset);
  } finally {
    pending.delete(asset);
    // Hand the turn to the next one, if any.
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

/** The photos `p` shows, each once. */
function photosOf(p: Project): Set<string> {
  const assets = new Set<string>();
  for (const l of p.layers) if (l.kind.type === "image" && !l.hidden) assets.add(l.kind.asset);
  return assets;
}

/** Look for faces in the photos of `p` not looked at yet. Returns what is still on its way. */
export function requestFaces(p: Project): Promise<void>[] {
  return requestAssets(photosOf(p));
}

function requestAssets(assets: Iterable<string>): Promise<void>[] {
  const waits: Promise<void>[] = [];
  for (const asset of assets) {
    if (known.has(asset) || failed.has(asset)) continue;
    let p = pending.get(asset);
    if (!p) {
      p = look(asset);
      pending.set(asset, p);
    }
    waits.push(p);
  }
  return waits;
}

/** Resolves when all `assets` have been looked at, or after `timeoutMs`. */
export async function facesSettled(assets: Iterable<string>, timeoutMs = FACES_WAIT_MS): Promise<void> {
  const waits = requestAssets(assets);
  if (waits.length === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
  });
  await Promise.race([Promise.all(waits), timeout]);
  clearTimeout(timer);
}

/** The faces known in the photos of `p`, by asset; null if there are none. */
function facesIn(p: Project): Record<string, FaceBox[]> | null {
  const faces: Record<string, FaceBox[]> = {};
  let any = false;
  for (const asset of photosOf(p)) {
    const found = known.get(asset);
    if (!found || found.length === 0) continue;
    faces[asset] = found;
    any = true;
  }
  return any ? faces : null;
}

/** Photos of `p` with a face on a seam, bottom first, as far as faces are known. */
export function faceIssuesOf(p: Project): FaceCuts[] {
  const faces = facesIn(p);
  return faces ? faceCutIssues(p, faces) : [];
}

/** A draft with its photos slid inside their boxes so heads show and stay off the seams. */
export function withFacesFramed(p: Project): Project {
  const faces = facesIn(p);
  if (!faces) return p;
  const crops = new Map(frameFaces(p, faces).map((c) => [c.layerId, c.crop]));
  if (crops.size === 0) return p;
  const layers = p.layers.map((l) => {
    const crop = crops.get(l.id);
    return crop && l.kind.type === "image" ? { ...l, kind: { ...l.kind, crop } } : l;
  });
  return { ...p, layers };
}
