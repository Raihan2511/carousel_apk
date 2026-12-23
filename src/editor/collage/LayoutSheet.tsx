// The Layout sheet (lane D1): collage templates drawn from `listLayouts`;
// pick N photos (`importAssets`), lay them in the cells (`layoutCells`,
// `newImageLayer` with `coverCrop`) and add them as one step (`addCollage`).
// Mounted once by EditorScreen; open while `useEditor().sheet?.kind` is
// "layout" (toolbar "Layout").
//
// The options row (corners, spacing) comes first, so each diagram shows the
// collage as it will come out: cells from the core at the chosen spacing,
// masked with the chosen corners, seams dashed. A template starts on the
// slide on screen; one that would run past the last slide is disabled with
// a hint. A pick that brings no photos back leaves the sheet open.
// The options last while the editor is open.

import { useMemo, useRef, useState } from "react";

import { listLayouts } from "../../core/geometry";
import type { LayoutInfo } from "../../core/types";
import { Sheet } from "../../ui/Sheet";
import { addCollage, importAssets } from "../actions";
import { slideSize } from "../layerOps";
import type { PreviewSources } from "../previewSources";
import { useEditor } from "../store";
import { useView } from "../view";
import {
  buildCollage,
  type CollageOptions,
  collageStartSlide,
  CORNERS,
  DEFAULT_COLLAGE_OPTIONS,
  layoutDiagram,
  type LayoutDiagram,
  layoutFits,
  needsSlidesHint,
  slideSpanLabel,
  SPACINGS,
} from "./collageOps";
import "./LayoutSheet.css";

export interface LayoutSheetProps {
  /** For `importAssets`, which registers the picked photos with it. */
  sources: PreviewSources;
}

export function LayoutSheet({ sources }: LayoutSheetProps) {
  const open = useEditor((s) => s.sheet?.kind === "layout");
  const closeSheet = useEditor((s) => s.closeSheet);
  const aspect = useEditor((s) => s.project?.aspect ?? null);
  const slideCount = useEditor((s) => s.project?.slideCount ?? 0);
  const busy = useEditor((s) => s.busy !== null);
  const currentSlide = useView((s) => s.currentSlide);
  const [options, setOptions] = useState<CollageOptions>(DEFAULT_COLLAGE_OPTIONS);
  // A pick in flight: a second tap must not open a second picker.
  const picking = useRef(false);

  const visible = open && aspect !== null;
  const start = collageStartSlide(slideCount, currentSlide);
  // Drawn again when the sheet opens or the aspect or the options change, not on every edit.
  const diagrams = useMemo(() => {
    const project = useEditor.getState().project;
    if (!visible || !project) return [];
    // The slide size follows the aspect alone.
    const [sw, sh] = slideSize(project);
    return listLayouts().map((layout) => ({
      layout,
      diagram: layoutDiagram(project.aspect, sw, sh, layout, options),
    }));
  }, [visible, aspect, options]);

  const pick = async (layout: LayoutInfo) => {
    if (picking.current) return;
    picking.current = true;
    try {
      const photos = await importAssets(sources, layout.cells.length);
      const project = useEditor.getState().project;
      if (photos.length === 0 || !project) return;
      const layers = buildCollage(project, layout, start, photos, options);
      if (layers.length === 0) return;
      addCollage(layers);
      closeSheet();
    } finally {
      picking.current = false;
    }
  };

  return (
    <Sheet open={visible} onClose={closeSheet} title="Layout" className="layout-sheet">
      <div className="layout-options">
        <div className="layout-option-group" role="radiogroup" aria-label="Corners">
          <span className="layout-option-label" aria-hidden="true">
            Corners
          </span>
          {CORNERS.map((c) => (
            <button
              key={c.corners}
              type="button"
              role="radio"
              aria-checked={c.corners === options.corners}
              className={c.corners === options.corners ? "layout-chip selected" : "layout-chip"}
              onClick={() => setOptions((o) => ({ ...o, corners: c.corners }))}
            >
              {c.label}
            </button>
          ))}
        </div>
        <div className="layout-option-group" role="radiogroup" aria-label="Spacing">
          <span className="layout-option-label" aria-hidden="true">
            Spacing
          </span>
          {SPACINGS.map((s) => (
            <button
              key={s.spacing}
              type="button"
              role="radio"
              aria-checked={s.spacing === options.spacing}
              aria-label={`Spacing ${s.label.toLowerCase()}`}
              className={s.spacing === options.spacing ? "layout-chip selected" : "layout-chip"}
              onClick={() => setOptions((o) => ({ ...o, spacing: s.spacing }))}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>

      {diagrams.length > 0 && (
        <ul className="layout-grid" aria-label="Layouts">
          {diagrams.map(({ layout: l, diagram }) => {
            const fits = layoutFits(l, slideCount, start);
            return (
              <li key={l.id} className={l.slides > 1 ? "layout-cell wide" : "layout-cell"}>
                <button
                  type="button"
                  className="layout-tile"
                  disabled={!fits || busy}
                  aria-label={`${l.label}, ${l.cells.length} photos, ${slideSpanLabel(l.slides)}`}
                  aria-describedby={fits ? undefined : `layout-hint-${l.id}`}
                  onClick={() => void pick(l)}
                >
                  <Diagram diagram={diagram} />
                  <span className="layout-tile-label">{l.label}</span>
                  {fits ? (
                    <span className="layout-tile-span">{slideSpanLabel(l.slides)}</span>
                  ) : (
                    <span className="layout-tile-span layout-tile-hint" id={`layout-hint-${l.id}`}>
                      {needsSlidesHint(l.slides)}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Sheet>
  );
}

function Diagram({ diagram: d }: { diagram: LayoutDiagram }) {
  return (
    <svg
      className="layout-diagram"
      viewBox={`0 0 ${d.width} ${d.height}`}
      style={{ aspectRatio: `${d.width} / ${d.height}` }}
      aria-hidden="true"
    >
      <rect className="layout-diagram-slide" x={0} y={0} width={d.width} height={d.height} />
      {d.cells.map((path, i) => (
        <path key={i} className="layout-diagram-cell" d={path} />
      ))}
      {d.seams.map((x) => (
        <line key={x} className="layout-diagram-seam" x1={x} y1={0} x2={x} y2={d.height} />
      ))}
    </svg>
  );
}
