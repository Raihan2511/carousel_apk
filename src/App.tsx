// The app shell: one screen at a time (Projects → Editor → Export done or
// Preview, plan D3), the start-up reopen, and the notices of the screens that
// have none of their own (the editor shows its busy overlay, error line and
// banner itself).
// Developer numbers sit on top of any screen when dev mode is on.

import { useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { installHardwareBack, installNav, useNav } from "./app/nav";
import * as session from "./app/session";
import { DumpScreen } from "./create/DumpScreen";
import { TemplatesScreen } from "./create/TemplatesScreen";
import { DevPanel } from "./dev/DevPanel";
import { useDevMode } from "./dev/devMode";
import { startAutosave } from "./editor/autosave";
import { EditorScreen } from "./editor/EditorScreen";
import { PreviewSources } from "./editor/previewSources";
import { useEditor } from "./editor/store";
import { installStaleExportGuard } from "./export/actions";
import { ExportDoneScreen } from "./export/ExportDoneScreen";
import { PreviewScreen } from "./preview/PreviewScreen";
import { commitPendingDelete, installPendingDeletes } from "./projects/projects";
import { ProjectsScreen } from "./projects/ProjectsScreen";
import { ReelScreen } from "./reel/ReelScreen";
import "./ui/ui.css";
import "./App.css";

/** A banner ("Restored your last edit") goes by itself; errors stay until tapped. */
const BANNER_MS = 6000;

function Notices() {
  const { banner, error, busy, patch } = useEditor(
    useShallow((s) => ({ banner: s.banner, error: s.error, busy: s.busy, patch: s.patch })),
  );
  useEffect(() => {
    if (!banner) return;
    const id = setTimeout(() => patch({ banner: null }), BANNER_MS);
    return () => clearTimeout(id);
  }, [banner, patch]);
  return (
    <div className="notices">
      {busy && (
        <div className="notice busy" role="status">
          {busy}
        </div>
      )}
      {banner && (
        <div className="notice banner" role="status" onClick={() => patch({ banner: null })}>
          {banner} <span className="dismiss">✕</span>
        </div>
      )}
      {error && (
        <div className="notice error" role="alert" onClick={() => patch({ error: null })}>
          {error} <span className="dismiss">✕</span>
        </div>
      )}
    </div>
  );
}

export default function App() {
  const [sources] = useState(() => new PreviewSources());
  const [ready, setReady] = useState(false);
  const screen = useNav((s) => s.screen);
  const devMode = useDevMode((s) => s.on);

  useEffect(() => {
    sources.onError = (message) => useEditor.getState().patch({ error: message });
    const stops = [
      installNav({ name: "projects" }),
      // Back on Projects leaves the app: finish a delete waiting for Undo first.
      installHardwareBack(async () => {
        await commitPendingDelete().catch(() => undefined);
        const { exit } = await import("@tauri-apps/api/app");
        await exit(0);
      }),
      session.installLeaveGuard(),
      startAutosave(),
      installPendingDeletes(),
      installStaleExportGuard(),
    ];
    let live = true;
    // Startup may move to the editor; until then nothing is drawn, so
    // Projects does not flash (or list a project about to be reopened).
    void session.startup(sources).then(() => {
      if (live) setReady(true);
    });
    return () => {
      live = false;
      for (const stop of stops) stop();
    };
  }, [sources]);

  let body;
  if (!ready) body = <main className="screen splash" aria-busy="true" />;
  else if (screen.name === "editor") body = <EditorScreen sources={sources} />;
  else if (screen.name === "export") body = <ExportDoneScreen />;
  else if (screen.name === "reel") body = <ReelScreen />;
  else if (screen.name === "preview") body = <PreviewScreen sources={sources} />;
  else if (screen.name === "templates") body = <TemplatesScreen sources={sources} />;
  else if (screen.name === "dump") body = <DumpScreen sources={sources} />;
  else body = <ProjectsScreen sources={sources} />;

  return (
    <>
      {body}
      {/* One owner per message: the editor shows its own (EditorScreen). */}
      {(!ready || screen.name !== "editor") && <Notices />}
      {devMode && <DevPanel sources={sources} />}
    </>
  );
}
