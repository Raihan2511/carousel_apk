// Shown in place of the toolbar while a layer is selected: delete, duplicate,
// one step forward or backward in the stack, and deselect.

import { IconButton } from "../ui/IconButton";
import { deleteSelected, duplicateSelected, restackSelected } from "./actions";
import { useEditor } from "./store";

export interface SelectionBarProps {
  disabled?: boolean;
}

export function SelectionBar({ disabled = false }: SelectionBarProps) {
  // Where the selected layer sits in the stack (-1: none), not the project:
  // that changes on every frame of a drag.
  const index = useEditor((s) => s.project?.layers.findIndex((l) => l.id === s.selectedId) ?? -1);
  const count = useEditor((s) => s.project?.layers.length ?? 0);
  const select = useEditor((s) => s.select);
  if (index < 0) return null;
  return (
    <nav className="editor-toolbar selection-bar" aria-label="Selected layer">
      <IconButton icon="trash" label="Delete" showLabel tone="danger" disabled={disabled} onClick={deleteSelected} />
      <IconButton icon="duplicate" label="Duplicate" showLabel disabled={disabled} onClick={duplicateSelected} />
      <IconButton
        icon="forward"
        label="Forward"
        showLabel
        disabled={disabled || index === count - 1}
        onClick={() => restackSelected("forward")}
      />
      <IconButton
        icon="backward"
        label="Backward"
        showLabel
        disabled={disabled || index === 0}
        onClick={() => restackSelected("backward")}
      />
      <IconButton icon="close" label="Deselect" showLabel disabled={disabled} onClick={() => select(null)} />
    </nav>
  );
}
