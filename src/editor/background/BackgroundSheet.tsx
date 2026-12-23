// The Background sheet (lane D4): a solid colour (`setSolidBackground`),
// gradients, paper and grain (`setBackground` with a fill), or a blurred
// photo from the canvas or the gallery (`setBackground` with an image kind,
// `importAssets`); Remove (`removeBackground`). Mounted once by EditorScreen;
// open while `useEditor().sheet?.kind` is "background" (toolbar "Background",
// or the selection bar's on a background layer). Every choice is one step.
//
// Compact, like the text sheet: one tab per kind (Colour, Gradient, Photo,
// Texture) with its choices in a row that scrolls sideways, and a clear
// backdrop, so the canvas above shows the core's real render of each choice
// at once. It opens on the tab of the current background, which is marked.
//
// Swatches: colours and gradients are CSS (a gradient's angle mapped by
// `cssGradientAngle`; close enough, since the canvas shows the real one).
// Paper and grain cannot be faked in CSS: their swatches show the base colour
// until a core render (`renderLayerPreview` of a small fill layer) lands,
// one texture at a time, kept for the session. Photos are drawn with draw.ts
// from the canvas's own proxies (`PreviewSources.forScale`).

import { convertFileSrc } from "@tauri-apps/api/core";
import { useEffect, useMemo, useRef, useState } from "react";

import { reportError } from "../../app/errors";
import { coverCrop } from "../../core/geometry";
import { renderLayerPreview } from "../../core/ipc";
import type { Project } from "../../core/types";
import { Icon } from "../../ui/icons";
import { Sheet } from "../../ui/Sheet";
import { importAssets, removeBackground, setBackground, setSolidBackground } from "../actions";
import { drawLayer } from "../draw";
import { backgroundLayer, type ImageSource, newImageLayer } from "../layerOps";
import { thumbMatrix } from "../layers/layersTool";
import type { PreviewSources } from "../previewSources";
import { useEditor } from "../store";
import {
  type BackgroundTab,
  BLUR_PRESETS,
  type BlurLevel,
  blurLevelOf,
  blurOf,
  canvasPhotos,
  COLOR_PRESETS,
  currentBackground,
  DEFAULT_BLUR_LEVEL,
  type FillPreset,
  fillCss,
  fillKind,
  GRADIENT_PRESETS,
  isCurrentColor,
  isCurrentFill,
  isCurrentPhoto,
  photoBackground,
  rgbaCss,
  tabOf,
  TEXTURE_PRESETS,
  textureThumbLayer,
  withBlur,
} from "./backgroundOps";
import "./BackgroundSheet.css";

export interface BackgroundSheetProps {
  /** For `importAssets` (a gallery photo) and the canvas photos it offers. */
  sources: PreviewSources;
}

const TABS: readonly { tab: BackgroundTab; label: string }[] = [
  { tab: "color", label: "Colour" },
  { tab: "gradient", label: "Gradient" },
  { tab: "photo", label: "Photo" },
  { tab: "texture", label: "Texture" },
];

/** Photo thumbnail side, CSS px (matches `.bg-tile`). */
const PHOTO_THUMB_PX = 56;

export function BackgroundSheet({ sources }: BackgroundSheetProps) {
  const open = useEditor((s) => s.sheet?.kind === "background");
  const closeSheet = useEditor((s) => s.closeSheet);
  const project = useEditor((s) => s.project);
  const hasLayer = project !== null && backgroundLayer(project) !== null;
  const title = (
    <>
      <span className="bg-sheet-title">Background</span>
      <button
        type="button"
        className="btn btn-quiet bg-sheet-remove"
        disabled={!hasLayer}
        title="Remove background"
        onClick={removeBackground}
      >
        Remove
      </button>
    </>
  );
  return (
    <Sheet
      open={open && project !== null}
      onClose={closeSheet}
      title={title}
      className="background-sheet"
      backdrop="clear"
    >
      {project && <BackgroundControls project={project} sources={sources} />}
    </Sheet>
  );
}

function BackgroundControls({ project, sources }: { project: Project; sources: PreviewSources }) {
  const bg = currentBackground(project);
  // Mounted on each open: the sheet opens on the current background's tab.
  const [tab, setTab] = useState<BackgroundTab>(() => tabOf(bg));
  // The blur a newly chosen photo gets; a photo background shows its own.
  const [blurLevel, setBlurLevel] = useState<BlurLevel>(
    () => (bg.type === "photo" ? blurLevelOf(bg.kind.adjust?.blur ?? 0) : null) ?? DEFAULT_BLUR_LEVEL,
  );
  const shownLevel = bg.type === "photo" ? blurLevelOf(bg.kind.adjust?.blur ?? 0) : blurLevel;

  const choosePhoto = (src: ImageSource) => setBackground(photoBackground(src, blurOf(blurLevel)));
  const chooseBlur = (level: BlurLevel) => {
    setBlurLevel(level);
    // An existing photo background keeps its photo; only the blur changes.
    if (bg.type === "photo") setBackground(withBlur(bg.kind, blurOf(level)));
  };
  const fromGallery = async () => {
    const [picked] = await importAssets(sources, 1);
    if (picked) choosePhoto(picked);
  };

  return (
    <div className="bg-controls">
      <div className="bg-tabs" role="tablist" aria-label="Background kind">
        {TABS.map((t) => (
          <button
            key={t.tab}
            type="button"
            role="tab"
            id={`bg-tab-${t.tab}`}
            aria-selected={t.tab === tab}
            aria-controls="bg-tab-panel"
            className={t.tab === tab ? "bg-tab selected" : "bg-tab"}
            onClick={() => setTab(t.tab)}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="bg-panel" id="bg-tab-panel" role="tabpanel" aria-labelledby={`bg-tab-${tab}`}>
        {tab === "color" && (
          <div className="bg-row" role="radiogroup" aria-labelledby="bg-tab-color">
            {COLOR_PRESETS.map((c) => {
              const on = isCurrentColor(bg, c.color);
              return (
                <button
                  key={c.label}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  aria-label={c.label}
                  title={c.label}
                  className={on ? "bg-swatch selected" : "bg-swatch"}
                  style={{ background: rgbaCss(c.color) }}
                  onClick={() => setSolidBackground(c.color)}
                />
              );
            })}
          </div>
        )}

        {tab === "gradient" && (
          <FillRow presets={GRADIENT_PRESETS} labelledBy="bg-tab-gradient" isOn={(f) => isCurrentFill(bg, f.fill)} />
        )}

        {tab === "photo" && (
          <>
            <div className="bg-row" role="radiogroup" aria-labelledby="bg-tab-photo">
              <button type="button" className="bg-tile bg-gallery" onClick={() => void fromGallery()}>
                <Icon name="photos" />
                <span className="bg-tile-label">Gallery</span>
              </button>
              <PhotoTiles
                photos={canvasPhotos(project)}
                sources={sources}
                isOn={(src) => isCurrentPhoto(bg, src)}
                onPick={choosePhoto}
              />
            </div>
            <div className="bg-row bg-blur" role="radiogroup" aria-label="Blur">
              <span className="bg-blur-label">Blur</span>
              {BLUR_PRESETS.map((b) => (
                <button
                  key={b.level}
                  type="button"
                  role="radio"
                  aria-checked={b.level === shownLevel}
                  className={b.level === shownLevel ? "bg-chip selected" : "bg-chip"}
                  onClick={() => chooseBlur(b.level)}
                >
                  {b.label}
                </button>
              ))}
            </div>
          </>
        )}

        {tab === "texture" && (
          <TextureRow isOn={(f) => isCurrentFill(bg, f.fill)} />
        )}
      </div>
    </div>
  );
}

function FillRow({
  presets,
  labelledBy,
  isOn,
}: {
  presets: readonly FillPreset[];
  labelledBy: string;
  isOn: (p: FillPreset) => boolean;
}) {
  return (
    <div className="bg-row" role="radiogroup" aria-labelledby={labelledBy}>
      <FillTiles presets={presets} isOn={isOn} />
    </div>
  );
}

function FillTiles({
  presets,
  isOn,
  thumbs,
}: {
  presets: readonly FillPreset[];
  isOn: (p: FillPreset) => boolean;
  /** Core-rendered swatch images by preset id, drawn over the CSS one. */
  thumbs?: Readonly<Record<string, string>>;
}) {
  return presets.map((p) => {
    const on = isOn(p);
    const img = thumbs?.[p.id];
    return (
      <button
        key={p.id}
        type="button"
        role="radio"
        aria-checked={on}
        aria-label={p.label}
        className={on ? "bg-tile selected" : "bg-tile"}
        onClick={() => setBackground(fillKind(p.fill))}
      >
        <span className="bg-tile-swatch" style={{ background: fillCss(p.fill) }}>
          {img && <img src={img} alt="" draggable={false} />}
        </span>
        <span className="bg-tile-label" aria-hidden="true">
          {p.short ?? p.label}
        </span>
      </button>
    );
  });
}

// ---- photo thumbnails ------------------------------------------------------------

function PhotoTiles({
  photos,
  sources,
  isOn,
  onPick,
}: {
  photos: ImageSource[];
  sources: PreviewSources;
  isOn: (src: ImageSource) => boolean;
  onPick: (src: ImageSource) => void;
}) {
  const [tick, setTick] = useState(0);
  useEffect(() => sources.addLoadListener(() => setTick((t) => t + 1)), [sources]);
  return (
    <>
      {photos.map((src, i) => {
        const on = isOn(src);
        return (
          <button
            key={src.asset}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={`Photo ${i + 1}`}
            className={on ? "bg-tile bg-photo selected" : "bg-tile bg-photo"}
            onClick={() => onPick(src)}
          >
            <PhotoThumb src={src} sources={sources} tick={tick} />
          </button>
        );
      })}
    </>
  );
}

/** `src` filling a square, drawn with draw.ts from whatever proxy the canvas has (or asks for one). */
function PhotoThumb({ src, sources, tick }: { src: ImageSource; sources: PreviewSources; tick: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const layer = useMemo(
    () =>
      newImageLayer(
        src,
        { x: 0, y: 0, w: PHOTO_THUMB_PX, h: PHOTO_THUMB_PX },
        coverCrop(src.width, src.height, PHOTO_THUMB_PX, PHOTO_THUMB_PX),
      ),
    [src],
  );
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const px = Math.round(PHOTO_THUMB_PX * (window.devicePixelRatio || 1));
    if (canvas.width !== px || canvas.height !== px) canvas.width = canvas.height = px;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, px, px);
    const m = thumbMatrix({ x: 0, y: 0, w: PHOTO_THUMB_PX, h: PHOTO_THUMB_PX }, px);
    drawLayer(ctx, layer, sources.forScale(m[0]), m);
  }, [layer, sources, tick]);
  return <canvas ref={ref} className="bg-tile-swatch" aria-hidden="true" />;
}

// ---- texture thumbnails ----------------------------------------------------------

/** The Texture tab: paper, then grain, their swatches the core's renders once they land. */
function TextureRow({ isOn }: { isOn: (p: FillPreset) => boolean }) {
  const thumbs = useTextureThumbs();
  const groups = [
    { label: "Paper", presets: TEXTURE_PRESETS.filter((p) => p.fill.type === "paper") },
    { label: "Grain", presets: TEXTURE_PRESETS.filter((p) => p.fill.type === "grain") },
  ];
  return (
    <div className="bg-row" role="radiogroup" aria-labelledby="bg-tab-texture">
      {groups.map((g) => (
        <div key={g.label} className="bg-group">
          <span className="bg-group-label">{g.label}</span>
          <FillTiles presets={g.presets} isOn={isOn} thumbs={thumbs} />
        </div>
      ))}
    </div>
  );
}

/** Texture swatch images rendered so far this session, by preset id. */
const textureThumbs: Record<string, string> = {};

/**
 * The texture swatches' core renders, asked for one at a time while the
 * Texture tab shows, each kept for the session. A failure is logged and the
 * swatch keeps its base colour: it is only a preview of a choice.
 */
function useTextureThumbs(): Readonly<Record<string, string>> {
  const [thumbs, setThumbs] = useState<Readonly<Record<string, string>>>(() => ({ ...textureThumbs }));
  useEffect(() => {
    let live = true;
    void (async () => {
      for (const preset of TEXTURE_PRESETS) {
        if (!live) return;
        if (textureThumbs[preset.id]) continue;
        try {
          const path = await renderLayerPreview(textureThumbLayer(preset), 1);
          textureThumbs[preset.id] = convertFileSrc(path);
        } catch (e) {
          reportError("Background texture preview", e);
          continue;
        }
        if (live) setThumbs({ ...textureThumbs });
      }
    })();
    return () => {
      live = false;
    };
  }, []);
  return thumbs;
}
