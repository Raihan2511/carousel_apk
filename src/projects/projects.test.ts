// Projects screen flows (plan D1): delete with a 5 s Undo, committed on
// timeout, on going to the background, on another delete or before opening a
// project; plus the card words and name checks. The Tauri bridge is the
// in-memory fake in src/test/fakeBackend.ts.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MAX_NAME_CHARS, type ProjectSummary } from "../core/types";
import { backend, emptyProject, fakeSources, fakeTauriCore } from "../test/fakeBackend";

vi.mock("@tauri-apps/api/core", () => fakeTauriCore);

function summary(id: string, extra: Partial<ProjectSummary> = {}): ProjectSummary {
  return {
    id,
    name: `Trip ${id}`,
    aspect: "portrait3x4",
    slideCount: 3,
    layerCount: 0,
    modifiedMs: 0,
    uncleanShutdown: false,
    damaged: false,
    ...extra,
  };
}

/** Ids passed to `delete_project`, in order. */
let deleted: string[];

// Fresh modules per test: the projects store and its timer are module state.
async function load() {
  vi.resetModules();
  const projects = await import("./projects");
  const store = await import("../editor/store");
  const list = [summary("p1"), summary("p2"), summary("p3")];
  backend.handlers.list_project_summaries = () => list.filter((p) => !deleted.includes(p.id));
  backend.handlers.delete_project = (args) => {
    deleted.push(args.id as string);
    return null;
  };
  await projects.refreshProjects();
  const visible = () => {
    const s = projects.useProjects.getState();
    return projects.visibleSummaries(s.summaries, s.pendingDelete)?.map((p) => p.id);
  };
  return { projects, store, visible };
}

beforeEach(() => {
  backend.reset();
  deleted = [];
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("delete with Undo", () => {
  it("hides the card at once and Undo brings it back with nothing deleted", async () => {
    vi.useFakeTimers();
    const { projects, visible } = await load();

    await projects.deleteWithUndo(summary("p2"));
    expect(visible()).toEqual(["p1", "p3"]);
    // A kill now keeps the project: nothing is written yet.
    await vi.advanceTimersByTimeAsync(projects.DELETE_UNDO_MS - 100);
    expect(deleted).toEqual([]);

    projects.undoDelete();
    expect(visible()).toEqual(["p1", "p2", "p3"]);
    await vi.advanceTimersByTimeAsync(projects.DELETE_UNDO_MS * 2);
    expect(deleted).toEqual([]);
  });

  it("deletes when the Undo runs out", async () => {
    vi.useFakeTimers();
    const { projects, visible } = await load();

    await projects.deleteWithUndo(summary("p2"));
    await vi.advanceTimersByTimeAsync(projects.DELETE_UNDO_MS);

    expect(deleted).toEqual(["p2"]);
    expect(projects.useProjects.getState().pendingDelete).toBeNull();
    expect(visible()).toEqual(["p1", "p3"]);
  });

  it("deletes when the app goes to the background", async () => {
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
    vi.stubGlobal("document", doc);
    const { projects } = await load();
    const stop = projects.installPendingDeletes();

    await projects.deleteWithUndo(summary("p1"));
    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));

    await vi.waitFor(() => expect(deleted).toEqual(["p1"]));
    stop();
  });

  it("a second delete carries out the first and offers Undo for the second", async () => {
    vi.useFakeTimers();
    const { projects, visible } = await load();

    await projects.deleteWithUndo(summary("p1"));
    await projects.deleteWithUndo(summary("p3"));

    expect(deleted).toEqual(["p1"]);
    expect(projects.useProjects.getState().pendingDelete?.id).toBe("p3");
    expect(visible()).toEqual(["p2"]);

    projects.undoDelete();
    await vi.advanceTimersByTimeAsync(projects.DELETE_UNDO_MS * 2);
    expect(deleted).toEqual(["p1"]);
    expect(visible()).toEqual(["p2", "p3"]);
  });

  it("opening a project carries out the pending delete first", async () => {
    const { projects, store } = await load();
    backend.handlers.open_project = (args) => ({ project: emptyProject(args.id as string), recovery: null });
    vi.stubGlobal("window", { history: { pushState: () => undefined } });
    vi.stubGlobal("localStorage", { setItem: () => undefined });

    await projects.deleteWithUndo(summary("p1"));
    await projects.openFromList("p2", fakeSources());

    expect(deleted).toEqual(["p1"]);
    expect(backend.calls.indexOf("delete_project")).toBeLessThan(backend.calls.indexOf("open_project"));
    expect(store.useEditor.getState().project?.id).toBe("p2");
  });

  it("a delete that fails brings the card back and says why", async () => {
    vi.useFakeTimers();
    const { projects, store, visible } = await load();
    backend.handlers.delete_project = () => {
      throw "Permission denied (os error 13)";
    };

    await projects.deleteWithUndo(summary("p2"));
    await vi.advanceTimersByTimeAsync(projects.DELETE_UNDO_MS);

    expect(visible()).toEqual(["p1", "p2", "p3"]);
    // In plain words; the raw "os error 13" goes to the log only.
    expect(store.useEditor.getState().error).toBe("The phone didn't allow access to a file. Please try again.");
  });
});

describe("card words and names", () => {
  it("says how many slides and how long ago", async () => {
    const { cardSubtitle, formatAgo } = await import("./format");
    const now = Date.UTC(2026, 11, 22, 12);
    expect(formatAgo(now - 10_000, now)).toBe("just now");
    expect(formatAgo(now - 5 * 60_000, now)).toBe("5 min ago");
    expect(formatAgo(now - 2 * 3_600_000 - 1, now)).toBe("2 h ago");
    expect(formatAgo(now - 3 * 86_400_000, now)).toBe("3 d ago");
    expect(cardSubtitle(summary("p1", { slideCount: 10, modifiedMs: now - 7_200_000 }), now)).toEqual([
      "10 slides · 3:4",
      "edited 2 h ago",
    ]);
    expect(cardSubtitle(summary("p2", { slideCount: 1, aspect: "square", modifiedMs: now }), now)).toEqual([
      "1 slide · 1:1",
      "edited just now",
    ]);
  });

  it("checks names like the core does", async () => {
    const { nameProblem } = await import("./format");
    expect(nameProblem("  Summer  ")).toBeNull();
    expect(nameProblem("   ")).toMatch(/Type a name/);
    expect(nameProblem("a".repeat(MAX_NAME_CHARS))).toBeNull();
    expect(nameProblem("a".repeat(MAX_NAME_CHARS + 1))).toMatch(/80 characters/);
    // Characters, not UTF-16 units: 80 emoji are fine.
    expect(nameProblem("📷".repeat(MAX_NAME_CHARS))).toBeNull();
    expect(nameProblem("tab\there")).toMatch(/control character/);
  });
});
