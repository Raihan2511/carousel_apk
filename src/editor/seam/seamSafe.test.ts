// Seam Safe (plan B6, on ink since P10): issues come from the core once per
// project and ink update, a fix is one named undo step, locked text is never
// moved, and Export asks first when text sits on a cut. The export itself is
// stubbed; the Tauri bridge is the in-memory fake (its `measure_text` answers
// the whole box unless a test says otherwise); the geometry is the real core
// through wasm (needs `pnpm wasm`).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Layer, Project, TextInk, Transform } from "../../core/types";
import { backend, fakeTauriCore } from "../../test/fakeBackend";

vi.mock("@tauri-apps/api/core", () => fakeTauriCore);
vi.mock("../../export/actions", () => ({ exportAndShow: vi.fn(async () => {}) }));

beforeEach(() => backend.reset());
afterEach(() => vi.useRealTimers());

const t = (cx: number, cy: number, width: number, height: number): Transform => ({
  cx,
  cy,
  width,
  height,
  rotationDeg: 0,
  flipX: false,
  flipY: false,
});

function text(id: string, transform: Transform, flags: Partial<Pick<Layer, "locked" | "hidden">> = {}): Layer {
  return {
    id,
    kind: {
      type: "text",
      text: id,
      font: "Inter",
      fontSize: 96,
      lineHeight: 1.2,
      color: { r: 0, g: 0, b: 0, a: 255 },
      align: "center",
      weight: 400,
      outline: null,
      shadow: null,
    },
    transform,
    opacity: 1,
    blend: "normal",
    mask: null,
    locked: false,
    hidden: false,
    frame: null,
    ...flags,
  };
}

/** 4:5 × 3: seams at 1080 and 2160. */
function project(layers: Layer[]): Project {
  return {
    schemaVersion: 2,
    id: "p",
    name: "p",
    aspect: "portrait4x5",
    slideCount: 3,
    background: { r: 255, g: 255, b: 255, a: 255 },
    layers,
  };
}

/** 1000..1200: across seam 1080, centre on slide 1, so the fix is +104. */
const ACROSS = t(1100, 400, 200, 100);
/** 1100 wide: across seam 1080 with no room on any slide. */
const TOO_WIDE = t(1100, 700, 1100, 100);
const CLEAR = t(500, 400, 200, 100);

// Fresh modules per test: the store keeps its history in module state.
async function load(layers: Layer[]) {
  vi.resetModules();
  const geometry = await import("../../core/geometry");
  geometry.initGeometrySync(
    readFileSync(fileURLToPath(new URL("../../wasm/pkg/carousel_wasm_bg.wasm", import.meta.url))),
  );
  const store = await import("../store");
  const seam = await import("./seamSafe");
  const exporting = await import("../../export/actions");
  const s = () => store.useEditor.getState();
  s().loadProject(project(layers));
  const exportAndShow = vi.mocked(exporting.exportAndShow);
  exportAndShow.mockClear();
  return { seam, s, exportAndShow };
}

const cxOf = (p: Project | null, id: string) => p?.layers.find((l) => l.id === id)?.transform.cx;

describe("issues", () => {
  it("are the core's, worked out once per project object", async () => {
    const { seam, s } = await load([text("a", ACROSS), text("ok", CLEAR), text("wide", TOO_WIDE)]);
    const issues = seam.seamIssuesOf(s().project);
    expect(issues.map((i) => i.layerId)).toEqual(["a", "wide"]);
    expect(issues[0]).toEqual({ layerId: "a", cuts: [{ kind: "seam", axis: "x", pos: 1080 }], fix: { dx: 104, dy: 0 } });
    expect(issues[1].fix).toBeNull();
    expect(seam.seamIssuesOf(s().project)).toBe(issues);
    // A new project object is a new answer; none at all is one shared empty array.
    s().select("ok");
    expect(seam.seamIssuesOf(s().project)).toBe(issues);
    s().applyEdit("Move", (p) => ({ ...p, layers: p.layers.filter((l) => l.id === "ok") }));
    expect(seam.seamIssuesOf(s().project)).toEqual([]);
    expect(seam.seamIssuesOf(s().project)).toBe(seam.seamIssuesOf(null));
  });

  it("keep locked text but drop its fix; hidden text is ignored", async () => {
    const { seam, s } = await load([text("locked", ACROSS, { locked: true }), text("hidden", ACROSS, { hidden: true })]);
    expect(seam.seamIssuesOf(s().project)).toEqual([
      { layerId: "locked", cuts: [{ kind: "seam", axis: "x", pos: 1080 }], fix: null },
    ]);
  });
});

describe("fixes", () => {
  it("move the selected text off the seam as one undo step", async () => {
    const { seam, s } = await load([text("a", ACROSS), text("b", t(2160, 400, 200, 100))]);
    s().select("a");
    seam.moveSelectedOffSeam();
    expect(cxOf(s().project, "a")).toBe(1204);
    expect(cxOf(s().project, "b")).toBe(2160);
    expect(s().undoLabel).toBe("Move text off seam");
    expect(seam.seamIssuesOf(s().project).map((i) => i.layerId)).toEqual(["b"]);
    s().undo();
    expect(cxOf(s().project, "a")).toBe(1100);
    expect(s().canUndo).toBe(false);
  });

  it("do nothing for a selection with no fix", async () => {
    const { seam, s } = await load([text("wide", TOO_WIDE), text("ok", CLEAR), text("locked", ACROSS, { locked: true })]);
    for (const id of ["wide", "ok", "locked", null]) {
      s().select(id);
      seam.moveSelectedOffSeam();
    }
    expect(s().canUndo).toBe(false);
  });

  it("Fix all moves every fixable text in one step", async () => {
    const { seam, s } = await load([
      text("a", ACROSS),
      text("b", t(2160, 400, 200, 100)),
      text("wide", TOO_WIDE),
      text("locked", ACROSS, { locked: true }),
    ]);
    seam.fixAllSeamIssues();
    expect(cxOf(s().project, "a")).toBe(1204);
    expect(cxOf(s().project, "b")).toBe(2284);
    expect(cxOf(s().project, "wide")).toBe(1100);
    expect(cxOf(s().project, "locked")).toBe(1100);
    expect(s().undoLabel).toBe("Fix seams");
    s().undo();
    expect(s().canUndo).toBe(false);
    expect(cxOf(s().project, "b")).toBe(2160);
  });
});

describe("the view follows a fixed text", () => {
  /** The canvas has measured itself: on slide 0, fitted. */
  async function withView(layers: Layer[]) {
    const loaded = await load(layers);
    const { useView } = await import("../view");
    useView.getState().setFrame({ width: 400, height: 600 }, "portrait4x5", 3, "p");
    return { ...loaded, view: () => useView.getState() };
  }

  it("to the slide the selected text landed on", async () => {
    // Badge / "Fix seam" on slide 0's side of the seam: the text lands on slide 1.
    const { seam, s, view } = await withView([text("a", ACROSS)]);
    s().select("a");
    seam.moveSelectedOffSeam();
    expect(cxOf(s().project, "a")).toBe(1204);
    expect(view().currentSlide).toBe(1);
  });

  it("not when the text stays on the slide on screen (a zoom is kept)", async () => {
    // 900..1100: centre on slide 0, so the fix moves it back onto slide 0.
    const { seam, s, view } = await withView([text("a", t(1000, 400, 200, 100))]);
    const zoomed = { scale: 1, tx: -700, ty: -200 };
    view().setView(zoomed);
    expect(view().currentSlide).toBe(0);
    s().select("a");
    seam.moveSelectedOffSeam();
    expect(cxOf(s().project, "a")).toBe(956);
    expect(view().currentSlide).toBe(0);
    expect(view().view).toBe(zoomed);
  });

  it("not when there was nothing to fix", async () => {
    const { seam, s, view } = await withView([text("wide", TOO_WIDE)]);
    s().select("wide");
    seam.moveSelectedOffSeam();
    expect(view().currentSlide).toBe(0);
  });

  it("Fix all: when it moved one text off the slide on screen, but not several", async () => {
    const one = await withView([text("a", ACROSS), text("wide", TOO_WIDE)]);
    one.seam.fixAllSeamIssues();
    expect(one.view().currentSlide).toBe(1);

    const two = await withView([text("a", ACROSS), text("b", t(2160, 400, 200, 100))]);
    two.seam.fixAllSeamIssues();
    expect(cxOf(two.s().project, "b")).toBe(2284);
    expect(two.view().currentSlide).toBe(0);
  });
});

describe("the export gate", () => {
  it("exports straight away when no text is on a cut", async () => {
    const { seam, exportAndShow } = await load([text("ok", CLEAR)]);
    await seam.exportWithSeamCheck();
    expect(exportAndShow).toHaveBeenCalledOnce();
    expect(seam.useSeamSafeSheet.getState().open).toBe(false);
  });

  it("asks first when text is on a cut; Export anyway exports as it is", async () => {
    const { seam, s, exportAndShow } = await load([text("a", ACROSS)]);
    await seam.exportWithSeamCheck();
    expect(exportAndShow).not.toHaveBeenCalled();
    expect(seam.useSeamSafeSheet.getState().open).toBe(true);
    await seam.exportAnyway();
    expect(exportAndShow).toHaveBeenCalledOnce();
    expect(seam.useSeamSafeSheet.getState().open).toBe(false);
    expect(cxOf(s().project, "a")).toBe(1100);
  });

  it("Fix all then exports, unless some text is still on a cut", async () => {
    const fixable = await load([text("a", ACROSS)]);
    await fixable.seam.exportWithSeamCheck();
    await fixable.seam.fixAllAndExport();
    expect(cxOf(fixable.s().project, "a")).toBe(1204);
    expect(fixable.exportAndShow).toHaveBeenCalledOnce();
    expect(fixable.seam.useSeamSafeSheet.getState().open).toBe(false);

    const stuck = await load([text("a", ACROSS), text("wide", TOO_WIDE)]);
    await stuck.seam.exportWithSeamCheck();
    await stuck.seam.fixAllAndExport();
    expect(cxOf(stuck.s().project, "a")).toBe(1204);
    expect(stuck.exportAndShow).not.toHaveBeenCalled();
    expect(stuck.seam.useSeamSafeSheet.getState().open).toBe(true);
    expect(stuck.seam.seamIssuesOf(stuck.s().project).map((i) => i.layerId)).toEqual(["wide"]);
  });
});

describe("on ink", () => {
  /**
   * Two centred lines in a box 1000..1300 across seam 1080, its ink only in
   * the middle: 1100..1280 and 1140..1240, clear of the seam.
   */
  const CENTRED = t(1150, 400, 300, 240);
  const CENTRED_INK: TextInk = {
    lines: [
      { x: 100, y: 10, w: 180, h: 100 },
      { x: 140, y: 125, w: 100, h: 100 },
    ],
  };
  /** The core measures every text as `ink`. */
  const measured = (ink: TextInk) => {
    backend.handlers.measure_text = () => ink;
  };
  const measures = () => backend.calls.filter((c) => c === "measure_text").length;

  it("centred multi-line text with no ink on the seam has no issue once measured", async () => {
    const { seam, s, exportAndShow } = await load([text("c", CENTRED)]);
    measured(CENTRED_INK);
    // Not measured yet: checked on its box, which crosses the seam.
    expect(seam.seamIssuesOf(s().project).map((i) => i.layerId)).toEqual(["c"]);
    await seam.inkSettled(s().project!);
    expect(seam.seamIssuesOf(s().project)).toEqual([]);
    // The gate lets it through.
    await seam.exportWithSeamCheck();
    expect(exportAndShow).toHaveBeenCalledOnce();
    expect(seam.useSeamSafeSheet.getState().open).toBe(false);
  });

  it("hands the core the measured ink by layer id, and only for measured texts", async () => {
    const seen: Record<string, TextInk>[] = [];
    vi.doMock("../../core/geometry", async (actual) => {
      const real = await actual<typeof import("../../core/geometry")>();
      return {
        ...real,
        textCutIssuesInk: (p: Project, ink: Record<string, TextInk>) => {
          seen.push(ink);
          return real.textCutIssuesInk(p, ink);
        },
      };
    });
    try {
      const { seam, s } = await load([text("c", CENTRED), text("ok", CLEAR), text("h", ACROSS, { hidden: true })]);
      measured(CENTRED_INK);
      seam.seamIssuesOf(s().project);
      await seam.inkSettled(s().project!);
      seam.seamIssuesOf(s().project);
      expect(seen).toEqual([{}, { c: CENTRED_INK, ok: CENTRED_INK }]);
    } finally {
      vi.doUnmock("../../core/geometry");
    }
  });

  it("ink on the seam is still an issue, its fix worked out on the ink", async () => {
    const { seam, s } = await load([text("c", CENTRED)]);
    // One line 1050..1250: across 1080.
    measured({ lines: [{ x: 50, y: 10, w: 200, h: 100 }] });
    await seam.inkSettled(s().project!);
    const [issue] = seam.seamIssuesOf(s().project);
    expect(issue.cuts).toEqual([{ kind: "seam", axis: "x", pos: 1080 }]);
    expect(issue.fix).not.toBeNull();
  });

  it("is measured once per text, style and box size: a move reuses it", async () => {
    const { seam, s } = await load([text("c", CENTRED)]);
    measured(CENTRED_INK);
    await seam.inkSettled(s().project!);
    expect(measures()).toBe(1);
    s().applyEdit("Move", (p) => ({
      ...p,
      layers: p.layers.map((l) => ({ ...l, transform: { ...l.transform, cx: l.transform.cx + 10 } })),
    }));
    await seam.inkSettled(s().project!);
    expect(measures()).toBe(1);
    // Wider box: measured again.
    s().applyEdit("Resize", (p) => ({
      ...p,
      layers: p.layers.map((l) => ({ ...l, transform: { ...l.transform, width: 320 } })),
    }));
    await seam.inkSettled(s().project!);
    expect(measures()).toBe(2);
    // Hidden and empty text are not measured at all.
    const blank = text("e", CLEAR);
    if (blank.kind.type === "text") blank.kind.text = " ";
    const other = await load([text("h", CENTRED, { hidden: true }), blank]);
    await other.seam.inkSettled(other.s().project!);
    expect(measures()).toBe(2);
  });

  it("a new answer when ink lands, the same one until then", async () => {
    const { seam, s } = await load([text("c", CENTRED)]);
    let answer: (ink: TextInk) => void = () => undefined;
    backend.handlers.measure_text = () => new Promise<TextInk>((r) => (answer = r));
    const before = seam.seamIssuesOf(s().project);
    const settled = seam.inkSettled(s().project!);
    expect(seam.seamIssuesOf(s().project)).toBe(before);
    answer(CENTRED_INK);
    await settled;
    expect(seam.seamIssuesOf(s().project)).not.toBe(before);
    expect(seam.seamIssuesOf(s().project)).toEqual([]);
  });

  it("text the core cannot measure is checked on its box, and not asked again", async () => {
    const { seam, s } = await load([text("c", CENTRED)]);
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    backend.handlers.measure_text = () => {
      throw "text: font system poisoned";
    };
    await seam.inkSettled(s().project!);
    await seam.inkSettled(s().project!);
    expect(measures()).toBe(1);
    expect(seam.seamIssuesOf(s().project).map((i) => i.layerId)).toEqual(["c"]);
    expect(s().error).toBeNull();
    log.mockRestore();
  });

  it("Export waits for ink on its way, but not for ever: then it checks the box", async () => {
    const quick = await load([text("c", CENTRED)]);
    backend.handlers.measure_text = () => new Promise<TextInk>((r) => setTimeout(() => r(CENTRED_INK), 50));
    await quick.seam.exportWithSeamCheck();
    expect(quick.exportAndShow).toHaveBeenCalledOnce();

    const slow = await load([text("c", CENTRED)]);
    vi.useFakeTimers();
    backend.handlers.measure_text = () => new Promise<TextInk>(() => undefined);
    const gate = slow.seam.exportWithSeamCheck();
    await vi.advanceTimersByTimeAsync(slow.seam.INK_WAIT_MS);
    await gate;
    expect(slow.exportAndShow).not.toHaveBeenCalled();
    expect(slow.seam.useSeamSafeSheet.getState().open).toBe(true);
  });
});
