// The editor's bottom toolbar, built from one config array. A tool that is
// not built yet stays in the config with `ready: false` and is not shown.
// There are more tools than fit across a 360 px phone: they scroll sideways,
// and the `pinned` ones (Export) stay at the end, always in reach.

import { navigate } from "../app/nav";
import { IconButton } from "../ui/IconButton";
import type { IconName } from "../ui/icons";
import { importPhotos } from "./actions";
import { openLayersSheet } from "./layers/layersTool";
import type { PreviewSources } from "./previewSources";
import { exportWithSeamCheck } from "./seam/seamSafe";
import { type ToolSheet, useEditor } from "./store";
import { addTextAndEdit } from "./text/textTool";
import { useView } from "./view";

export interface ToolbarItem {
  id: "photos" | "layout" | "text" | "stickers" | "background" | "layers" | "preview" | "export";
  icon: IconName;
  label: string;
  /** False: coming soon, not shown. */
  ready: boolean;
  tone?: "default" | "accent";
  /** Stays at the end of the bar, outside the part that scrolls. */
  pinned?: boolean;
  run(sources: PreviewSources): void;
}

const openSheet = (kind: ToolSheet) => useEditor.getState().openSheet(kind);

export const TOOLBAR: readonly ToolbarItem[] = [
  {
    id: "photos",
    icon: "photos",
    label: "Photos",
    ready: true,
    // From the slide on screen, wrapping round to the first.
    run: (sources) => void importPhotos(sources, useView.getState().currentSlide),
  },
  { id: "layout", icon: "layout", label: "Layout", ready: true, run: () => openSheet("layout") },
  { id: "text", icon: "text", label: "Text", ready: true, run: () => addTextAndEdit() },
  { id: "stickers", icon: "sticker", label: "Stickers", ready: true, run: () => openSheet("stickers") },
  { id: "background", icon: "background", label: "Background", ready: true, run: () => openSheet("background") },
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
  {
    id: "export",
    icon: "export",
    label: "Export",
    ready: true,
    tone: "accent",
    pinned: true,
    run: () => void exportWithSeamCheck(),
  },
];

export interface ToolbarProps {
  sources: PreviewSources;
  disabled?: boolean;
}

export function Toolbar({ sources, disabled = false }: ToolbarProps) {
  const button = (t: ToolbarItem) => (
    <IconButton
      key={t.id}
      icon={t.icon}
      label={t.label}
      showLabel
      tone={t.tone}
      disabled={disabled}
      onClick={() => t.run(sources)}
    />
  );
  const ready = TOOLBAR.filter((t) => t.ready);
  return (
    <nav className="editor-toolbar editor-tools" aria-label="Tools">
      <div className="editor-tools-scroll">{ready.filter((t) => !t.pinned).map(button)}</div>
      {ready.filter((t) => t.pinned).map(button)}
    </nav>
  );
}
