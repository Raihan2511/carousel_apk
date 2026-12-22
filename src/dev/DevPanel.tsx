// Developer overlay (dev mode only), on top of any screen: the P0-3/5/6/7
// numbers of the Phase 0 test screen, and its Stress and + Text buttons.
// Collapses to the fps line so it does not cover the canvas.

import { useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import * as editing from "../editor/actions";
import { FpsMeter } from "./FpsMeter";
import type { PreviewSources } from "../editor/previewSources";
import { useEditor } from "../editor/store";
import { setDevMode } from "./devMode";

const mb = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

function Stats({ sources }: { sources: PreviewSources }) {
  // Not the project itself: that changes every frame of a drag.
  const s = useEditor(
    useShallow((st) => ({
      layerCount: st.project?.layers.length ?? 0,
      lastSaveMs: st.lastSaveMs,
      device: st.device,
      exportResult: st.exportResult,
      galleryUris: st.galleryUris,
      importLog: st.importLog,
      importBatchMs: st.importBatchMs,
    })),
  );
  // Preview memory is outside React state; refresh it a few times a second.
  const [, tick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(id);
  }, []);
  const decode = s.importLog.map((a) => a.decodeMs).sort((a, b) => a - b);
  const median = decode.length ? decode[Math.floor(decode.length / 2)] : 0;
  const r = s.exportResult;
  return (
    <section className="dev-stats">
      <div>
        Layers {s.layerCount} · preview {mb(sources.usedBytes)} (peak {mb(sources.peakBytes)}) /{" "}
        {mb(sources.budgetBytes)}
        {s.lastSaveMs !== null && <> · last save {s.lastSaveMs} ms</>}
      </div>
      {s.device && (
        <div>
          {s.device.model} · {s.device.platform} {s.device.osVersion} · {s.device.totalRamMb} MB RAM
        </div>
      )}
      {r && (
        <div>
          <b>Export</b> {r.files.length} slides in {r.totalMs} ms · per slide [{r.perSlideMs.join(", ")}] ms · decode cache
          peak {mb(r.cachePeakBytes)} / {mb(r.cacheBudgetBytes)}
          {s.galleryUris && <> · saved {s.galleryUris.length} to gallery</>}
        </div>
      )}
      {s.importLog.length > 0 && (
        <details>
          <summary>
            Imported {s.importLog.length} · median decode {median} ms
            {s.importBatchMs !== null && <> · last batch {s.importBatchMs} ms</>}
          </summary>
          <ol className="dev-import-log">
            {s.importLog.map((a, i) => (
              <li key={`${a.asset}-${i}`}>
                {a.format} {a.width}×{a.height} · decode {a.decodeMs} ms · total {a.totalMs} ms
                {a.deduplicated && " · dedup"}
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}

export function DevPanel({ sources }: { sources: PreviewSources }) {
  const [open, setOpen] = useState(false);
  const busy = useEditor((s) => s.busy);
  const hasProject = useEditor((s) => s.project !== null);
  return (
    <aside className={open ? "dev-panel open" : "dev-panel"} aria-label="Developer numbers">
      <button type="button" className="dev-toggle" onClick={() => setOpen((o) => !o)}>
        <FpsMeter />
      </button>
      {open && (
        <>
          <Stats sources={sources} />
          <div className="dev-actions">
            <button type="button" disabled={!!busy || !hasProject} onClick={() => editing.stress(sources)}>
              Stress ×15
            </button>
            <button type="button" disabled={!!busy || !hasProject} onClick={() => editing.addText()}>
              + Text
            </button>
            <button type="button" onClick={() => setDevMode(false)}>
              Hide dev mode
            </button>
          </div>
        </>
      )}
    </aside>
  );
}
