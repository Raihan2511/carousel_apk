// Reel ⇄ IPC boundary: a reel is only offered for the export it was made
// from, and a stopped one leaves neither a result nor an error.

import { beforeEach, describe, expect, it, vi } from "vitest";

import { useEditor } from "../editor/store";
import { backend, fakeTauriCore } from "../test/fakeBackend";
import { currentReel, makeReel, saveReel, shareReel, stopReel, useReel } from "./actions";

vi.mock("@tauri-apps/api/core", () => fakeTauriCore);

const files = ["/cache/exports/a_01.jpg", "/cache/exports/a_02.jpg"];
const made = { file: "/cache/exports/reel_1.mp4", seconds: 8, width: 1080, height: 1920, fileBytes: 9, totalMs: 1 };
const exported = (f: string[]) => useEditor.setState({ exportResult: { files: f } as never });

/** A `make_reel` that settles when told to. */
function heldReel() {
  let finish!: () => void;
  let fail!: (e: string) => void;
  backend.handlers.make_reel = () =>
    new Promise((resolve, reject) => {
      finish = () => resolve(made);
      fail = reject;
    });
  return { finish: () => finish(), fail: (e: string) => fail(e) };
}

beforeEach(() => {
  backend.reset();
  backend.handlers.cancel_reel = () => null;
  backend.handlers.reel_progress = () => 0.5;
  useReel.setState({ phase: "idle", progress: 0, reel: null });
  useEditor.setState({ error: null, busy: null });
  exported(files);
});

describe("making a reel", () => {
  it("shows progress, then offers the reel for that export and length only", async () => {
    const job = heldReel();
    const running = makeReel(8);
    await vi.waitFor(() => expect(useReel.getState()).toMatchObject({ phase: "making", progress: 0.5 }));
    job.finish();
    await running;
    const { reel, phase } = useReel.getState();
    expect(phase).toBe("idle");
    expect(currentReel(reel, files, 8)?.file).toBe(made.file);
    expect(currentReel(reel, files, 15)).toBeNull();
    expect(currentReel(reel, [...files], 8)).toBeNull();
    expect(currentReel(reel, undefined, 8)).toBeNull();
  });

  it("keeps asking to stop until it has stopped, and shows no error", async () => {
    const job = heldReel();
    const running = makeReel(8);
    stopReel();
    await vi.waitFor(() => expect(backend.calls.filter((c) => c === "cancel_reel").length).toBeGreaterThan(1));
    void makeReel(15); // refused: one at a time
    expect(backend.calls.filter((c) => c === "make_reel")).toHaveLength(1);
    job.fail("makeReel: reel cancelled");
    await running;
    expect(useReel.getState()).toMatchObject({ phase: "idle", reel: null });
    expect(useEditor.getState().error).toBeNull();
  });

  it("drops a reel whose export was cleared meanwhile", async () => {
    const job = heldReel();
    const running = makeReel(8);
    useEditor.setState({ exportResult: null });
    job.finish();
    await running;
    expect(useReel.getState().reel).toBeNull();
  });

  it("says so in plain words when it fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const job = heldReel();
    const running = makeReel(8);
    job.fail("makeReel: no space left for the reel");
    await running;
    expect(useEditor.getState().error).toMatch(/out of storage/);
    expect(useReel.getState().phase).toBe("idle");
  });
});

describe("a finished reel", () => {
  it("is saved once and shared on its own", async () => {
    const sent: unknown[] = [];
    backend.handlers.make_reel = () => made;
    backend.handlers.save_to_gallery = (a) => (sent.push(a.files), ["content://1"]);
    backend.handlers.share_slides = (a) => (sent.push(a.files), null);
    await makeReel(8);
    await saveReel(useReel.getState().reel!);
    expect(useReel.getState().reel?.saved).toBe(true);
    await shareReel(useReel.getState().reel!);
    expect(sent).toEqual([[made.file], [made.file]]);
  });
});
