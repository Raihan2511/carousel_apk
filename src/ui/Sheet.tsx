// Bottom sheet: slides up over a backdrop. Closes on a tap on the backdrop,
// on a drag down of its grip or header (further than a quarter of its height,
// or a quick flick), or when the parent sets `open` to false.

import { useDrag } from "@use-gesture/react";
import { type ReactNode, useRef, useState } from "react";

import "./ui.css";

/** A downward flick faster than this (px/ms) closes the sheet however short. */
const FLICK_VELOCITY = 0.5;

export interface SheetProps {
  open: boolean;
  onClose(): void;
  title?: ReactNode;
  children?: ReactNode;
  className?: string;
}

export function Sheet({ open, onClose, title, children, className }: SheetProps) {
  const sheetRef = useRef<HTMLDivElement>(null);
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);

  const bind = useDrag(
    ({ last, movement: [, my], velocity: [, vy], direction: [, dy] }) => {
      const y = Math.max(0, my);
      if (!last) {
        setDragging(true);
        setDragY(y);
        return;
      }
      setDragging(false);
      setDragY(0);
      const height = sheetRef.current?.offsetHeight ?? 0;
      if (y > height / 4 || (vy > FLICK_VELOCITY && dy > 0)) onClose();
    },
    { axis: "y", filterTaps: true },
  );

  if (!open) return null;

  return (
    <>
      <div className="sheet-backdrop" onClick={onClose} />
      <div
        ref={sheetRef}
        className={["sheet", dragging && "dragging", className].filter(Boolean).join(" ")}
        role="dialog"
        aria-modal="true"
        style={dragY ? { transform: `translateY(${dragY}px)` } : undefined}
      >
        <div className="sheet-grip" {...bind()} />
        {title && (
          <div className="sheet-header" {...bind()}>
            {title}
          </div>
        )}
        <div className="sheet-body">{children}</div>
      </div>
    </>
  );
}
