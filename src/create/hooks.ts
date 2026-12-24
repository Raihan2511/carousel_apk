// Small hooks the Templates and Photo dump screens share.

import { type RefObject, useCallback, useEffect, useRef, useState } from "react";

import { useEditor } from "../editor/store";

/** How far outside the scroller something counts as near, so it is drawn before it scrolls in. */
const NEAR_MARGIN = "240px 0px";

/** Whether `ref` is in or near the visible part of `scroller`. */
export function useNear(ref: RefObject<HTMLElement | null>, scroller: RefObject<HTMLElement | null>): boolean {
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // The margin only widens the root, so the root has to be the scroller itself.
    const io = new IntersectionObserver((entries) => setNear(entries[entries.length - 1].isIntersecting), {
      root: scroller.current,
      rootMargin: NEAR_MARGIN,
    });
    io.observe(el);
    return () => io.disconnect();
  }, [ref, scroller]);
  return near;
}

/**
 * One job at a time for a screen's buttons. `locked` while anything runs:
 * this job, or another flow that set `busy`. `start(job)` does nothing then.
 * The job is told whether the component is still there (`alive`), to ask
 * after each wait: the picker can outlive the screen that opened it.
 */
export function useJob(): { locked: boolean; start: (job: (alive: () => boolean) => Promise<void>) => void } {
  const busy = useEditor((s) => s.busy !== null);
  const [working, setWorking] = useState(false);
  const running = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const start = useCallback((job: (alive: () => boolean) => Promise<void>) => {
    if (running.current || useEditor.getState().busy !== null) return;
    running.current = true;
    setWorking(true);
    void job(() => mounted.current).finally(() => {
      running.current = false;
      if (mounted.current) setWorking(false);
    });
  }, []);
  return { locked: busy || working, start };
}
