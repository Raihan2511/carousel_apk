// The Stickers sheet (lane D5): the catalogue (`listStickers`) by category,
// with core-rendered thumbnails and tint swatches. Mounted once by
// EditorScreen; open while `useEditor().sheet?.kind` is "stickers".
//
// From the toolbar (`sheet.layerId` null) a tap on a sticker adds it with the
// chosen tint (`addSticker`: one step, centred on the slide on screen,
// selected) and closes the sheet so it can be moved. From the selection bar
// on a sticker (`sheet.layerId` set) the sheet edits that one: a tint is one
// step "Recolour sticker", another sticker one step "Change sticker" (same
// centre and tint, `swapSticker`). Its backdrop is then clear, so the change
// shows on the canvas. If that layer goes (undo), the sheet closes.
//
// Thumbnails are tinted with the chosen tint: 18 small renders, one at a
// time (`ThumbQueue`), kept for the session, so a colour already seen comes
// back at once. While a sticker's new colour loads its last thumbnail stays.

import { convertFileSrc } from "@tauri-apps/api/core";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { reportError } from "../../app/errors";
import { listStickers } from "../../core/geometry";
import { renderLayerPreview } from "../../core/ipc";
import type { Layer, Rgba8, StickerInfo, StickerKind } from "../../core/types";
import { Sheet } from "../../ui/Sheet";
import { addSticker, editLayer } from "../actions";
import { setTint } from "../layerOps";
import type { PreviewSources } from "../previewSources";
import { useEditor } from "../store";
import {
  ALL_CATEGORIES,
  categoryLabel,
  effectiveTint,
  sameTint,
  stickerCategories,
  stickersIn,
  swapSticker,
  THUMB_SCALE,
  ThumbQueue,
  thumbKey,
  thumbLayer,
  TINTS,
} from "./stickerOps";
import "./StickerSheet.css";

/** Every sticker thumbnail of the session. */
const thumbs = new ThumbQueue(
  (layer) => renderLayerPreview(layer, THUMB_SCALE),
  (e) => reportError("Sticker preview", e),
);
const subscribeThumbs = (fn: () => void) => thumbs.subscribe(fn);
const thumbsVersion = () => thumbs.version;

/** The last thumbnail shown per sticker id, kept on screen while another tint loads. */
const lastShown = new Map<string, string>();

/** The catalogue, read from the core once it is first needed (after `initGeometry`). */
let catalogue: StickerInfo[] | null = null;
const stickerCatalogue = () => (catalogue ??= listStickers());

const hex2 = (n: number) => Math.round(n).toString(16).padStart(2, "0");
const toHex = (c: Rgba8) => `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}`;

export interface StickerSheetProps {
  /** Part of the sheet contract; the thumbnails are files shown as images, not drawn through it. */
  sources: PreviewSources;
}

export function StickerSheet(_props: StickerSheetProps) {
  const open = useEditor((s) => s.sheet?.kind === "stickers");
  const layerId = useEditor((s) => (s.sheet?.kind === "stickers" ? s.sheet.layerId : null));
  const target = useEditor((s) => (layerId ? (s.project?.layers.find((l) => l.id === layerId) ?? null) : null));
  const closeSheet = useEditor((s) => s.closeSheet);
  const recolour = layerId !== null;
  const gone = recolour && target?.kind.type !== "sticker";
  useEffect(() => {
    if (open && gone) closeSheet();
  }, [open, gone, closeSheet]);

  const title = (
    <>
      <span className="sticker-sheet-title">{recolour ? "Edit sticker" : "Stickers"}</span>
      <button type="button" className="btn btn-quiet sticker-sheet-done" onClick={closeSheet}>
        Done
      </button>
    </>
  );
  return (
    <Sheet
      open={open && !gone}
      onClose={closeSheet}
      title={title}
      className="sticker-sheet"
      backdrop={recolour ? "clear" : "dim"}
    >
      {open && !gone && <StickerControls key={layerId ?? ""} target={target} onAdded={closeSheet} />}
    </Sheet>
  );
}

function StickerControls({ target, onAdded }: { target: Layer | null; onAdded(): void }) {
  const list = useMemo(stickerCatalogue, []);
  const categories = useMemo(() => stickerCategories(list), [list]);
  const [category, setCategory] = useState(ALL_CATEGORIES);
  const [addTint, setAddTint] = useState<Rgba8 | null>(null);
  const kind: StickerKind | null = target?.kind.type === "sticker" ? target.kind : null;
  const tint = kind ? kind.tint : addTint;
  const current = kind ? list.find((s) => s.id === kind.sticker) : undefined;
  // A placed sticker that cannot be tinted has no tint to change.
  const tintable = kind ? (current?.tintable ?? false) : true;

  const shown = useMemo(() => stickersIn(list, category), [list, category]);
  // Asking again for what is cached or running costs nothing (`want` skips it).
  const jobs = useMemo(
    () => shown.map((info) => ({ key: thumbKey(info, tint), layer: thumbLayer(info, tint) })),
    [shown, tint],
  );
  useEffect(() => {
    thumbs.want(jobs);
    return () => thumbs.want([]);
  }, [jobs]);
  useSyncExternalStore(subscribeThumbs, thumbsVersion);

  const pickTint = (t: Rgba8 | null) => {
    if (!target) setAddTint(t);
    else editLayer(target.id, "Recolour sticker", (l) => setTint(l, t));
  };
  const pickSticker = (info: StickerInfo) => {
    if (!target) {
      addSticker(info, effectiveTint(info, addTint));
      onAdded();
    } else {
      editLayer(target.id, "Change sticker", (l) => swapSticker(l, info));
    }
  };

  return (
    <div className="sticker-controls">
      <div className="sticker-chips" role="radiogroup" aria-label="Category">
        {categories.map((c) => (
          <button
            key={c}
            type="button"
            role="radio"
            aria-checked={c === category}
            className={c === category ? "sticker-chip selected" : "sticker-chip"}
            onClick={() => setCategory(c)}
          >
            {categoryLabel(c)}
          </button>
        ))}
      </div>

      <div className="sticker-grid" role="group" aria-label={target ? "Change sticker" : "Add a sticker"}>
        {shown.map((info) => {
          const key = thumbKey(info, tint);
          const fresh = thumbs.path(key);
          if (fresh) lastShown.set(info.id, fresh);
          const path = fresh ?? lastShown.get(info.id);
          const selected = info.id === kind?.sticker;
          return (
            <button
              key={info.id}
              type="button"
              className={selected ? "sticker-cell selected" : "sticker-cell"}
              aria-label={info.label}
              aria-pressed={target ? selected : undefined}
              title={info.label}
              onClick={() => pickSticker(info)}
            >
              {path ? (
                <img className="sticker-thumb" src={convertFileSrc(path)} alt="" draggable={false} />
              ) : (
                <span className={thumbs.hasFailed(key) ? "sticker-placeholder failed" : "sticker-placeholder"} />
              )}
            </button>
          );
        })}
      </div>

      <div className="sticker-chips sticker-tints" role="radiogroup" aria-label="Colour">
        <button
          type="button"
          role="radio"
          aria-checked={tint === null}
          disabled={!tintable}
          className={tint === null ? "sticker-chip selected" : "sticker-chip"}
          onClick={() => pickTint(null)}
        >
          Original
        </button>
        {TINTS.map((c) => (
          <button
            key={toHex(c)}
            type="button"
            role="radio"
            aria-checked={sameTint(c, tint)}
            aria-label={toHex(c)}
            disabled={!tintable}
            className={sameTint(c, tint) ? "sticker-swatch selected" : "sticker-swatch"}
            style={{ background: toHex(c) }}
            onClick={() => pickTint(c)}
          />
        ))}
      </div>
    </div>
  );
}
