// Navigation (plan D3) against a fake WebView history: back arrives as an
// async `popstate`, like Android's `webView.goBack()`, and a leave guard that
// refuses puts both the screen and the history back.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Screen } from "./nav";

/** Just enough of `window` + `history`: entries, a position, async popstate. */
function fakeWindow() {
  const win = Object.assign(new EventTarget(), {
    entries: [null] as unknown[],
    index: 0,
    history: {} as Pick<History, "pushState" | "replaceState" | "back" | "go">,
  });
  const pop = () => win.dispatchEvent(Object.assign(new Event("popstate"), { state: win.entries[win.index] }));
  win.history = {
    pushState(state: unknown) {
      win.entries = [...win.entries.slice(0, win.index + 1), state];
      win.index += 1;
    },
    replaceState(state: unknown) {
      win.entries[win.index] = state;
    },
    go(delta = 0) {
      const to = Math.max(0, Math.min(win.entries.length - 1, win.index + delta));
      if (to === win.index) return;
      win.index = to;
      setTimeout(pop, 0);
    },
    back() {
      win.history.go(-1);
    },
  };
  return win;
}

type Win = ReturnType<typeof fakeWindow>;
let win: Win;

const shown = (w: Win) => (w.entries[w.index] as { screen: Screen }).screen;
const editor = (projectId = "p1"): Screen => ({ name: "editor", projectId });
const settle = () => new Promise((r) => setTimeout(r, 5));

async function load(initial: Screen = { name: "projects" }) {
  vi.resetModules();
  const nav = await import("./nav");
  const stop = nav.installNav(initial);
  return { nav, stop, screen: () => nav.useNav.getState().screen };
}

beforeEach(() => {
  win = fakeWindow();
  vi.stubGlobal("window", win);
});
afterEach(() => vi.unstubAllGlobals());

describe("nav", () => {
  it("navigate pushes an entry and back returns to the screen under it", async () => {
    const { nav, screen } = await load();
    expect(await nav.navigate(editor())).toBe(true);
    expect(screen()).toEqual(editor());
    expect(win.entries).toHaveLength(2);

    nav.goBack();
    await settle();
    expect(screen()).toEqual({ name: "projects" });
    expect(win.index).toBe(0);

    nav.goBack(); // nothing under Projects
    await settle();
    expect(win.index).toBe(0);
  });

  it("replace swaps the entry instead of stacking one", async () => {
    const { nav, screen } = await load(editor());
    await nav.navigate({ name: "export", projectId: "p1" }, { replace: true });
    expect(screen()).toEqual({ name: "export", projectId: "p1" });
    expect(win.entries).toHaveLength(2);
  });

  it("a reopened editor or export screen sits on Projects, so back still leads there", async () => {
    const { screen } = await load({ name: "export", projectId: "p1" });
    expect(win.entries.map((e) => (e as { screen: Screen }).screen.name)).toEqual(["projects", "editor", "export"]);

    win.history.back();
    await settle();
    expect(screen()).toEqual(editor());
    win.history.back();
    await settle();
    expect(screen()).toEqual({ name: "projects" });
  });

  it("a refused navigate leaves the screen and the history as they were", async () => {
    const { nav, screen } = await load(editor());
    const guard = vi.fn(async () => false);
    nav.setLeaveGuard(guard);

    expect(await nav.navigate({ name: "projects" }, { replace: true })).toBe(false);
    expect(guard).toHaveBeenCalledWith(editor(), { name: "projects" });
    expect(screen()).toEqual(editor());
    expect(win.entries).toHaveLength(2);
    expect(shown(win)).toEqual(editor());
  });

  it("a refused Android back puts the screen and the history back", async () => {
    const { nav, screen } = await load();
    await nav.navigate(editor());
    let answer!: (ok: boolean) => void;
    nav.setLeaveGuard(() => new Promise<boolean>((r) => (answer = r)));

    win.history.back(); // what wry's goBack() does
    await settle();
    expect(win.index).toBe(0); // the WebView already moved…
    expect(screen()).toEqual(editor()); // …but the screen waits for the guard

    answer(false);
    await settle();
    expect(screen()).toEqual(editor());
    expect(win.index).toBe(1);
    expect(shown(win)).toEqual(editor());

    // Allowed next time.
    nav.setLeaveGuard(async () => true);
    win.history.back();
    await settle();
    expect(screen()).toEqual({ name: "projects" });
    expect(win.index).toBe(0);
  });

  it("a guard that throws counts as a refusal", async () => {
    const { nav, screen } = await load(editor());
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    nav.setLeaveGuard(async () => {
      throw new Error("boom");
    });
    expect(await nav.navigate({ name: "projects" })).toBe(false);
    expect(screen()).toEqual(editor());
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it("navigating to the screen already shown is a no-op", async () => {
    const { nav } = await load(editor());
    const guard = vi.fn(async () => true);
    nav.setLeaveGuard(guard);
    expect(await nav.navigate(editor())).toBe(true);
    expect(guard).not.toHaveBeenCalled();
    expect(win.entries).toHaveLength(2);
  });

  it("stop removes the popstate listener", async () => {
    const { nav, stop, screen } = await load();
    await nav.navigate(editor());
    stop();
    win.history.back();
    await settle();
    expect(screen()).toEqual(editor());
  });

  it("Android back goes to the parent screen, and says exit on Projects", async () => {
    const { nav, screen } = await load();
    expect(await nav.navigate(editor())).toBe(true);
    expect(await nav.navigate({ name: "export", projectId: "p1" })).toBe(true);
    expect(await nav.backToParent()).toBe("moved");
    expect(screen()).toEqual(editor());
    expect(await nav.backToParent()).toBe("moved");
    expect(screen()).toEqual({ name: "projects" });
    expect(await nav.backToParent()).toBe("exit");
    expect(screen()).toEqual({ name: "projects" });
  });

  it("Android back stays when the leave guard refuses", async () => {
    const { nav, screen } = await load();
    expect(await nav.navigate(editor())).toBe(true);
    nav.setLeaveGuard(async () => false);
    expect(await nav.backToParent()).toBe("stayed");
    expect(screen()).toEqual(editor());
    nav.setLeaveGuard(null);
  });

  it("Preview sits on the editor: back from it returns there", async () => {
    const { nav, screen } = await load({ name: "preview", projectId: "p1" });
    expect(win.entries.map((e) => (e as { screen: Screen }).screen.name)).toEqual(["projects", "editor", "preview"]);
    expect(nav.parentOf({ name: "preview", projectId: "p1" })).toEqual(editor());
    expect(await nav.backToParent()).toBe("moved");
    expect(screen()).toEqual(editor());
  });

  it("back asks the newest handler first and only changes screens if none takes it", async () => {
    const { nav, screen } = await load();
    await nav.navigate(editor());
    const order: string[] = [];
    let sheetOpen = true;
    const removeOld = nav.pushBackHandler(() => (order.push("old"), false));
    const removeSheet = nav.pushBackHandler(() => {
      order.push("sheet");
      if (!sheetOpen) return false;
      sheetOpen = false;
      return true;
    });

    nav.goBack(); // closes the sheet, stays on the editor
    await settle();
    expect(order).toEqual(["sheet"]);
    expect(sheetOpen).toBe(false);
    expect(screen()).toEqual(editor());
    expect(win.index).toBe(1);

    removeSheet();
    order.length = 0;
    nav.goBack(); // nobody takes it: back to Projects
    await settle();
    expect(order).toEqual(["old"]);
    expect(screen()).toEqual({ name: "projects" });
    removeOld();
    removeOld(); // idempotent
  });
});
