// The Export done screen's quality report, from the core's ExportReport
// (plan D8). "sRGB colour" and "no location data" are what export.rs always
// writes: an embedded sRGB profile and an EXIF block holding only a capture time.

import type { ExportReport } from "../core/types";

const KB = 1024;
const MB = 1024 * 1024;

/** "2.4 MB", or "640 KB" under a megabyte. */
export function formatBytes(bytes: number): string {
  if (bytes >= MB) return `${(bytes / MB).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / KB))} KB`;
}

export function totalBytes(r: Pick<ExportReport, "fileBytes">): number {
  return r.fileBytes.reduce((a, b) => a + b, 0);
}

/** "10 slides · 1080 × 1440 px · JPEG quality 92 · sRGB colour · no location data · total 4.2 MB". */
export function qualityReport(r: Pick<ExportReport, "files" | "width" | "height" | "jpegQuality" | "fileBytes">): string {
  const n = r.files.length;
  return [
    `${n} ${n === 1 ? "slide" : "slides"}`,
    `${r.width} × ${r.height} px`,
    `JPEG quality ${r.jpegQuality}`,
    "sRGB colour",
    "no location data",
    `total ${formatBytes(totalBytes(r))}`,
  ].join(" · ");
}
