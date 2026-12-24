// Screen navigation without a router (plan D3). The current screen is
// zustand state, mirrored into the WebView's history so that Android back
// (wry's activity calls `webView.goBack()`) arrives here as `popstate`, except
// on Android, where `installHardwareBack` handles the back button itself.
//
// Every history entry we write carries `{ screen, idx }`; `idx` counts from
// the first entry, which tells a back from a forward and lets a refused move
// be put back. A leave guard (e.g. "the autosave failed, stay") is asked
// before every change and may refuse; the screen only changes once it agrees.
//
// Something open over a screen (a sheet) registers a back handler with
// `pushBackHandler`: the hardware back button and `goBack` offer the press to
// the newest handler first, and only change screens if none takes it.

import { create } from "zustand";

export type Screen =
  | { name: "projects" }
  /** The template gallery and Photo dump (Slice E): no project is open there. */
  | { name: "templates" }
  | { name: "dump" }
  | { name: "editor"; projectId: string }
  | { name: "export"; projectId: string }
  /** Make a Reel, from the slides just exported. */
  | { name: "reel"; projectId: string }
  | { name: "preview"; projectId: string };

export type LeaveGuard = (from: Screen, to: Screen) => Promise<boolean>;

interface NavEntry {
  screen: Screen;
  idx: number;
}

export const useNav = create<{ screen: Screen }>()(() => ({ screen: { name: "projects" } }));

let guard: LeaveGuard | null = null;
/** History index of the entry that matches the screen shown. */
let shownIdx = 0;
/** Where the WebView's history is now (moves ahead of `shownIdx` while a guard runs). */
let browserIdx = 0;
/** A guard is running: other moves are refused or undone. */
let moving = false;

/** The project a screen shows; null for the screens without one. */
export const projectOf = (s: Screen): string | null => ("projectId" in s ? s.projectId : null);

function sameScreen(a: Screen, b: Screen): boolean {
  return a.name === b.name && projectOf(a) === projectOf(b);
}

function isNavEntry(v: unknown): v is NavEntry {
  return typeof v === "object" && v !== null && "screen" in v && typeof (v as NavEntry).idx === "number";
}

/** The screens under `s`: Projects → Editor → Export done (→ Reel) or Preview; Projects → Templates or Photo dump. */
function parents(s: Screen): Screen[] {
  if (s.name === "reel") {
    const done: Screen = { name: "export", projectId: s.projectId };
    return [...parents(done), done];
  }
  if (s.name === "export" || s.name === "preview") {
    return [{ name: "projects" }, { name: "editor", projectId: s.projectId }];
  }
  return s.name === "projects" ? [] : [{ name: "projects" }];
}

/** Ask the guard; a guard that throws counts as a refusal (and is logged). */
async function allowed(from: Screen, to: Screen): Promise<boolean> {
  if (!guard) return true;
  try {
    return await guard(from, to);
  } catch (e) {
    console.error("CarouselStudio leave guard failed", e);
    return false;
  }
}

/** Move the WebView's history back to the entry of the screen shown. */
function realign() {
  if (browserIdx === shownIdx) return;
  const delta = shownIdx - browserIdx;
  browserIdx = shownIdx;
  // Its popstate carries `shownIdx`, which `onPopState` ignores.
  window.history.go(delta);
}

async function onPopState(e: PopStateEvent) {
  const entry: unknown = e.state;
  if (!isNavEntry(entry)) return;
  browserIdx = entry.idx;
  if (moving || entry.idx === shownIdx) return;
  moving = true;
  const ok = await allowed(useNav.getState().screen, entry.screen);
  moving = false;
  if (ok) {
    shownIdx = entry.idx;
    useNav.setState({ screen: entry.screen });
  }
  realign();
}

/**
 * Show `initial` and start following the history. Projects is always the
 * bottom entry (Editor and Export are stacked on it), so back from any
 * screen leads to Projects, and back on Projects leaves the app.
 * Returns a stop function.
 */
export function installNav(initial: Screen): () => void {
  const stack = [...parents(initial), initial];
  window.history.replaceState({ screen: stack[0], idx: 0 } satisfies NavEntry, "");
  for (let i = 1; i < stack.length; i++) window.history.pushState({ screen: stack[i], idx: i } satisfies NavEntry, "");
  shownIdx = browserIdx = stack.length - 1;
  moving = false;
  useNav.setState({ screen: initial });
  const listener = (e: PopStateEvent) => void onPopState(e);
  window.addEventListener("popstate", listener);
  return () => window.removeEventListener("popstate", listener);
}

/**
 * Go to `to` (a new history entry, or this one replaced). Resolves false if
 * the leave guard refused or another move is still running; the screen and
 * the history are then unchanged.
 */
export async function navigate(to: Screen, opts?: { replace?: boolean }): Promise<boolean> {
  const from = useNav.getState().screen;
  if (sameScreen(from, to)) return true;
  if (moving) return false;
  moving = true;
  const ok = await allowed(from, to);
  moving = false;
  if (!ok) {
    realign();
    return false;
  }
  // Written where the WebView is now: a back pressed while the guard ran is
  // dropped, not replayed.
  if (opts?.replace) {
    shownIdx = browserIdx;
    window.history.replaceState({ screen: to, idx: shownIdx } satisfies NavEntry, "");
  } else {
    shownIdx = browserIdx + 1;
    window.history.pushState({ screen: to, idx: shownIdx } satisfies NavEntry, "");
  }
  browserIdx = shownIdx;
  useNav.setState({ screen: to });
  return true;
}

/**
 * On Android the back button is taken over (Tauri's `back-button` event,
 * see `installHardwareBack`) instead of letting wry call `webView.goBack()`.
 * Chromium skips history entries that were pushed without a user gesture,
 * so after startup reopened the editor, back closed the app instead of
 * showing Projects. In that mode every "back" goes to the parent screen.
 */
let parentBack = false;

/** The screen under `s` (Export → Editor → Projects), or null on Projects. */
export function parentOf(s: Screen): Screen | null {
  const p = parents(s);
  return p.length > 0 ? p[p.length - 1] : null;
}

/**
 * Back to the parent screen, replacing the current history entry. Resolves
 * "exit" on Projects (nothing under it), "moved" or "stayed" (guard refused,
 * or another move is running).
 */
export async function backToParent(): Promise<"moved" | "stayed" | "exit"> {
  const parent = parentOf(useNav.getState().screen);
  if (!parent) return "exit";
  return (await navigate(parent, { replace: true })) ? "moved" : "stayed";
}

/** Back handlers, oldest first. An entry object, so one function can be pushed twice. */
const backHandlers: { handle: () => boolean }[] = [];

/**
 * While something is open over the screen (a sheet), let it take the back
 * press: `h` returns true if it handled it (e.g. closed itself). The newest
 * handler is asked first, then older ones; if none takes it, back changes
 * screens as usual. Returns the function that removes `h`.
 */
export function pushBackHandler(h: () => boolean): () => void {
  const entry = { handle: h };
  backHandlers.push(entry);
  return () => {
    const i = backHandlers.indexOf(entry);
    if (i >= 0) backHandlers.splice(i, 1);
  };
}

/** Offer a back press to the handlers, newest first; true if one took it. */
function backHandled(): boolean {
  // A copy: a handler may remove itself (or another) while it runs.
  for (const { handle } of [...backHandlers].reverse()) {
    try {
      if (handle()) return true;
    } catch (e) {
      console.error("CarouselStudio back handler failed", e);
    }
  }
  return false;
}

/**
 * Same as the Android back button: an open sheet closes first. Does nothing
 * else on the bottom screen.
 */
export function goBack(): void {
  if (backHandled()) return;
  if (parentBack) {
    void backToParent();
    return;
  }
  if (shownIdx > 0) window.history.back();
}

/**
 * Handle the Android back button in the app (Tauri 2.9+ `onBackButtonPress`).
 * Back handlers (`pushBackHandler`) are asked first. `onExit` runs on
 * Projects, where back leaves the app. Desktop and browsers
 * never call the handler, so history navigation stays as it is there.
 * Returns a stop function.
 */
export function installHardwareBack(onExit: () => Promise<void>): () => void {
  if (!("__TAURI_INTERNALS__" in window)) return () => {};
  let stopped = false;
  let unregister: (() => void) | null = null;
  void import("@tauri-apps/api/app")
    .then(({ onBackButtonPress }) =>
      onBackButtonPress(() => {
        if (backHandled()) return;
        void backToParent().then((r) => (r === "exit" ? onExit() : undefined));
      }),
    )
    .then((listener) => {
      if (stopped) void listener.unregister();
      else {
        parentBack = true;
        unregister = () => void listener.unregister();
      }
    })
    .catch((e: unknown) => console.error("CarouselStudio back button handler failed", e));
  return () => {
    stopped = true;
    parentBack = false;
    unregister?.();
  };
}

/** Replace the leave guard (null: every move is allowed). */
export function setLeaveGuard(g: LeaveGuard | null): void {
  guard = g;
}
