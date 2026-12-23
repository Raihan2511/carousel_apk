// The photo Style sheet (lane D3): shape (mask), frame and filter of the image
// layer it was opened for (`useEditor().sheet.layerId`). Mounted once by
// EditorScreen; open while `useEditor().sheet?.kind` is "style" (selection
// bar "Style"). If that layer goes, or is not a photo, the sheet closes.
//
// Compact, like the text sheet: one tab per group, its controls in rows that
// scroll sideways, and a clear backdrop, so the photo being styled stays in
// view and every change shows on the canvas as it is made.
//
// Every tap is one step through `editLayer` (styleOps.ts). A slider drag is
// one step too: `beginGesture` on the press, `liveEdit` per value, and
// `endGesture` on the release (or when the sheet closes mid-drag). Keyboard
// changes to a slider, with no press, are a step each.
//
// The filter row shows this photo under each filter, rendered by the core
// (`render_image_preview`, 128 px) one at a time while the Filter tab is
// open, and kept for the session (`FilterThumbs`).

import { convertFileSrc } from "@tauri-apps/api/core";
import { type ChangeEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { create } from "zustand";

import { reportError } from "../../app/errors";
import { frameGeometry, listFilters, maskPath } from "../../core/geometry";
import { renderImagePreview } from "../../core/ipc";
import type { FilterId, FilterInfo, FrameStyle, Layer, Mask, Rgba8 } from "../../core/types";
import { Sheet } from "../../ui/Sheet";
import { editLayer } from "../actions";
import { updateLayer } from "../layerOps";
import type { PreviewSources } from "../previewSources";
import { useEditor } from "../store";
import {
  FRAME_COLORS,
  FRAME_CREAM,
  FRAME_DEFAULT_SIZE,
  FRAME_SIZE_MAX,
  FRAME_SIZE_MIN,
  FRAME_STYLES,
  FilterThumbs,
  filterOf,
  sameColor,
  scaleMask,
  SHAPES,
  type ShapeId,
  shapeMask,
  shapeOf,
  svgPath,
  withFilter,
  withFilterAmount,
  withFrameColor,
  withFrameSize,
  withFrameStyle,
  withShape,
} from "./styleOps";
import "./StyleSheet.css";

export interface StyleSheetProps {
  sources: PreviewSources;
}

type StyleTab = "shape" | "frame" | "filter";

const TABS: readonly { tab: StyleTab; label: string }[] = [
  { tab: "shape", label: "Shape" },
  { tab: "frame", label: "Frame" },
  { tab: "filter", label: "Filter" },
];

/** Longest side of a shape or frame icon, in its own units (the SVG scales it). */
const ICON_UNITS = 40;

const hex2 = (n: number) => Math.round(n).toString(16).padStart(2, "0");
const toHex = (c: Rgba8) => `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}`;

// ---- filter thumbnails (session-wide) ----------------------------------------

/** Bumped whenever a thumbnail lands, so the open sheet re-reads them. */
const useThumbTick = create<{ tick: number }>()(() => ({ tick: 0 }));

const thumbs = new FilterThumbs(
  (probe, longEdge) => renderImagePreview(probe, longEdge).then((path) => convertFileSrc(path)),
  () => useThumbTick.setState((s) => ({ tick: s.tick + 1 })),
  // A thumbnail that fails shows its placeholder; the log has why.
  (e) => void reportError("Filter thumbnail", e),
);

let filters: FilterInfo[] | null = null;
/** The core's filters (wasm), asked once. */
const filterList = () => (filters ??= listFilters());

// ---- one step per slider drag -----------------------------------------------

/**
 * Edits from a range input on layer `layerId`: during a press, live frames of
 * one gesture recorded as one step `label` on release; without one (keys),
 * one step per change.
 */
function useSliderEdit(layerId: string, label: string) {
  const own = useRef(false);
  const unlisten = useRef<() => void>(() => {});
  const end = useCallback(() => {
    unlisten.current();
    unlisten.current = () => {};
    if (!own.current) return;
    own.current = false;
    useEditor.getState().endGesture(label);
  }, [label]);
  // The sheet closing mid-drag records what was dragged so far.
  useEffect(() => end, [end]);

  const begin = () => {
    const ed = useEditor.getState();
    if (own.current || ed.gestureActive) return;
    ed.beginGesture();
    own.current = useEditor.getState().gestureActive;
    if (!own.current) return;
    // On the window: the finger may be released off the slider.
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    unlisten.current = () => {
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
  };
  const edit = (fn: (l: Layer) => Layer) => {
    if (own.current) useEditor.getState().liveEdit((p) => updateLayer(p, layerId, fn));
    else editLayer(layerId, label, fn);
  };
  return { begin, edit };
}

// ---- the sheet --------------------------------------------------------------

export function StyleSheet({ sources }: StyleSheetProps) {
  const open = useEditor((s) => s.sheet?.kind === "style");
  const layer = useEditor((s) =>
    s.sheet?.kind === "style" ? (s.project?.layers.find((l) => l.id === s.sheet?.layerId) ?? null) : null,
  );
  const closeSheet = useEditor((s) => s.closeSheet);
  const photo = layer?.kind.type === "image" ? layer : null;

  useEffect(() => {
    if (open && !photo) closeSheet();
  }, [open, photo, closeSheet]);

  const title = (
    <>
      <span className="style-sheet-title">Style</span>
      <button type="button" className="btn btn-quiet style-sheet-done" onClick={closeSheet}>
        Done
      </button>
    </>
  );
  return (
    <Sheet open={open && !!photo} onClose={closeSheet} title={title} className="style-sheet" backdrop="clear">
      {photo && <StyleControls layer={photo} sources={sources} />}
    </Sheet>
  );
}

function StyleControls({ layer, sources }: { layer: Layer; sources: PreviewSources }) {
  const [tab, setTab] = useState<StyleTab>("shape");
  return (
    <div className="style-controls">
      <div className="style-tabs" role="tablist" aria-label="Photo style">
        {TABS.map((t) => (
          <button
            key={t.tab}
            type="button"
            role="tab"
            id={`style-tab-${t.tab}`}
            aria-selected={t.tab === tab}
            aria-controls="style-tab-panel"
            className={t.tab === tab ? "style-tab selected" : "style-tab"}
            onClick={() => setTab(t.tab)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="style-panel" id="style-tab-panel" role="tabpanel" aria-labelledby={`style-tab-${tab}`}>
        {tab === "shape" && <ShapeRow layer={layer} />}
        {tab === "frame" && <FramePanel layer={layer} />}
        {tab === "filter" && <FilterPanel layer={layer} sources={sources} />}
      </div>
    </div>
  );
}

/** An icon box (`w × h` units) at the layer's aspect, its longer side `ICON_UNITS`. */
function iconBox(layer: Layer): [number, number] {
  const w = Math.abs(layer.transform.width) || 1;
  const h = Math.abs(layer.transform.height) || 1;
  const k = ICON_UNITS / Math.max(w, h);
  return [Math.max(8, w * k), Math.max(8, h * k)];
}

// ---- shape ------------------------------------------------------------------

function ShapeRow({ layer }: { layer: Layer }) {
  const current = shapeOf(layer.mask);
  const [w, h] = iconBox(layer);
  // The real mask paths, at the photo's own aspect.
  const icons = useMemo(
    () =>
      SHAPES.map((s) => {
        const mask: Mask = shapeMask(s.shape, w, h) ?? { type: "rect" };
        return { ...s, d: svgPath(maskPath(mask, w, h)) };
      }),
    [w, h],
  );
  const pick = (shape: ShapeId) => editLayer(layer.id, "Change shape", (l) => withShape(l, shape));
  return (
    <div className="style-chips" role="radiogroup" aria-labelledby="style-tab-shape">
      {icons.map((s) => (
        <button
          key={s.shape}
          type="button"
          role="radio"
          aria-checked={s.shape === current}
          className={s.shape === current ? "style-chip selected" : "style-chip"}
          onClick={() => pick(s.shape)}
        >
          <svg className="style-icon" viewBox={`-1 -1 ${w + 2} ${h + 2}`} aria-hidden="true">
            <path d={s.d} className={s.shape === "none" ? "style-icon-shape none" : "style-icon-shape"} />
          </svg>
          <span className="style-chip-label">{s.label}</span>
        </button>
      ))}
    </div>
  );
}

// ---- frame ------------------------------------------------------------------

function FrameIcon({ style, layer, color }: { style: FrameStyle | null; layer: Layer; color: Rgba8 }) {
  const clipId = useId();
  const [w, h] = iconBox(layer);
  const geo = useMemo(() => {
    if (!style) return null;
    // Thin follows the mask; the others ignore it (and clear it when chosen).
    const mask = style === "thin" && layer.mask ? scaleMask(layer.mask, w / (Math.abs(layer.transform.width) || 1)) : null;
    return frameGeometry({ style, color, size: FRAME_DEFAULT_SIZE[style] }, mask, w, h);
  }, [style, layer.mask, color, w, h]);
  const clip = geo?.clip ? svgPath(geo.clip) : null;
  return (
    <svg className="style-icon" viewBox={`-1 -1 ${w + 2} ${h + 2}`} aria-hidden="true">
      {clip && (
        <defs>
          <clipPath id={clipId}>
            <path d={clip} clipRule="evenodd" />
          </clipPath>
        </defs>
      )}
      <g clipPath={clip ? `url(#${clipId})` : undefined}>
        <rect width={w} height={h} className="style-icon-photo" />
        {geo && <path d={svgPath(geo.paper)} fillRule="evenodd" fill={toHex(color)} />}
      </g>
    </svg>
  );
}

function FramePanel({ layer }: { layer: Layer }) {
  const frame = layer.frame;
  const color = frame?.color ?? FRAME_CREAM;
  const size = useSliderEdit(layer.id, "Change frame size");
  const sizePct = Math.round((frame?.size ?? FRAME_SIZE_MIN) * 100);
  const onSize = (e: ChangeEvent<HTMLInputElement>) => {
    const pct = Number(e.target.value);
    if (Number.isFinite(pct)) size.edit((l) => withFrameSize(l, pct / 100));
  };
  return (
    <>
      <div className="style-chips" role="radiogroup" aria-labelledby="style-tab-frame">
        {FRAME_STYLES.map((f) => {
          const on = (frame?.style ?? null) === f.style;
          return (
            <button
              key={f.label}
              type="button"
              role="radio"
              aria-checked={on}
              className={on ? "style-chip selected" : "style-chip"}
              onClick={() => editLayer(layer.id, "Change frame", (l) => withFrameStyle(l, f.style))}
            >
              <FrameIcon style={f.style} layer={layer} color={color} />
              <span className="style-chip-label">{f.label}</span>
            </button>
          );
        })}
      </div>
      <div className="style-chips style-swatches" role="radiogroup" aria-label="Frame colour">
        {FRAME_COLORS.map((c) => {
          const on = !!frame && sameColor(c.color, frame.color);
          return (
            <button
              key={c.label}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={c.label}
              title={c.label}
              disabled={!frame}
              className={on ? "style-swatch selected" : "style-swatch"}
              style={{ background: toHex(c.color) }}
              onClick={() => editLayer(layer.id, "Change frame colour", (l) => withFrameColor(l, c.color))}
            />
          );
        })}
      </div>
      <label className="style-slider">
        <span className="style-slider-label">Size</span>
        <input
          type="range"
          min={Math.round(FRAME_SIZE_MIN * 100)}
          max={Math.max(Math.round(FRAME_SIZE_MAX * 100), sizePct)}
          step={1}
          value={sizePct}
          disabled={!frame}
          onPointerDown={size.begin}
          onChange={onSize}
        />
        <output className="style-slider-value">{frame ? `${sizePct}%` : ""}</output>
      </label>
    </>
  );
}

// ---- filter -----------------------------------------------------------------

function FilterPanel({ layer, sources }: { layer: Layer; sources: PreviewSources }) {
  useThumbTick((s) => s.tick);
  const list = filterList();
  const current = filterOf(layer);
  const asset = layer.kind.type === "image" ? layer.kind.asset : "";
  const amount = useSliderEdit(layer.id, "Change filter strength");
  const amountPct = layer.kind.type === "image" ? Math.round((layer.kind.adjust?.amount ?? 1) * 100) : 100;

  // The latest layer for the queue: a new filter or amount needs no new thumbnails.
  const latest = useRef(layer);
  useEffect(() => {
    latest.current = layer;
  });
  useEffect(() => {
    thumbs.want(
      latest.current,
      list.map((f) => f.id),
    );
    return () => thumbs.want(null, []);
  }, [asset, list]);

  const proxy = useMemo(() => {
    const rec = sources.knownAssets().find(([a]) => a === asset)?.[1];
    return rec ? convertFileSrc(rec.proxyPath) : null;
  }, [sources, asset]);

  const pick = (filter: FilterId | null) => editLayer(layer.id, "Change filter", (l) => withFilter(l, filter));
  const onAmount = (e: ChangeEvent<HTMLInputElement>) => {
    const pct = Number(e.target.value);
    if (Number.isFinite(pct)) amount.edit((l) => withFilterAmount(l, pct / 100));
  };
  const tile = (id: FilterId | null, label: string, url: string | null | undefined) => {
    const on = current === id;
    return (
      <button
        key={id ?? "none"}
        type="button"
        role="radio"
        aria-checked={on}
        className={on ? "style-chip style-filter selected" : "style-chip style-filter"}
        onClick={() => pick(id)}
      >
        <span className="style-thumb" aria-busy={url === undefined}>
          {url && <img src={url} alt="" draggable={false} />}
        </span>
        <span className="style-chip-label">{label}</span>
      </button>
    );
  };
  return (
    <>
      <div className="style-chips" role="radiogroup" aria-labelledby="style-tab-filter">
        {tile(null, "None", proxy)}
        {list.map((f) => tile(f.id, f.label, thumbs.get(asset, f.id)))}
      </div>
      <label className="style-slider">
        <span className="style-slider-label">Amount</span>
        <input
          type="range"
          min={0}
          max={100}
          step={1}
          value={current ? amountPct : 100}
          disabled={!current}
          onPointerDown={amount.begin}
          onChange={onAmount}
        />
        <output className="style-slider-value">{current ? `${amountPct}%` : ""}</output>
      </label>
    </>
  );
}
