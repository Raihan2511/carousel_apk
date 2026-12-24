// Editor test page (editor.html, dev server only): the real EditorScreen in a
// browser, for touch tests the unit tests cannot reach (e2e/editor-touch.spec.ts
// drives it with Chromium's touch emulation). The Tauri bridge is a stand-in
// that knows the few commands the editor asks for while editing: fonts, text
// box fitting (the box keeps its size) and text previews (drawn with a 2D
// canvas, so text is visible in screenshots). Photos are generated gradients
// registered as if imported (`editorAddPhoto`), their proxies data URLs.

import { createRoot } from "react-dom/client";

import { initGeometry } from "../core/geometry";
import type { CropRect, Layer } from "../core/types";
import { EditorScreen } from "../editor/EditorScreen";
import { seamBadges } from "../editor/gestures";
import { PreviewSources } from "../editor/previewSources";
import { seamIssuesOf } from "../editor/seam/seamSafe";
import { useEditor } from "../editor/store";
import { useTextSheet } from "../editor/text/textTool";
import { useView, worldToScreen } from "../editor/view";
import type { EditorProbe } from "./protocol";
import "../ui/ui.css";
import "../App.css";

function textPreview(layer: Layer, scale: number): string {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(Math.abs(layer.transform.width) * scale));
  c.height = Math.max(1, Math.round(Math.abs(layer.transform.height) * scale));
  const ctx = c.getContext("2d")!;
  if (layer.kind.type === "text") {
    const k = layer.kind;
    ctx.fillStyle = `rgb(${k.color.r}, ${k.color.g}, ${k.color.b})`;
    ctx.font = `${k.weight} ${k.fontSize * scale}px sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(k.text, c.width / 2, c.height / 2);
  }
  return c.toDataURL("image/png");
}

/** A `width × height` photo: a diagonal gradient with a grid, so a crop shows in screenshots. */
function photoDataUrl(width: number, height: number): string {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  const ctx = c.getContext("2d")!;
  const g = ctx.createLinearGradient(0, 0, width, height);
  g.addColorStop(0, "#1f6feb");
  g.addColorStop(0.5, "#f2cc60");
  g.addColorStop(1, "#d1242f");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.6)";
  ctx.lineWidth = Math.max(1, width / 200);
  const step = Math.min(width, height) / 8;
  ctx.beginPath();
  for (let x = step; x < width; x += step) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
  }
  for (let y = step; y < height; y += step) {
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
  }
  ctx.stroke();
  return c.toDataURL("image/png");
}

const commands: Record<string, (args: Record<string, unknown>) => unknown> = {
  list_fonts: () => [{ family: "Inter", weights: [400, 700] }],
  fit_text_box: (a) => {
    const t = (a.layer as Layer).transform;
    return { width: Math.abs(t.width), height: Math.abs(t.height), lines: 1 };
  },
  render_text_preview: (a) => textPreview(a.layer as Layer, a.scale as number),
  render_layer_preview: (a) => textPreview(a.layer as Layer, a.scale as number),
  find_faces: () => [],
  measure_text: (a) => {
    const t = (a.layer as Layer).transform;
    return { lines: [{ x: 0, y: 0, w: Math.abs(t.width), h: Math.abs(t.height) }] };
  },
};

Object.assign(window, {
  __TAURI_INTERNALS__: {
    invoke: async (cmd: string, args: Record<string, unknown>) => {
      const run = commands[cmd];
      if (!run) throw new Error(`${cmd}: not in the editor test page`);
      return run(args);
    },
    // Previews are data URLs; the editor appends `?v=<n>`, which a fragment swallows.
    convertFileSrc: (path: string) => `${path}#`,
  },
});

function probe(): EditorProbe {
  const { project, selectedId, gestureActive, undoLabel, mode, crop } = useEditor.getState();
  const { view, box, currentSlide } = useView.getState();
  const sheet = useTextSheet.getState();
  const r = document.querySelector(".slide-canvas")!.getBoundingClientRect();
  const page = ([x, y]: [number, number]): [number, number] => [r.left + x, r.top + y];
  const layerCentres: Record<string, [number, number]> = {};
  const badges: Record<string, [number, number]> = {};
  const crops: Record<string, CropRect> = {};
  for (const l of project?.layers ?? []) if (l.kind.type === "image") crops[l.id] = l.kind.crop;
  if (project && view && box) {
    for (const l of project.layers) layerCentres[l.id] = page(worldToScreen(view, l.transform.cx, l.transform.cy));
    for (const b of seamBadges(seamIssuesOf(project), project.layers, view, box)) badges[b.layerId] = page(b.at);
  }
  return {
    selectedId,
    textSheetOpen: sheet.open,
    textSheetLayerId: sheet.layerId,
    gestureActive,
    currentSlide,
    view,
    layerCentres,
    badges,
    undoLabel,
    mode,
    crop,
    crops,
    canvas: { x: r.left, y: r.top, width: r.width, height: r.height },
  };
}

void initGeometry().then(() => {
  const sources = new PreviewSources();
  createRoot(document.getElementById("root") as HTMLElement).render(<EditorScreen sources={sources} />);
  window.editorLoad = (project) => useEditor.getState().loadProject(project);
  window.editorProbe = probe;
  window.editorAddPhoto = (asset, width, height) =>
    sources.registerAssets([
      {
        asset,
        format: "png",
        width,
        height,
        proxyPath: photoDataUrl(width, height),
        thumbPath: "",
        deduplicated: false,
        decodeMs: 0,
        totalMs: 0,
      },
    ]);
  window.editorReady = true;
});
