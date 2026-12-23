// Text previews (plan B4, risk 3): one render in flight per layer with the
// newest wish next (latest wins), no re-render mid-gesture when only the box
// changed, and failures in plain words. The Tauri bridge is the in-memory
// fake; image decoding is stubbed (Node has no Image or ImageBitmap).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The fake bridge first: the mock factory below needs it before anything
// that imports the bridge is evaluated.
import { backend, emptyProject, fakeTauriCore } from "../test/fakeBackend";
import { GENERIC_ERROR } from "../app/errors";
import type { Layer } from "../core/types";
import { PreviewSources } from "./previewSources";
import { useEditor } from "./store";
import { defaultTextLayer } from "./textOps";

vi.mock("@tauri-apps/api/core", () => fakeTauriCore);

class FakeImage {
  decoding = "";
  src = "";
  naturalWidth = 10;
  naturalHeight = 10;
  decode() {
    return Promise.resolve();
  }
}

/** Every `render_text_preview` call, each answered when the test says. */
let renders: { layer: Layer; resolve(path: string): void; reject(e: unknown): void }[] = [];

beforeEach(() => {
  backend.reset();
  renders = [];
  backend.handlers.render_text_preview = (args) =>
    new Promise<string>((resolve, reject) => {
      renders.push({ layer: args.layer as Layer, resolve, reject });
    });
  vi.stubGlobal("Image", FakeImage);
  vi.stubGlobal("ImageBitmap", class {});
  vi.stubGlobal("createImageBitmap", async () => ({ width: 10, height: 10, close() {} }));
  useEditor.getState().loadProject(emptyProject("p0"));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const flush = () => new Promise((r) => setTimeout(r, 0));

function hello(): Layer {
  const l = defaultTextLayer(540, 675, 1080);
  if (l.kind.type !== "text") throw new Error("not text");
  return { ...l, kind: { ...l.kind, text: "Hello" } };
}
const withText = (l: Layer, text: string): Layer => (l.kind.type === "text" ? { ...l, kind: { ...l.kind, text } } : l);
const wider = (l: Layer): Layer => ({ ...l, transform: { ...l.transform, width: l.transform.width * 1.5 } });

/** A source with `layer` rendered and cached. */
async function rendered(layer: Layer) {
  const sources = new PreviewSources();
  expect(sources.text(layer)).toBeNull();
  renders[0].resolve("/cache/text/a.png");
  await flush();
  expect(sources.text(layer)).not.toBeNull();
  return sources;
}

describe("text previews", () => {
  it("mid-gesture, a new box alone keeps the old bitmap; outside a gesture it re-renders", async () => {
    const layer = hello();
    const sources = await rendered(layer);
    expect(renders).toHaveLength(1);

    useEditor.getState().beginGesture();
    const hit = sources.text(wider(layer));
    expect(hit).not.toBeNull();
    expect(renders).toHaveLength(1);

    // The kind changed (typing, a baked scale): render even mid-gesture.
    sources.text(withText(wider(layer), "Hello!"));
    expect(renders).toHaveLength(2);
    useEditor.getState().cancelGesture();

    renders[1].resolve("/cache/text/b.png");
    await flush();
    // Same kind, new box, no gesture: re-render.
    sources.text(wider(wider(withText(layer, "Hello!"))));
    expect(renders).toHaveLength(3);
  });

  it("one render in flight per layer; the newest wish goes next, the ones between never", async () => {
    const layer = hello();
    const sources = new PreviewSources();
    sources.text(layer);
    sources.text(withText(layer, "H"));
    sources.text(withText(layer, "He"));
    sources.text(withText(layer, "Hel"));
    expect(renders).toHaveLength(1);

    renders[0].resolve("/cache/text/a.png");
    await flush();
    // Started on landing, without waiting for a redraw.
    expect(renders).toHaveLength(2);
    expect(renders[1].layer.kind).toMatchObject({ text: "Hel" });
  });

  it("a failure shows plain words, logs the raw error, and the newest wish still goes", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const errors: string[] = [];
    const sources = new PreviewSources();
    sources.onError = (m) => errors.push(m);
    const layer = hello();
    sources.text(layer);
    sources.text(withText(layer, "Hey"));

    renders[0].reject("text: shaping failed");
    await flush();

    expect(errors).toEqual([GENERIC_ERROR]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("Text preview"), "text: shaping failed");
    expect(renders).toHaveLength(2);
    // The failed render is not asked for again.
    sources.text(layer);
    renders[1].resolve("/cache/text/b.png");
    await flush();
    expect(renders).toHaveLength(2);
  });
});
