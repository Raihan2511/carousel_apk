// The reel before it is made: the exported slides, shrunk, moving the way the
// video will. One canvas drawn at whole pixels, so no hairline shows at a cut.

import { convertFileSrc } from "@tauri-apps/api/core";
import { useEffect, useRef } from "react";

import { decodeSmall } from "../export/thumbs";
import { panOffset, REEL_ASPECT } from "./pan";

/** Canvas height in device px: sharp enough on a phone, about 1 MB a slide. */
const HEIGHT = 640;
/** Pause on the last picture before the preview starts over, in seconds. */
const REST = 0.6;

export function PanPreview({ files, seconds, slideAspect }: { files: string[]; seconds: number; slideAspect: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  // Read by the running animation, so a new length does not decode the slides again.
  const length = useRef(seconds);
  const started = useRef(0);
  useEffect(() => {
    length.current = seconds;
    started.current = performance.now();
  }, [seconds]);

  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx) return;
    const width = Math.round(HEIGHT * REEL_ASPECT);
    const slideW = HEIGHT * slideAspect;
    const slides: (ImageBitmap | undefined)[] = [];
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let live = true;
    let frame = 0;

    const draw = (now: number) => {
      const time = still ? 0 : ((now - started.current) / 1000) % (length.current + REST);
      const x = panOffset(Math.min(time, length.current), length.current, slideW * files.length - width);
      ctx.clearRect(0, 0, width, HEIGHT);
      for (let i = Math.floor(x / slideW); i * slideW < x + width && i < files.length; i++) {
        const bmp = slides[i];
        const left = Math.round(i * slideW - x);
        const right = Math.round((i + 1) * slideW - x);
        if (bmp) ctx.drawImage(bmp, left, 0, right - left, HEIGHT);
      }
      frame = requestAnimationFrame(draw);
    };

    void (async () => {
      for (let i = 0; i < files.length && live; i++) {
        try {
          const bmp = await decodeSmall(convertFileSrc(files[i]), HEIGHT);
          if (live) slides[i] = bmp;
          else bmp.close();
        } catch (e) {
          // That slide stays blank here; the video reads the file itself.
          console.warn("CarouselStudio reel preview failed", files[i], e);
        }
        if (i === 0 && live) {
          started.current = performance.now();
          frame = requestAnimationFrame(draw);
        }
      }
    })();
    return () => {
      live = false;
      cancelAnimationFrame(frame);
      for (const bmp of slides) bmp?.close();
    };
  }, [files, slideAspect]);

  return (
    <canvas
      ref={canvas}
      className="reel-frame"
      width={Math.round(HEIGHT * REEL_ASPECT)}
      height={HEIGHT}
      role="img"
      aria-label="Preview of the reel"
    />
  );
}
