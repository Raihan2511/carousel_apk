// In-memory stand-in for the Tauri bridge, shared by the IPC boundary tests
// (review findings #1, #3, #5 of docs/PHASE0_CODE_REVIEW.md). Each test file
// mocks the bridge with it:
//
//   import { backend, fakeTauriCore } from "../test/fakeBackend";
//   vi.mock("@tauri-apps/api/core", () => fakeTauriCore);
//   beforeEach(() => backend.reset());
//
// Commands it does not know reject, unless a test adds a handler to
// `backend.handlers` (reset with the rest).

import {
  type FontFamily,
  type ImportedAsset,
  type Layer,
  type Project,
  SCHEMA_VERSION,
  type TextFit,
  type TextInk,
} from "../core/types";

export const backend = {
  calls: [] as string[],
  failSave: false,
  saved: [] as unknown[],
  exportGate: null as null | Promise<void>,
  importResult: null as unknown,
  picked: [] as { path: string; mime: string }[],
  nextId: 1,
  handlers: {} as Record<string, (args: Record<string, unknown>) => unknown>,
  reset() {
    backend.calls = [];
    backend.failSave = false;
    backend.saved = [];
    backend.exportGate = null;
    backend.importResult = null;
    backend.picked = [];
    backend.nextId = 1;
    backend.handlers = {};
  },
};

export const fakeTauriCore = {
  convertFileSrc: (p: string) => p,
  invoke: async (cmd: string, args: Record<string, unknown>) => {
    backend.calls.push(cmd);
    const handler = backend.handlers[cmd];
    if (handler) return handler(args);
    switch (cmd) {
      case "save_project":
        if (backend.failSave) throw "No space left on device (os error 28)";
        backend.saved.push(structuredClone(args.project));
        return null;
      case "new_project":
        return emptyProject(`p${backend.nextId++}`, args.aspect as Project["aspect"], args.slideCount as number);
      case "open_project":
      case "close_project":
        return null;
      case "export_project":
        if (backend.exportGate) await backend.exportGate;
        return {
          files: ["/cache/exports/a_01.jpg", "/cache/exports/a_02.jpg"],
          perSlideMs: [1, 1],
          totalMs: 2,
          width: 1080,
          height: 1350,
          fileBytes: [1000, 1000],
          jpegQuality: 92,
          cachePeakBytes: 0,
          cacheBudgetBytes: 1,
        };
      case "pick_images":
        return backend.picked;
      case "import_files":
        return backend.importResult;
      case "list_fonts":
        return FAKE_FONTS;
      case "fit_text_box":
        return fakeFit(args.layer as Layer, args.minWrapWidth as number);
      case "render_layer_preview":
        return `/cache/previews/${(args.layer as Layer).id}@${args.scale as number}.png`;
      case "render_image_preview":
        return `/cache/previews/img_${(args.layer as Layer).id}_${args.longEdge as number}.jpg`;
      case "find_faces":
        return [];
      case "measure_text":
        return fakeInk(args.layer as Layer);
      default:
        throw `unexpected command ${cmd}`;
    }
  },
};

/** What `list_fonts` answers unless a test sets a handler. */
export const FAKE_FONTS: FontFamily[] = [
  { family: "Inter", weights: [400, 700] },
  { family: "Pacifico", weights: [400] },
];

/**
 * A stand-in for the core's `fit_text_box`: one line per `\n`, wrapped at
 * max(box width, `minWrapWidth`), nothing measured.
 */
export function fakeFit(layer: Layer, minWrapWidth: number): TextFit {
  if (layer.kind.type !== "text") throw `layer ${layer.id} is not a text layer`;
  const lines = layer.kind.text.split("\n").length;
  return {
    width: Math.max(Math.abs(layer.transform.width), minWrapWidth),
    height: Math.ceil(lines * layer.kind.lineHeight * layer.kind.fontSize),
    lines,
  };
}

/** A stand-in for the core's `measure_text`: one line, the whole box (what the box check uses). */
export function fakeInk(layer: Layer): TextInk {
  if (layer.kind.type !== "text") throw `layer ${layer.id} is not a text layer`;
  const t = layer.transform;
  return { lines: [{ x: 0, y: 0, w: Math.abs(t.width), h: Math.abs(t.height) }] };
}

export function emptyProject(id: string, aspect: Project["aspect"] = "portrait4x5", slideCount = 3): Project {
  return {
    schemaVersion: SCHEMA_VERSION,
    id,
    name: id,
    aspect,
    slideCount,
    background: { r: 255, g: 255, b: 255, a: 255 },
    layers: [],
  };
}

export function asset(n: number): ImportedAsset {
  return {
    asset: n.toString(16).padStart(64, "0"),
    format: "jpeg",
    width: 4000,
    height: 3000,
    proxyPath: `/cache/proxies/${n}.jpg`,
    thumbPath: `/cache/proxies/${n}_256.jpg`,
    deduplicated: false,
    decodeMs: 1,
    totalMs: 2,
  };
}

/** A PreviewSources that only accepts registrations. */
export const fakeSources = () => ({ registerAssets: () => undefined }) as never;
