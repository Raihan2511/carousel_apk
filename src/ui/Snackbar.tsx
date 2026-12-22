// One-line message at the bottom with an optional action ("Undo"). Hides
// itself after `durationMs`; a new message restarts the timer (to restart it
// for the same text again, give the Snackbar a new `key`). The parent owns
// the message: `onDismiss` is where it clears it.

import { useEffect, useRef } from "react";

import "./ui.css";

export const SNACKBAR_MS = 4000;

export interface SnackbarProps {
  /** Null: nothing shown. */
  message: string | null;
  actionLabel?: string;
  onAction?(): void;
  onDismiss(): void;
  durationMs?: number;
}

export function Snackbar({ message, actionLabel, onAction, onDismiss, durationMs = SNACKBAR_MS }: SnackbarProps) {
  // The latest `onDismiss`, so a parent re-render does not restart the timer.
  const dismiss = useRef(onDismiss);
  useEffect(() => {
    dismiss.current = onDismiss;
  });
  useEffect(() => {
    if (message === null) return;
    const id = setTimeout(() => dismiss.current(), durationMs);
    return () => clearTimeout(id);
  }, [message, durationMs]);

  if (message === null) return null;

  return (
    <div className="snackbar" role="status" aria-live="polite">
      <span className="snackbar-message">{message}</span>
      {actionLabel && onAction && (
        <button type="button" className="snackbar-action" onClick={onAction}>
          {actionLabel}
        </button>
      )}
    </div>
  );
}
