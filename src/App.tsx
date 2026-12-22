// Phase 0 spike screen: import, a drag-and-pinch canvas, export, gallery, share,
// with the numbers P0-3/5/6/7 need shown on screen.

import { useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import * as actions from "./editor/actions";
import { startAutosave } from "./editor/autosave";
import { Canvas } from "./editor/Canvas";
import { FpsMeter } from "./editor/FpsMeter";
import { PreviewSources } from "./editor/previewSources";
import { useEditor } from "./editor/store";
import "./App.css";

const mb = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

function TopBar({ sources }: { sources: PreviewSources }) {
  const busy = useEditor((s) => s.busy);
  const hasExport = useEditor((s) => (s.exportResult?.files.length ?? 0) > 0);
  // One gallery copy per export: saving the same files again would duplicate them.
  const saved = useEditor((s) => s.galleryUris !== null);
  return (
    <header className="topbar">
      <button disabled={!!busy} onClick={() => void actions.newProject(3)}>
        New 4:5 ×3
      </button>
      <button disabled={!!busy} onClick={() => void actions.newProject(10)}>
        ×10
      </button>
      <button disabled={!!busy} onClick={() => void actions.newProject(3, "portrait3x4")}>
        New 3:4 ×3
      </button>
      <button disabled={!!busy} onClick={() => void actions.importPhotos(sources)}>
        Import photos
      </button>
      <button disabled={!!busy} onClick={() => actions.stress(sources)}>
        Stress ×15
      </button>
      <button disabled={!!busy} onClick={() => actions.addText()}>
        + Text
      </button>
      <button disabled={!!busy} onClick={() => void actions.exportNow()}>
        Export
      </button>
      <button disabled={!!busy || !hasExport || saved} onClick={() => void actions.saveToGallery()}>
        {saved ? "Saved ✓" : "Save to gallery"}
      </button>
      <button disabled={!!busy || !hasExport} onClick={() => void actions.share()}>
        Share
      </button>
    </header>
  );
}

function Banners() {
  const { banner, error, busy, patch } = useEditor(
    useShallow((s) => ({ banner: s.banner, error: s.error, busy: s.busy, patch: s.patch })),
  );
  return (
    <>
      {busy && <div className="note busy">{busy}</div>}
      {banner && (
        <div className="note banner" onClick={() => patch({ banner: null })}>
          {banner} <span className="dismiss">✕</span>
        </div>
      )}
      {error && (
        <div className="note error" onClick={() => patch({ error: null })}>
          {error} <span className="dismiss">✕</span>
        </div>
      )}
    </>
  );
}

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
    <section className="stats">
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
        <div className="export">
          <b>Export</b> {r.files.length} slides in {r.totalMs} ms · per slide [{r.perSlideMs.join(", ")}] ms · decode cache
          peak {mb(r.cachePeakBytes)} / {mb(r.cacheBudgetBytes)}
          {s.galleryUris && <> · saved {s.galleryUris.length} to gallery</>}
        </div>
      )}
      {s.importLog.length > 0 && (
        <details open>
          <summary>
            Imported {s.importLog.length} · median decode {median} ms
            {s.importBatchMs !== null && <> · last batch {s.importBatchMs} ms</>}
          </summary>
          <ol className="import-log">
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

export default function App() {
  const [sources] = useState(() => new PreviewSources());

  useEffect(() => {
    sources.onError = (message) => useEditor.getState().patch({ error: message });
    const stop = startAutosave();
    void actions.startup(sources);
    return stop;
  }, [sources]);

  return (
    <main className="app">
      <TopBar sources={sources} />
      <Banners />
      <div className="stage-wrap">
        <Canvas sources={sources} />
        <FpsMeter />
      </div>
      <Stats sources={sources} />
    </main>
  );
}
