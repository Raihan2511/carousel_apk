// Crop mode's bar (lane D2), shown by EditorScreen in place of the toolbar
// while `useEditor().mode` is "crop": Cancel (also Android back) leaves and
// drops the draft, Reset fills the frame from the middle of the photo
// (`coverCropOf`), Done records the draft as one step "Crop photo". The
// canvas side (drag pans, pinch zooms, the photo ghosted outside its frame,
// double tap to enter) is D2's, in Canvas.tsx and cropGestures.ts.

import { useEffect } from "react";

import { pushBackHandler } from "../../app/nav";
import { IconButton } from "../../ui/IconButton";
import { coverCropOf } from "../layerOps";
import { useEditor } from "../store";

export interface CropBarProps {
  disabled?: boolean;
}

const state = () => useEditor.getState();

function cancel() {
  state().setMode("edit");
}

function reset() {
  const { project, crop, setCropDraft } = state();
  const layer = project?.layers.find((l) => l.id === crop?.layerId);
  const cover = layer ? coverCropOf(layer) : null;
  if (cover) setCropDraft(cover);
}

function done() {
  state().commitCrop();
}

export function CropBar({ disabled = false }: CropBarProps) {
  const cropping = useEditor((s) => s.crop !== null);
  useEffect(() => {
    if (!cropping) return;
    return pushBackHandler(() => {
      cancel();
      return true;
    });
  }, [cropping]);
  if (!cropping) return null;
  return (
    <nav className="editor-toolbar crop-bar" aria-label="Crop photo">
      <IconButton icon="close" label="Cancel" showLabel disabled={disabled} onClick={cancel} />
      <IconButton icon="reset" label="Reset" showLabel disabled={disabled} onClick={reset} />
      <IconButton icon="check" label="Done" showLabel tone="accent" disabled={disabled} onClick={done} />
    </nav>
  );
}
