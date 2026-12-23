// Bottom sheet: slides up over a backdrop. Closes on a tap on the backdrop,
// on a drag down of its grip or header (further than a quarter of its height,
// or a quick flick), on Android back (plan B9), or when the parent sets
// `open` to false.
//
// A backdrop tap is a press and a click both on the backdrop. A touch tap that
// opens the sheet from its pointerup (the canvas's double tap) is followed by
// the browser's click for that same tap, hit-tested after the backdrop has
// appeared under the finger: that click must not close the sheet again.

import { useDrag } from "@use-gesture/react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { pushBackHandler } from "../app/nav";
import "./ui.css";

/** A downward flick faster than this (px/ms) closes the sheet however short. */
const FLICK_VELOCITY = 0.5;

export interface SheetProps {
  open: boolean;
  onClose(): void;
  title?: ReactNode;
  children?: ReactNode;
  className?: string;
  /** "clear": the backdrop still takes taps outside the sheet but leaves what is behind it undimmed. */
  backdrop?: "dim" | "clear";
}

export function Sheet({ open, onClose, title, children, className, backdrop = "dim" }: SheetProps) {
  const sheetRef = useRef<HTMLDivElement>(null);
  /** A press began on the backdrop: only then is its click a tap on it. */
  const backdropPressed = useRef(false);
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);
  // The latest `onClose`, so the back handler stays registered (and newest)
  // for as long as the sheet is open, however often the parent re-renders.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  useEffect(() => {
    if (!open) return;
    // A press on an earlier backdrop that never became a click is not this one's.
    backdropPressed.current = false;
    return pushBackHandler(() => {
      onCloseRef.current();
      return true;
    });
  }, [open]);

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
      <div
        className={backdrop === "clear" ? "sheet-backdrop clear" : "sheet-backdrop"}
        onPointerDown={() => {
          backdropPressed.current = true;
        }}
        onClick={() => {
          const pressed = backdropPressed.current;
          backdropPressed.current = false;
          if (pressed) onClose();
        }}
      />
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
