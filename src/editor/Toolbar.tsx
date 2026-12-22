// The editor's bottom toolbar, built from one config array. Tools that are
// not built yet stay in the config with `ready: false` and are not shown, so
// Slice B turns one on by giving it `run` and flipping the flag.

import { exportAndShow } from "../export/actions";
import { IconButton } from "../ui/IconButton";
import type { IconName } from "../ui/icons";
import { importPhotos } from "./actions";
import type { PreviewSources } from "./previewSources";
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

const comingSoon = () => undefined;

export const TOOLBAR: readonly ToolbarItem[] = [
  {
    id: "photos",
    icon: "photos",
    label: "Photos",
    ready: true,
    // From the slide on screen, wrapping round to the first.
    run: (sources) => void importPhotos(sources, useView.getState().currentSlide),
  },
  { id: "text", icon: "text", label: "Text", ready: false, run: comingSoon },
  { id: "layers", icon: "layers", label: "Layers", ready: false, run: comingSoon },
  { id: "preview", icon: "preview", label: "Preview", ready: false, run: comingSoon },
  { id: "export", icon: "export", label: "Export", ready: true, tone: "accent", run: () => void exportAndShow() },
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
