// The slide size on Templates and Photo dump: 3:4, 4:5 or 1:1 in one row.

import type { Aspect } from "../core/types";
import { ASPECT_OPTIONS, cssAspect } from "../projects/aspects";

export interface AspectChoiceProps {
  value: Aspect;
  onChange(aspect: Aspect): void;
  disabled: boolean;
}

export function AspectChoice({ value, onChange, disabled }: AspectChoiceProps) {
  return (
    <div className="size-choice" role="radiogroup" aria-label="Slide size">
      {ASPECT_OPTIONS.map((o) => (
        <button
          key={o.aspect}
          type="button"
          role="radio"
          aria-checked={o.aspect === value}
          aria-label={`${o.label}, ${o.hint}`}
          className={o.aspect === value ? "size-option selected" : "size-option"}
          disabled={disabled}
          onClick={() => onChange(o.aspect)}
        >
          <span className="size-shape" style={{ aspectRatio: cssAspect(o.aspect) }} />
          {o.label}
        </button>
      ))}
    </div>
  );
}
