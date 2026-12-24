// Shown in place of the toolbar while a layer is selected, built from one
// config array like the toolbar's (plan B8), at most six at a time:
// - a photo: crop, style, duplicate, delete, lock/unlock, deselect;
// - a text: edit text, fix seam, then the same four;
// - a sticker: sticker (recolour), then the same four;
// - the background (a `bg-` layer, or any fill): background, delete,
//   lock/unlock, deselect (no duplicate: a second canvas-wide layer).
// Moving a layer up or down the stack lives in the Layers sheet.

import { useShallow } from "zustand/react/shallow";

import type { Layer, SeamIssue } from "../core/types";
import { IconButton } from "../ui/IconButton";
import type { IconName } from "../ui/icons";
import { deleteSelected, duplicateSelected } from "./actions";
import { isBackgroundLayer } from "./layerOps";
import { toggleLockSelected } from "./layers/layersTool";
import { moveSelectedOffSeam, useSeamIssues } from "./seam/seamSafe";
import { useEditor } from "./store";
import { editSelectedText } from "./text/textTool";

/** What an action may look at besides the layer. */
export interface SelectionContext {
  /** Seam Safe issues of the open project (`useSeamIssues`). */
  seamIssues: readonly SeamIssue[];
}

export interface SelectionAction {
  id:
    | "editText"
    | "crop"
    | "style"
    | "sticker"
    | "background"
    | "fixSeam"
    | "duplicate"
    | "delete"
    | "lock"
    | "deselect";
  icon: IconName;
  label(l: Layer): string;
  visible(l: Layer, ctx: SelectionContext): boolean;
  /** Shown but not usable (e.g. Delete on a locked layer). */
  disabled?(l: Layer, ctx: SelectionContext): boolean;
  tone?: "default" | "danger";
  /** `l` is the selected layer. */
  run(l: Layer): void;
}

const always = () => true;

/** A photo that is not the background, and can be changed. */
const isEditablePhoto = (l: Layer) => l.kind.type === "image" && !l.locked && !isBackgroundLayer(l);
const isBackground = (l: Layer) => isBackgroundLayer(l) || l.kind.type === "fill";

export const SELECTION_ACTIONS: readonly SelectionAction[] = [
  {
    id: "editText",
    icon: "text",
    label: () => "Edit text",
    visible: (l) => l.kind.type === "text" && !l.locked,
    run: () => editSelectedText(),
  },
  {
    id: "crop",
    icon: "crop",
    label: () => "Crop",
    visible: isEditablePhoto,
    run: (l) => useEditor.getState().setMode("crop", l.id),
  },
  {
    id: "style",
    icon: "palette",
    label: () => "Style",
    visible: isEditablePhoto,
    run: (l) => useEditor.getState().openSheet("style", l.id),
  },
  {
    id: "sticker",
    icon: "sticker",
    label: () => "Sticker",
    visible: (l) => l.kind.type === "sticker" && !l.locked,
    run: (l) => useEditor.getState().openSheet("stickers", l.id),
  },
  {
    id: "background",
    icon: "background",
    label: () => "Background",
    // Locked too: the background is locked from the start.
    visible: isBackground,
    run: (l) => useEditor.getState().openSheet("background", l.id),
  },
  {
    id: "fixSeam",
    icon: "warning",
    label: () => "Fix seam",
    visible: (l, ctx) => ctx.seamIssues.some((i) => i.layerId === l.id && i.fix !== null),
    run: () => moveSelectedOffSeam(),
  },
  {
    id: "duplicate",
    icon: "duplicate",
    label: () => "Duplicate",
    visible: (l) => !isBackground(l),
    run: () => duplicateSelected(),
  },
  {
    id: "delete",
    icon: "trash",
    label: () => "Delete",
    tone: "danger",
    visible: always,
    disabled: (l) => l.locked,
    run: () => deleteSelected(),
  },
  {
    id: "lock",
    icon: "lock",
    label: (l) => (l.locked ? "Unlock" : "Lock"),
    visible: always,
    run: () => toggleLockSelected(),
  },
  {
    id: "deselect",
    icon: "close",
    label: () => "Deselect",
    visible: always,
    run: () => useEditor.getState().select(null),
  },
];

export interface SelectionBarProps {
  disabled?: boolean;
}

function selectedLayer(): Layer | null {
  const { project, selectedId } = useEditor.getState();
  return project?.layers.find((l) => l.id === selectedId) ?? null;
}

export function SelectionBar({ disabled = false }: SelectionBarProps) {
  // Only what the buttons depend on, not the layer: its transform changes on
  // every frame of a drag. The layer itself is read when rendering and running.
  const key = useEditor(
    useShallow((s) => {
      const l = s.project?.layers.find((x) => x.id === s.selectedId);
      // The id also tells a background (`bg-`) apart.
      return l ? [l.id, l.kind.type, l.locked] : [];
    }),
  );
  const seamIssues = useSeamIssues();
  const layer = key.length > 0 ? selectedLayer() : null;
  if (!layer) return null;
  const ctx: SelectionContext = { seamIssues };
  return (
    <nav className="editor-toolbar selection-bar" aria-label="Selected layer">
      {SELECTION_ACTIONS.filter((a) => a.visible(layer, ctx)).map((a) => (
        <IconButton
          key={a.id}
          icon={a.icon}
          label={a.label(layer)}
          showLabel
          tone={a.tone}
          disabled={disabled || (a.disabled?.(layer, ctx) ?? false)}
          onClick={() => {
            const l = selectedLayer();
            if (l) a.run(l);
          }}
        />
      ))}
    </nav>
  );
}
