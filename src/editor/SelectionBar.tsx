// Shown in place of the toolbar while a layer is selected, built from one
// config array like the toolbar's (plan B8): edit text, fix seam, duplicate,
// delete, lock/unlock and deselect, at most six at a time. Moving a layer up
// or down the stack lives in the Layers sheet.

import { useShallow } from "zustand/react/shallow";

import type { Layer, LayerCuts } from "../core/types";
import { IconButton } from "../ui/IconButton";
import type { IconName } from "../ui/icons";
import { deleteSelected, duplicateSelected } from "./actions";
import { toggleLockSelected } from "./layers/layersTool";
import { moveSelectedOffSeam, useSeamIssues } from "./seam/seamSafe";
import { useEditor } from "./store";
import { editSelectedText } from "./text/textTool";

/** What an action may look at besides the layer. */
export interface SelectionContext {
  /** Seam Safe issues of the open project (`useSeamIssues`). */
  seamIssues: readonly LayerCuts[];
}

export interface SelectionAction {
  id: "editText" | "fixSeam" | "duplicate" | "delete" | "lock" | "deselect";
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

export const SELECTION_ACTIONS: readonly SelectionAction[] = [
  {
    id: "editText",
    icon: "text",
    label: () => "Edit text",
    visible: (l) => l.kind.type === "text" && !l.locked,
    run: () => editSelectedText(),
  },
  {
    id: "fixSeam",
    icon: "warning",
    label: () => "Fix seam",
    visible: (l, ctx) => ctx.seamIssues.some((i) => i.layerId === l.id && i.fix !== null),
    run: () => moveSelectedOffSeam(),
  },
  { id: "duplicate", icon: "duplicate", label: () => "Duplicate", visible: always, run: () => duplicateSelected() },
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
