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

import type { ImportedAsset, Project } from "../core/types";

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
      default:
        throw `unexpected command ${cmd}`;
    }
  },
};

export function emptyProject(id: string, aspect: Project["aspect"] = "portrait4x5", slideCount = 3): Project {
  return { schemaVersion: 1, id, name: id, aspect, slideCount, background: { r: 255, g: 255, b: 255, a: 255 }, layers: [] };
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
