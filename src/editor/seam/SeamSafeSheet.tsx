// The export gate: "N texts sit on a cut", "A face sits on a cut", Fix all / Export anyway (lane
// L2). Mounted once by EditorScreen; opened by `exportWithSeamCheck`.

import type { Project, SeamIssue } from "../../core/types";
import { Sheet } from "../../ui/Sheet";
import { useEditor } from "../store";
import { closeSeamSafeSheet, exportAnyway, fixAllAndExport, useSeamIssues, useSeamSafeSheet } from "./seamSafe";
import { explain, sheetTitle } from "./wording";
import "./seam.css";

const isPhoto = (p: Project | null) => (i: SeamIssue) =>
  p?.layers.find((l) => l.id === i.layerId)?.kind.type === "image";

export function SeamSafeSheet() {
  const open = useSeamSafeSheet((s) => s.open);
  const busy = useEditor((s) => s.busy !== null);
  const issues = useSeamIssues();
  const project = useEditor((s) => s.project);
  if (!open) return null;

  const fixable = issues.some((i) => i.fix !== null);
  const photos = issues.filter(isPhoto(project)).length;
  const counts = { texts: issues.length - photos, photos, stuck: issues.filter((i) => i.fix === null).length };
  return (
    <Sheet open onClose={closeSeamSafeSheet} title={sheetTitle(counts)} className="seam-sheet">
      <p className="seam-sheet-text">{explain(counts)}</p>
      <div className="sheet-actions">
        <button type="button" className="btn btn-quiet" onClick={closeSeamSafeSheet}>
          Cancel
        </button>
        <button type="button" className="btn" disabled={busy} onClick={() => void exportAnyway()}>
          Export anyway
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || !fixable}
          onClick={() => void fixAllAndExport()}
        >
          Fix all
        </button>
      </div>
    </Sheet>
  );
}
