// P0-7 overlay: median fps and worst frame over the last 2 s, from rAF deltas.

import { useEffect, useState } from "react";

const WINDOW_MS = 2000;

export function FpsMeter() {
  const [stats, setStats] = useState({ fps: 0, worstMs: 0 });

  useEffect(() => {
    const frames: { at: number; dt: number }[] = [];
    let last = performance.now();
    let lastReport = last;
    let raf = requestAnimationFrame(function tick(now) {
      frames.push({ at: now, dt: now - last });
      last = now;
      while (frames.length && frames[0].at < now - WINDOW_MS) frames.shift();
      if (now - lastReport > 250 && frames.length) {
        lastReport = now;
        const dts = frames.map((f) => f.dt).sort((a, b) => a - b);
        const median = dts[Math.floor(dts.length / 2)];
        setStats({ fps: median > 0 ? 1000 / median : 0, worstMs: dts[dts.length - 1] });
      }
      raf = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(raf);
  }, []);

  const bad = stats.fps < 50 || stats.worstMs > 100;
  return (
    <div className={`fps ${bad ? "fps-bad" : ""}`}>
      {stats.fps.toFixed(0)} fps · worst {stats.worstMs.toFixed(0)} ms
    </div>
  );
}
