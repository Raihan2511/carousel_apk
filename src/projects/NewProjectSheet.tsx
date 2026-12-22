// New carousel: slide size (3:4 by default) and slide count (2–20, 3 by
// default), then Create opens it in the editor.

import { useState } from "react";

import { type Aspect, MAX_SLIDES, MIN_SLIDES } from "../core/types";
import type { PreviewSources } from "../editor/previewSources";
import { useEditor } from "../editor/store";
import { Icon } from "../ui/icons";
import { Sheet } from "../ui/Sheet";
import { ASPECT_OPTIONS, cssAspect, DEFAULT_ASPECT, DEFAULT_SLIDE_COUNT } from "./aspects";
import { createFromList } from "./projects";

export interface NewProjectSheetProps {
  open: boolean;
  onClose(): void;
  sources: PreviewSources;
}

export function NewProjectSheet({ open, onClose, sources }: NewProjectSheetProps) {
  const [aspect, setAspect] = useState<Aspect>(DEFAULT_ASPECT);
  const [count, setCount] = useState(DEFAULT_SLIDE_COUNT);
  const busy = useEditor((s) => s.busy !== null);

  const create = () => {
    onClose();
    void createFromList(aspect, count, sources);
  };

  return (
    <Sheet open={open} onClose={onClose} title="New carousel" className="new-sheet">
      <div className="field-label" id="new-size">
        Size
      </div>
      <div className="aspect-options" role="radiogroup" aria-labelledby="new-size">
        {ASPECT_OPTIONS.map((o) => (
          <button
            key={o.aspect}
            type="button"
            role="radio"
            aria-checked={o.aspect === aspect}
            className={o.aspect === aspect ? "aspect-option selected" : "aspect-option"}
            onClick={() => setAspect(o.aspect)}
          >
            <span className="aspect-preview-box">
              <span className="aspect-preview" style={{ aspectRatio: cssAspect(o.aspect) }} />
            </span>
            <span className="aspect-label">{o.label}</span>
            <span className="aspect-hint">{o.hint}</span>
          </button>
        ))}
      </div>

      <div className="field-label" id="new-count">
        Slides
      </div>
      <div className="stepper" role="group" aria-labelledby="new-count">
        <button
          type="button"
          className="stepper-btn"
          aria-label="Fewer slides"
          disabled={count <= MIN_SLIDES}
          onClick={() => setCount((n) => Math.max(MIN_SLIDES, n - 1))}
        >
          <Icon name="minus" />
        </button>
        <output className="stepper-value" aria-live="polite">
          {count}
        </output>
        <button
          type="button"
          className="stepper-btn"
          aria-label="More slides"
          disabled={count >= MAX_SLIDES}
          onClick={() => setCount((n) => Math.min(MAX_SLIDES, n + 1))}
        >
          <Icon name="plus" />
        </button>
      </div>

      <button type="button" className="btn btn-primary btn-block" disabled={busy} onClick={create}>
        Create
      </button>
    </Sheet>
  );
}
