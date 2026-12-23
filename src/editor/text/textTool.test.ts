// The text sheet's session (plan B4): adding, editing and deleting text are
// one undo step each, a new text left empty leaves nothing, and the box the
// core fits lands latest-request-wins with its centre kept. The Tauri bridge
// is the in-memory fake (src/test/fakeBackend.ts); slide sizes come from the
// real core through wasm (needs `pnpm wasm`).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Layer, Project, TextFit } from "../../core/types";
import { backend, emptyProject, fakeTauriCore } from "../../test/fakeBackend";

vi.mock("@tauri-apps/api/core", () => fakeTauriCore);

// Fresh modules per test: the store and the session keep module-level state.
async function load(project: Project = emptyProject("p0")) {
  vi.resetModules();
  const geometry = await import("../../core/geometry");
  geometry.initGeometrySync(
    readFileSync(fileURLToPath(new URL("../../wasm/pkg/carousel_wasm_bg.wasm", import.meta.url))),
  );
  const store = await import("../store");
  const textOps = await import("../textOps");
  const tool = await import("./textTool");
  const s = () => store.useEditor.getState();
  s().loadProject(project);
  return { s, tool, textOps };
}

const text = (l: Layer | undefined) => (l?.kind.type === "text" ? l.kind.text : undefined);
/** Let the fake bridge's promises settle. */
const flush = () => new Promise((r) => setTimeout(r, 0));

/** "Hello" as an existing, fitted text layer on slide 0. */
async function withText() {
  const { textOps } = await load();
  const l = textOps.defaultTextLayer(540, 600, 1080);
  if (l.kind.type !== "text") throw new Error("not text");
  const layer: Layer = { ...l, kind: { ...l.kind, text: "Hello" }, transform: { ...l.transform, width: 400 } };
  const loaded = await load({ ...emptyProject("p0"), layers: [layer] });
  return { ...loaded, layer };
}

beforeEach(() => backend.reset());

describe("text session: one undo step each", () => {
  it("Add text: a new layer in the middle of the slide on screen, one step", async () => {
    const { s, tool } = await load();
    tool.addTextAndEdit();
    expect(tool.useTextSheet.getState()).toMatchObject({ open: true, isNew: true });
    const [added] = s().project!.layers;
    expect(added.transform).toMatchObject({ cx: 540, cy: 675 });
    expect(s().selectedId).toBe(added.id);

    tool.editDraft((t) => ({ ...t, text: "Hi" }));
    tool.editDraft((t) => ({ ...t, text: "Hi\nthere" }));
    // Done before the last fit has landed: it still belongs in the step.
    tool.closeTextSheet();
    await tool.textEditSettled();

    expect(tool.useTextSheet.getState().open).toBe(false);
    const [l] = s().project!.layers;
    expect(text(l)).toBe("Hi\nthere");
    expect(s().gestureActive).toBe(false);
    expect(s().undoLabel).toBe("Add text");
    s().undo();
    expect(s().project!.layers).toHaveLength(0);
    expect(s().canUndo).toBe(false);
  });

  it("cancelling a new empty text leaves no layer and no step", async () => {
    const { s, tool } = await load();
    tool.addTextAndEdit();
    tool.editDraft((t) => ({ ...t, text: "x" }));
    await flush();
    tool.editDraft((t) => ({ ...t, text: "  " }));
    tool.closeTextSheet();
    await tool.textEditSettled();

    expect(s().project!.layers).toHaveLength(0);
    expect(s().canUndo).toBe(false);
    expect(s().selectedId).toBeNull();
    expect(s().gestureActive).toBe(false);
  });

  it("Edit text: one step, undo restores the old text", async () => {
    const { s, tool, layer } = await withText();
    s().select(layer.id);
    tool.editSelectedText();
    expect(tool.useTextSheet.getState()).toMatchObject({ open: true, isNew: false, layerId: layer.id });

    for (const t of ["Hello!", "Hello!!", "Hello!!!"]) tool.editDraft((k) => ({ ...k, text: t }));
    tool.editDraft((k) => ({ ...k, weight: 700 }));
    tool.closeTextSheet();
    await tool.textEditSettled();

    expect(text(s().project!.layers[0])).toBe("Hello!!!");
    expect(s().undoLabel).toBe("Edit text");
    s().undo();
    expect(s().project!.layers[0]).toEqual(layer);
    expect(s().canUndo).toBe(false);
  });

  it("an existing text emptied is deleted, as one step", async () => {
    const { s, tool, layer } = await withText();
    tool.openTextSheet({ layerId: layer.id });
    tool.editDraft((k) => ({ ...k, text: "" }));
    tool.closeTextSheet();
    await tool.textEditSettled();

    expect(s().project!.layers).toHaveLength(0);
    expect(s().selectedId).toBeNull();
    expect(s().undoLabel).toBe("Delete text");
    s().undo();
    expect(s().project!.layers[0]).toEqual(layer);
    expect(s().canUndo).toBe(false);
  });

  it("closing without a change makes no step", async () => {
    const { s, tool, layer } = await withText();
    tool.openTextSheet({ layerId: layer.id });
    tool.closeTextSheet();
    await tool.textEditSettled();
    expect(s().canUndo).toBe(false);
    expect(s().gestureActive).toBe(false);
  });

  it("does not open for a locked or hidden text, or during another gesture", async () => {
    const { s, tool, layer } = await withText();
    s().applyEdit("Lock", (p) => ({ ...p, layers: [{ ...layer, locked: true }] }));
    tool.openTextSheet({ layerId: layer.id });
    expect(tool.useTextSheet.getState().open).toBe(false);
    s().beginGesture();
    tool.addTextAndEdit();
    expect(tool.useTextSheet.getState().open).toBe(false);
    expect(s().project!.layers).toHaveLength(1);
  });

  it("editing a text on another slide brings that slide on screen", async () => {
    const { layer } = await withText();
    const onSlide1: Layer = { ...layer, transform: { ...layer.transform, cx: 1620 } };
    const { tool } = await load({ ...emptyProject("p0"), layers: [onSlide1] });
    const { useView } = await import("../view");
    useView.getState().setFrame({ width: 400, height: 600 }, "portrait4x5", 3, "p0");
    expect(useView.getState().currentSlide).toBe(0);
    tool.openTextSheet({ layerId: layer.id });
    expect(tool.useTextSheet.getState().open).toBe(true);
    expect(useView.getState().currentSlide).toBe(1);

    // Already on screen: the view is left as it is (a zoom is kept).
    tool.closeTextSheet();
    await tool.textEditSettled();
    const zoomed = { scale: 1, tx: -1500, ty: -200 };
    useView.getState().setView(zoomed);
    expect(useView.getState().currentSlide).toBe(1);
    tool.openTextSheet({ layerId: layer.id });
    expect(useView.getState().currentSlide).toBe(1);
    expect(useView.getState().view).toBe(zoomed);
  });
});

describe("fitting the box", () => {
  it("each change lands with the core's size and the centre kept", async () => {
    const { s, tool, layer } = await withText();
    tool.openTextSheet({ layerId: layer.id });
    tool.editDraft((k) => ({ ...k, text: "a\nb\nc" }));
    await flush();
    const l = s().project!.layers[0];
    // The fake wraps at max(box width at opening, 0.9 × slide width): 972.
    expect(l.transform).toMatchObject({ cx: 540, cy: 600, width: 0.9 * 1080, height: Math.ceil(3 * 1.2 * 96) });
  });

  it("latest request wins, whatever order the answers come back in", async () => {
    const { s, tool, layer } = await withText();
    const pending: { args: Record<string, unknown>; resolve(f: TextFit): void }[] = [];
    backend.handlers.fit_text_box = (args) =>
      new Promise<TextFit>((resolve) => {
        pending.push({ args, resolve });
      });
    tool.openTextSheet({ layerId: layer.id });
    tool.editDraft((k) => ({ ...k, text: "one" }));
    tool.editDraft((k) => ({ ...k, text: "two" }));
    expect(pending).toHaveLength(2);
    expect(pending[0].args).toMatchObject({ minWrapWidth: 0.9 * 1080 });
    expect((pending[1].args.layer as Layer).transform.width).toBe(400);

    pending[1].resolve({ width: 222, height: 111, lines: 1 });
    await flush();
    pending[0].resolve({ width: 999, height: 999, lines: 9 });
    await flush();

    const l = s().project!.layers[0];
    expect(text(l)).toBe("two");
    expect(l.transform).toMatchObject({ width: 222, height: 111, cx: 540, cy: 600 });
  });

  it("a failed fit keeps the text, reports in plain words, and the step still lands", async () => {
    const { s, tool, layer } = await withText();
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    backend.handlers.fit_text_box = () => {
      throw "text: font system poisoned";
    };
    tool.openTextSheet({ layerId: layer.id });
    tool.editDraft((k) => ({ ...k, text: "Bye" }));
    tool.closeTextSheet();
    await tool.textEditSettled();

    expect(text(s().project!.layers[0])).toBe("Bye");
    expect(s().project!.layers[0].transform).toEqual(layer.transform);
    expect(s().error).not.toContain("poisoned");
    expect(log).toHaveBeenCalled();
    expect(s().undoLabel).toBe("Edit text");
    log.mockRestore();
  });
});

describe("fonts", () => {
  it("asks the core once", async () => {
    const { tool } = await load();
    const a = await tool.loadFonts();
    const b = await tool.loadFonts();
    expect(a).toEqual(b);
    expect(a.map((f) => f.family)).toContain("Inter");
    expect(backend.calls.filter((c) => c === "list_fonts")).toHaveLength(1);
  });
});
