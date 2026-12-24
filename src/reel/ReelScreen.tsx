// Make a Reel: the exported carousel as a moving 9:16 video. A preview that
// moves like the video, a length, then Make; while it is made, a progress bar
// with Cancel (leaving the screen cancels too); then watch, save and share.

import { convertFileSrc } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

import { goBack } from "../app/nav";
import { useEditor } from "../editor/store";
import { formatBytes } from "../export/report";
import { Icon } from "../ui/icons";
import { IconButton } from "../ui/IconButton";
import { currentReel, makeReel, saveReel, shareReel, stopReel, useReel } from "./actions";
import { REEL_LENGTHS, type ReelLength, suggestedLength } from "./pan";
import { PanPreview } from "./PanPreview";
import "./reel.css";

export function ReelScreen() {
  const result = useEditor((s) => s.exportResult);
  const busy = useEditor((s) => s.busy !== null);
  const { phase, progress, reel: made } = useReel();
  const [seconds, setSeconds] = useState<ReelLength>(() => suggestedLength(result?.files.length ?? 0));
  /** A video this WebView could not play: show the moving preview instead. */
  const [unplayable, setUnplayable] = useState<string | null>(null);
  useEffect(() => stopReel, []);

  const reel = currentReel(made, result?.files, seconds);
  const working = phase !== "idle";
  const percent = Math.round(progress * 100);

  return (
    <main className="screen reel-screen">
      <header className="screen-header">
        <IconButton icon="back" label="Back" onClick={goBack} />
        <h1 className="screen-title">{reel ? "Your Reel is ready" : "Make a Reel"}</h1>
      </header>

      {result && (
        <div className="reel-body">
          {reel && unplayable !== reel.file ? (
            <video
              key={reel.file}
              className="reel-frame"
              src={convertFileSrc(reel.file)}
              autoPlay
              muted
              loop
              playsInline
              controls
              onError={() => setUnplayable(reel.file)}
            />
          ) : (
            <PanPreview files={result.files} seconds={seconds} slideAspect={result.width / result.height} />
          )}

          <div className="reel-lengths" role="radiogroup" aria-label="Length">
            {REEL_LENGTHS.map((s) => (
              <button
                key={s}
                type="button"
                role="radio"
                aria-checked={s === seconds}
                className={s === seconds ? "reel-length selected" : "reel-length"}
                disabled={working || busy}
                onClick={() => setSeconds(s)}
              >
                {s} seconds
              </button>
            ))}
          </div>

          {working ? (
            <div className="reel-actions">
              <progress className="reel-progress" max={100} value={percent} aria-label="Making your Reel" />
              <p className="reel-note" role="status">
                {phase === "stopping" ? "Stopping…" : `Making your Reel… ${percent}%`}
              </p>
              <button type="button" className="btn btn-block" disabled={phase === "stopping"} onClick={stopReel}>
                Cancel
              </button>
            </div>
          ) : reel ? (
            <div className="reel-actions">
              <p className="reel-note">
                {reel.seconds} seconds · {reel.width} × {reel.height} px · {formatBytes(reel.fileBytes)} · no sound: add music
                in Instagram or TikTok
              </p>
              <button
                type="button"
                className={reel.saved ? "btn btn-block btn-done" : "btn btn-primary btn-block"}
                disabled={busy || reel.saved}
                onClick={() => void saveReel(reel)}
              >
                {reel.saved ? (
                  "Saved ✓"
                ) : (
                  <>
                    <Icon name="save" /> Save to gallery
                  </>
                )}
              </button>
              <button type="button" className="btn btn-block" disabled={busy} onClick={() => void shareReel(reel)}>
                <Icon name="share" /> Share
              </button>
            </div>
          ) : (
            <div className="reel-actions">
              <p className="reel-note">Your slides become one moving video for Reels and TikTok.</p>
              <button type="button" className="btn btn-primary btn-block" disabled={busy} onClick={() => void makeReel(seconds)}>
                <Icon name="reel" /> Make Reel
              </button>
            </div>
          )}
        </div>
      )}
    </main>
  );
}
