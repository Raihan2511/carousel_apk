// Session ⇄ IPC boundary tests for review finding #1 (docs/PHASE0_CODE_REVIEW.md):
// a failed autosave never drops the draft; and the startup reopen and leave
// guard of plan D1. The Tauri bridge is the in-memory fake in
// src/test/fakeBackend.ts; the geometry is the real core through wasm (needs
// `pnpm wasm`).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { OpenedProject, Project, ProjectSummary, Recovery } from "../core/types";
import { backend, emptyProject, fakeSources, fakeTauriCore } from "../test/fakeBackend";
import { SAVE_NO_SPACE_ERROR } from "./errors";

vi.mock("@tauri-apps/api/core", () => fakeTauriCore);

/** Just enough of `window` + `history` for nav.ts: entries, a position, async popstate. */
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

function fakeStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
  };
}

let storage: ReturnType<typeof fakeStorage>;
const settle = () => new Promise((r) => setTimeout(r, 5));

// Fresh modules per test: autosave and the store keep module-level state.
async function load({ open = true } = {}) {
  vi.resetModules();
  const geometry = await import("../core/geometry");
  geometry.initGeometrySync(readFileSync(fileURLToPath(new URL("../wasm/pkg/carousel_wasm_bg.wasm", import.meta.url))));
  const store = await import("../editor/store");
  const autosave = await import("../editor/autosave");
  const actions = await import("../editor/actions");
  const nav = await import("./nav");
  const session = await import("./session");
  const s = () => store.useEditor.getState();
  if (open) s().loadProject(emptyProject("p0"));
  autosave.markSaved();
  return { store, autosave, actions, nav, session, s, screen: () => nav.useNav.getState().screen };
}

function summary(id: string, extra: Partial<ProjectSummary> = {}): ProjectSummary {
  return {
    id,
    name: id,
    aspect: "portrait3x4",
    slideCount: 3,
    layerCount: 0,
    modifiedMs: 0,
    uncleanShutdown: false,
    damaged: false,
    ...extra,
  };
}

/** Startup's commands: gc, device info, and projects that open as given. */
function startupBackend({
  summaries = [] as ProjectSummary[],
  recovery = null as Recovery | null,
  missing = [] as string[],
} = {}) {
  const opened: string[] = [];
  const closed: string[] = [];
  backend.handlers.gc_sweep = () => ({
    assetsDeleted: 0,
    proxiesDeleted: 0,
    exportsDeleted: 0,
    thumbnailsDeleted: 0,
    bytesFreed: 0,
  });
  backend.handlers.device_info = () => {
    throw "no device info on desktop";
  };
  backend.handlers.list_project_summaries = () => summaries;
  backend.handlers.open_project = (args) => {
    const id = args.id as string;
    if (missing.includes(id)) throw `project not found: ${id}`;
    opened.push(id);
    return { project: emptyProject(id), recovery } satisfies OpenedProject;
  };
  backend.handlers.close_project = (args) => {
    closed.push(args.id as string);
    return null;
  };
  return { opened, closed };
}

beforeEach(() => {
  backend.reset();
  vi.stubGlobal("window", fakeWindow());
  storage = fakeStorage();
  vi.stubGlobal("localStorage", storage);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("finding #1: a failed autosave never drops the draft", () => {
  it("New keeps the current project open and unsaved edits in memory when the save fails", async () => {
    const { actions, autosave, session, s } = await load();
    actions.addText();
    backend.failSave = true;

    await session.createProject("portrait4x5", 3, fakeSources());

    expect(s().project?.id).toBe("p0");
    expect(s().project?.layers).toHaveLength(1);
    expect(backend.calls).not.toContain("close_project");
    expect(backend.calls).not.toContain("new_project");
    expect(s().error).toBe(SAVE_NO_SPACE_ERROR);
    expect(autosave.hasUnsavedEdits()).toBe(true);

    // Once storage is back, the same edit is what gets saved.
    backend.failSave = false;
    await autosave.flushAutosave();
    expect(autosave.hasUnsavedEdits()).toBe(false);
    expect((backend.saved.at(-1) as Project).layers).toHaveLength(1);
    expect(s().error).toBeNull();
  });

  it("Open keeps the current project open when the save fails", async () => {
    const { actions, session, s } = await load();
    actions.addText();
    backend.failSave = true;

    await session.openProject("p9", fakeSources());

    expect(s().project?.id).toBe("p0");
    expect(s().project?.layers).toHaveLength(1);
    expect(backend.calls).not.toContain("close_project");
    expect(backend.calls).not.toContain("open_project");
    expect(s().error).toBe(SAVE_NO_SPACE_ERROR);
  });

  it("leaving the editor is refused while the save fails, and allowed once it works", async () => {
    const { actions, autosave, session } = await load();
    actions.addText();
    backend.failSave = true;

    expect(await session.leaveEditor()).toBe(false);
    expect(autosave.hasUnsavedEdits()).toBe(true);

    backend.failSave = false;
    expect(await session.leaveEditor()).toBe(true);
    expect(autosave.hasUnsavedEdits()).toBe(false);
  });

  it("schedules a retry after a failure, which saves without a new edit", async () => {
    vi.useFakeTimers();
    const { actions, autosave } = await load();
    actions.addText();
    backend.failSave = true;
    await expect(autosave.flushAutosave()).rejects.toBeInstanceOf(autosave.AutosaveError);

    backend.failSave = false;
    await vi.advanceTimersByTimeAsync(autosave.RETRY_MS + 10);
    expect(autosave.hasUnsavedEdits()).toBe(false);
    expect(backend.saved).toHaveLength(1);
  });

  it("going to the background does not close the session when the save fails", async () => {
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
    vi.stubGlobal("document", doc);
    const { actions, autosave } = await load();
    const stop = autosave.startAutosave();
    actions.addText();
    backend.failSave = true;

    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(backend.calls).toContain("save_project"));
    await new Promise((r) => setTimeout(r, 20));
    expect(backend.calls).not.toContain("close_project");

    // A good save on the next background closes it normally.
    backend.failSave = false;
    doc.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(backend.calls).toContain("close_project"));
    stop();
  });
});

describe("startup (plan D1)", () => {
  it("reopens the project the editor had open, without listing", async () => {
    const { nav, session, s, screen } = await load({ open: false });
    storage.setItem("carouselStudio.lastOpen", "p7");
    const { opened } = startupBackend({ summaries: [summary("p1", { uncleanShutdown: true })] });
    nav.installNav({ name: "projects" });

    await session.startup(fakeSources());

    expect(opened).toEqual(["p7"]);
    expect(s().project?.id).toBe("p7");
    expect(screen()).toEqual({ name: "editor", projectId: "p7" });
    expect(backend.calls).not.toContain("list_project_summaries");
    expect(s().banner).toBeNull();
    expect(s().error).toBeNull();
  });

  it("else reopens the newest unclean project with a banner, and closes older unclean ones", async () => {
    const { nav, session, s, screen } = await load({ open: false });
    const { opened, closed } = startupBackend({
      summaries: [
        summary("p1"),
        summary("p2", { uncleanShutdown: true, damaged: true }),
        summary("p3", { uncleanShutdown: true }),
        summary("p4", { uncleanShutdown: true }),
      ],
    });
    nav.installNav({ name: "projects" });

    await session.startup(fakeSources());

    expect(opened).toEqual(["p3"]);
    expect(s().project?.id).toBe("p3");
    expect(screen()).toEqual({ name: "editor", projectId: "p3" });
    expect(s().banner).toBe("Restored your last edit");
    expect(storage.getItem("carouselStudio.lastOpen")).toBe("p3");
    // p4's `.session` is left from an older kill; the damaged one is not touched.
    expect(closed).toEqual(["p4"]);
  });

  it("else stays on Projects with nothing open", async () => {
    const { nav, session, s, screen } = await load({ open: false });
    const { opened } = startupBackend({ summaries: [summary("p1"), summary("p2")] });
    nav.installNav({ name: "projects" });

    await session.startup(fakeSources());

    expect(opened).toEqual([]);
    expect(s().project).toBeNull();
    expect(screen()).toEqual({ name: "projects" });
    expect(s().error).toBeNull();
  });

  it("a last project that no longer opens is forgotten, and the rules go on", async () => {
    const { nav, session, s, screen } = await load({ open: false });
    storage.setItem("carouselStudio.lastOpen", "gone");
    startupBackend({ summaries: [summary("p1")], missing: ["gone"] });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    nav.installNav({ name: "projects" });

    await session.startup(fakeSources());
    warn.mockRestore();

    expect(storage.getItem("carouselStudio.lastOpen")).toBeNull();
    expect(s().project).toBeNull();
    expect(screen()).toEqual({ name: "projects" });
  });

  it("runs once even when called twice (StrictMode)", async () => {
    const { nav, session } = await load({ open: false });
    const { opened } = startupBackend({ summaries: [summary("p1", { uncleanShutdown: true })] });
    nav.installNav({ name: "projects" });

    await Promise.all([session.startup(fakeSources()), session.startup(fakeSources())]);

    expect(opened).toEqual(["p1"]);
  });
});

describe("leaving the editor (plan D1, finding #1 on the new path)", () => {
  async function inEditor() {
    const t = await load({ open: false });
    t.nav.installNav({ name: "projects" });
    t.nav.setLeaveGuard(t.session.leaveGuard);
    await t.session.createProject("portrait3x4", 3, fakeSources());
    expect(t.screen()).toEqual({ name: "editor", projectId: "p1" });
    expect(storage.getItem("carouselStudio.lastOpen")).toBe("p1");
    return t;
  }

  it("back is refused while the save fails, and the edit stays open; it works once saving does", async () => {
    const { actions, autosave, nav, s, screen } = await inEditor();
    actions.addText();
    backend.failSave = true;

    nav.goBack();
    await vi.waitFor(() => expect(s().error).toBe(SAVE_NO_SPACE_ERROR));
    await settle();
    expect(screen()).toEqual({ name: "editor", projectId: "p1" });
    expect(s().project?.layers).toHaveLength(1);
    expect(autosave.hasUnsavedEdits()).toBe(true);
    expect(backend.calls).not.toContain("close_project");
    expect(storage.getItem("carouselStudio.lastOpen")).toBe("p1");

    backend.failSave = false;
    nav.goBack();
    await vi.waitFor(() => expect(screen()).toEqual({ name: "projects" }));
    expect(s().project).toBeNull();
    expect(backend.calls).toContain("close_project");
    expect((backend.saved.at(-1) as Project).layers).toHaveLength(1);
    expect(storage.getItem("carouselStudio.lastOpen")).toBeNull();
  });

  it("back is refused while a job is running", async () => {
    const { nav, s, screen } = await inEditor();
    s().patch({ busy: "Importing 3…" });
    expect(await nav.navigate({ name: "projects" })).toBe(false);
    expect(screen()).toEqual({ name: "editor", projectId: "p1" });
    expect(s().project?.id).toBe("p1");
  });

  it("Editor and Export done only show the open project", async () => {
    const { session, s } = await inEditor();
    expect(await session.leaveGuard({ name: "projects" }, { name: "editor", projectId: "p1" })).toBe(true);
    expect(await session.leaveGuard({ name: "projects" }, { name: "editor", projectId: "p9" })).toBe(false);
    s().unloadProject();
    expect(await session.leaveGuard({ name: "projects" }, { name: "editor", projectId: "p1" })).toBe(false);
  });
});

describe("project ops need no project open", () => {
  it("rename, duplicate and delete refuse while a project is open", async () => {
    const { session, s } = await load();
    expect(await session.renameProject("p5", "Trip")).toBeNull();
    expect(await session.duplicateProject("p5")).toBeNull();
    expect(await session.deleteProject("p5")).toBe(false);
    expect(s().error).toMatch(/Close the open project/);
    expect(backend.calls).toEqual([]);
  });

  it("run once nothing is open", async () => {
    const { session } = await load({ open: false });
    backend.handlers.rename_project = (args) => summary(args.id as string, { name: args.name as string });
    backend.handlers.delete_project = () => null;
    expect((await session.renameProject("p5", "Trip"))?.name).toBe("Trip");
    expect(await session.deleteProject("p5")).toBe(true);
    expect(backend.calls).toEqual(["rename_project", "delete_project"]);
  });
});
