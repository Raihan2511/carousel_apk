// The Export done quality report (plan D8): sizes, pixels, quality, from the
// core's ExportReport.

import { describe, expect, it } from "vitest";

import { formatBytes, qualityReport } from "./report";

describe("quality report", () => {
  it("states slides, pixels, quality, colour, location and total size", () => {
    const r = {
      files: Array.from({ length: 10 }, (_, i) => `/cache/exports/a_${i + 1}.jpg`),
      width: 1080,
      height: 1440,
      jpegQuality: 92,
      fileBytes: Array.from({ length: 10 }, () => 440_000),
    };
    expect(qualityReport(r)).toBe(
      "10 slides · 1080 × 1440 px · JPEG quality 92 · sRGB colour · no location data · total 4.2 MB",
    );
  });

  it("says slide for one", () => {
    expect(qualityReport({ files: ["a"], width: 1080, height: 1350, jpegQuality: 92, fileBytes: [2 * 1024 * 1024] })).toBe(
      "1 slide · 1080 × 1350 px · JPEG quality 92 · sRGB colour · no location data · total 2.0 MB",
    );
  });

  it("formats sizes in MB, and KB under a megabyte", () => {
    expect(formatBytes(1024 * 1024)).toBe("1.0 MB");
    expect(formatBytes(1.25 * 1024 * 1024)).toBe("1.3 MB");
    expect(formatBytes(640 * 1024)).toBe("640 KB");
    expect(formatBytes(10)).toBe("1 KB");
  });
});
