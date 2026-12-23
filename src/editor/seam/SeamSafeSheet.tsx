// The export gate: "N texts sit on a cut", Fix all / Export anyway (lane
// L2). Mounted once by EditorScreen; opened by `exportWithSeamCheck`.

import type { LayerCuts } from "../../core/types";
import { Sheet } from "../../ui/Sheet";
import { useEditor } from "../store";
import { closeSeamSafeSheet, exportAnyway, fixAllAndExport, useSeamIssues, useSeamSafeSheet } from "./seamSafe";
import "./seam.css";

const texts = (n: number) => (n === 1 ? "1 text" : `${n} texts`);
const them = (n: number) => (n === 1 ? "it" : "them");

function title(n: number): string {
  return n === 0 ? "No text on a cut" : `${texts(n)} ${n === 1 ? "sits" : "sit"} on a cut`;
}

/** What happens to the text, and what Fix all can do about it. */
function explain(issues: readonly LayerCuts[]): string {
  const n = issues.length;
  if (n === 0) return "Everything is clear now.";
  const fixable = issues.filter((i) => i.fix !== null).length;
  const parts = [`Part of ${them(n)} will land on the next slide or outside the picture.`];
  if (fixable > 0) parts.push(`Fix all moves ${them(fixable)} just inside a slide.`);
  if (fixable < n) parts.push(`${texts(n - fixable)} cannot be moved (locked, or bigger than a slide).`);
  return parts.join(" ");
}

export function SeamSafeSheet() {
  const open = useSeamSafeSheet((s) => s.open);
  const busy = useEditor((s) => s.busy !== null);
  const issues = useSeamIssues();
  if (!open) return null;

  const fixable = issues.some((i) => i.fix !== null);
  return (
    <Sheet open onClose={closeSeamSafeSheet} title={title(issues.length)} className="seam-sheet">
      <p className="seam-sheet-text">{explain(issues)}</p>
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
