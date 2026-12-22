// Export done: the slides just written, a quality report from the core's
// ExportReport (plan D8), Save to gallery, Share, and Back to editor.
//
// Thumbnails are decoded one at a time and shrunk into small canvases: ten
// full-size <img> would hold ~60 MB of pixels next to a ~270 MB peak. A
// canvas (not a blob URL) because the exported files come from the asset
// protocol, another origin, which taints any canvas they are drawn into.
//
// With no export (an edit cleared it) the stale-export guard in actions.ts
// sends this screen back to the editor.

import { convertFileSrc } from "@tauri-apps/api/core";
import { useEffect, useRef } from "react";

import { goBack } from "../app/nav";
import { useEditor } from "../editor/store";
import { Icon } from "../ui/icons";
import { IconButton } from "../ui/IconButton";
import * as exporting from "./actions";
import { formatBytes, qualityReport } from "./report";

/** CSS px height of a slide thumbnail. */
const THUMB_HEIGHT = 200;

async function loadImage(url: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.decoding = "async";
  img.src = url;
  await img.decode();
  return img;
}

/** Decode `url` and return it `height` device px tall; the full-size image is let go first. */
async function decodeSmall(url: string, height: number): Promise<ImageBitmap> {
  const img = await loadImage(url);
  try {
    const s = Math.min(1, height / img.naturalHeight);
    return await createImageBitmap(img, {
      resizeWidth: Math.max(1, Math.round(img.naturalWidth * s)),
      resizeHeight: Math.max(1, Math.round(img.naturalHeight * s)),
      resizeQuality: "high",
    });
  } finally {
    img.src = "";
  }
}

function SlideStrip({ files, fileBytes, width, height }: { files: string[]; fileBytes: number[]; width: number; height: number }) {
  const canvases = useRef<(HTMLCanvasElement | null)[]>([]);

  useEffect(() => {
    let cancelled = false;
    const px = Math.round(THUMB_HEIGHT * Math.min(window.devicePixelRatio || 1, 2));
    (async () => {
      for (let i = 0; i < files.length; i++) {
        if (cancelled) return;
        try {
          const bmp = await decodeSmall(convertFileSrc(files[i]), px);
          const canvas = canvases.current[i];
          if (!cancelled && canvas) {
            canvas.width = bmp.width;
            canvas.height = bmp.height;
            canvas.getContext("2d")?.drawImage(bmp, 0, 0);
            canvas.classList.add("loaded");
          }
          bmp.close();
        } catch (e) {
          // The placeholder stays; the files themselves are fine to save.
          console.warn("CarouselStudio export thumbnail failed", files[i], e);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [files]);

  return (
    <div className="export-strip">
      {files.map((f, i) => (
        <figure key={f} className="export-slide">
          <canvas
            ref={(el) => {
              canvases.current[i] = el;
            }}
            className="export-thumb"
            style={{ aspectRatio: `${width} / ${height}`, height: THUMB_HEIGHT }}
            aria-label={`Slide ${i + 1}`}
          />
          <figcaption>
            {i + 1} · {formatBytes(fileBytes[i] ?? 0)}
          </figcaption>
        </figure>
      ))}
    </div>
  );
}

export function ExportDoneScreen() {
  const result = useEditor((s) => s.exportResult);
  const busy = useEditor((s) => s.busy !== null);
  // One gallery copy per export: saving the same files again would duplicate them.
  const saved = useEditor((s) => s.galleryUris !== null);

  return (
    <main className="screen export-screen">
      <header className="screen-header">
        <IconButton icon="back" label="Back to editor" onClick={goBack} />
        <h1 className="screen-title">Ready to post</h1>
      </header>

      {result && (
        <div className="export-body">
          <SlideStrip files={result.files} fileBytes={result.fileBytes} width={result.width} height={result.height} />
          <p className="export-report">{qualityReport(result)}</p>

          <div className="export-actions">
            <button
              type="button"
              className={saved ? "btn btn-block btn-done" : "btn btn-primary btn-block"}
              disabled={busy || saved}
              onClick={() => void exporting.saveToGallery()}
            >
              {saved ? (
                "Saved ✓"
              ) : (
                <>
                  <Icon name="save" /> Save to gallery
                </>
              )}
            </button>
            <button type="button" className="btn btn-block" disabled={busy} onClick={() => void exporting.share()}>
              <Icon name="share" /> Share
            </button>
            <button type="button" className="btn btn-quiet btn-block" onClick={goBack}>
              Back to editor
            </button>
          </div>
        </div>
      )}
    </main>
  );
}
