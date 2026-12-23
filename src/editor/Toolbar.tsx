// The editor's bottom toolbar, built from one config array. A tool that is
// not built yet stays in the config with `ready: false` and is not shown.

import { navigate } from "../app/nav";
import { IconButton } from "../ui/IconButton";
import type { IconName } from "../ui/icons";
import { importPhotos } from "./actions";
import { openLayersSheet } from "./layers/layersTool";
import type { PreviewSources } from "./previewSources";
import { exportWithSeamCheck } from "./seam/seamSafe";
import { useEditor } from "./store";
import { addTextAndEdit } from "./text/textTool";
import { useView } from "./view";

export interface ToolbarItem {
  id: "photos" | "text" | "layers" | "preview" | "export";
  icon: IconName;
  label: string;
  /** False: coming soon, not shown. */
  ready: boolean;
  tone?: "default" | "accent";
  run(sources: PreviewSources): void;
}

export const TOOLBAR: readonly ToolbarItem[] = [
  {
    id: "photos",
    icon: "photos",
    label: "Photos",
    ready: true,
    // From the slide on screen, wrapping round to the first.
    run: (sources) => void importPhotos(sources, useView.getState().currentSlide),
  },
  { id: "text", icon: "text", label: "Text", ready: true, run: () => addTextAndEdit() },
  { id: "layers", icon: "layers", label: "Layers", ready: true, run: () => openLayersSheet() },
  {
    id: "preview",
    icon: "preview",
    label: "Preview",
    ready: true,
    run: () => {
      const projectId = useEditor.getState().project?.id;
      if (projectId) void navigate({ name: "preview", projectId });
    },
  },
  { id: "export", icon: "export", label: "Export", ready: true, tone: "accent", run: () => void exportWithSeamCheck() },
];

export interface ToolbarProps {
  sources: PreviewSources;
  disabled?: boolean;
}

export function Toolbar({ sources, disabled = false }: ToolbarProps) {
  return (
    <nav className="editor-toolbar" aria-label="Tools">
      {TOOLBAR.filter((t) => t.ready).map((t) => (
        <IconButton
          key={t.id}
          icon={t.icon}
          label={t.label}
          showLabel
          tone={t.tone}
          disabled={disabled}
          onClick={() => t.run(sources)}
        />
      ))}
    </nav>
  );
}
