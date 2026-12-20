// The spike's drag-and-pinch test screen (P0-7): the whole world scaled to the
// screen, dashed seams, every layer drawn through draw.ts.
// Gestures: tap/press selects the top layer under the finger, one finger moves
// it, two fingers scale it about its centre and twist rotates it.

import { useGesture } from "@use-gesture/react";
import type Konva from "konva";
import { useEffect, useMemo, useRef, useState } from "react";
import { Layer as KLayer, Line, Shape, Stage } from "react-konva";

import { layerLocalToWorld, maskPath, worldSize, worldToLocal } from "../core/geometry";
import type { Matrix, Project, Transform } from "../core/types";
import { BackgroundShape, LayerShape } from "./LayerShape";
import type { PreviewSources } from "./previewSources";
import { scheduleTransform, useEditor } from "./store";

/** Top-most layer whose local box contains the world point, or null. */
function hitTest(project: Project, wx: number, wy: number): string | null {
  for (let i = project.layers.length - 1; i >= 0; i--) {
    const { id, transform: t } = project.layers[i];
    const p = worldToLocal(t, wx, wy);
    if (p && p[0] >= 0 && p[0] <= t.width && p[1] >= 0 && p[1] <= t.height) return id;
  }
  return null;
}

function useElementSize(ref: React.RefObject<HTMLElement | null>) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) =>
      setSize({ width: e.contentRect.width, height: e.contentRect.height }),
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

type DragMemo = { id: string; t0: Transform } | null;

export function Canvas({ sources }: { sources: PreviewSources }) {
  const project = useEditor((s) => s.project);
  const selectedId = useEditor((s) => s.selectedId);
  const select = useEditor((s) => s.select);

  const boxRef = useRef<HTMLDivElement>(null);
  const stageBoxRef = useRef<HTMLDivElement>(null);
  const layerRef = useRef<Konva.Layer>(null);
  const box = useElementSize(boxRef);

  const aspect = project?.aspect;
  const slideCount = project?.slideCount ?? 0;
  // Only the aspect and slide count change the world size; skip serialising
  // every layer on each frame of a drag.
  const [worldW, worldH] = useMemo(
    () => (project ? worldSize({ ...project, layers: [] }) : [0, 0]),
    [aspect, slideCount],
  );

  // The whole world fits: width-limited on phones, height-limited if the
  // panorama is short.
  const scale = worldW && box.width ? Math.min(box.width / worldW, box.height / worldH) : 0;
  const view = useMemo<Matrix>(() => [scale, 0, 0, scale, 0, 0], [scale]);

  sources.pxPerWorld = scale * window.devicePixelRatio;
  useEffect(() => {
    sources.onLoad = () => layerRef.current?.batchDraw();
  }, [sources]);

  // Relative to the stage itself: it is centred inside the (larger) gesture box.
  const toWorld = (clientX: number, clientY: number): [number, number] => {
    const r = stageBoxRef.current!.getBoundingClientRect();
    return [(clientX - r.left) / scale, (clientY - r.top) / scale];
  };
  const transformOf = (id: string) => useEditor.getState().project?.layers.find((l) => l.id === id)?.transform;

  useGesture(
    {
      onDrag: ({ first, xy: [x, y], movement: [mx, my], pinching, cancel, memo }) => {
        if (pinching) {
          cancel();
          return memo;
        }
        if (first) {
          const p = useEditor.getState().project;
          const id = p ? hitTest(p, ...toWorld(x, y)) : null;
          select(id);
          const t0 = id ? transformOf(id) : undefined;
          return id && t0 ? { id, t0 } : null;
        }
        const m = memo as DragMemo;
        if (m) scheduleTransform(m.id, { ...m.t0, cx: m.t0.cx + mx / scale, cy: m.t0.cy + my / scale });
        return m;
      },
      onPinch: ({ first, origin: [ox, oy], movement: [k, da], memo }) => {
        if (first) {
          const s = useEditor.getState();
          const id = s.selectedId ?? (s.project ? hitTest(s.project, ...toWorld(ox, oy)) : null);
          if (id) select(id);
          const t0 = id ? transformOf(id) : undefined;
          return id && t0 ? { id, t0 } : null;
        }
        const m = memo as DragMemo;
        if (m && k > 0) {
          scheduleTransform(m.id, {
            ...m.t0,
            width: m.t0.width * k,
            height: m.t0.height * k,
            rotationDeg: m.t0.rotationDeg + da,
          });
        }
        return m;
      },
    },
    {
      target: boxRef,
      enabled: scale > 0,
      eventOptions: { passive: false },
      drag: { filterTaps: true },
      pinch: { scaleBounds: { min: 0.05, max: 50 } },
    },
  );

  const selected = project?.layers.find((l) => l.id === selectedId);

  return (
    <div className="canvas-box" ref={boxRef}>
      {project && scale > 0 && (
        <div ref={stageBoxRef}>
          <Stage width={worldW * scale} height={worldH * scale} listening={false}>
            <KLayer ref={layerRef} listening={false}>
              <BackgroundShape background={project.background} worldW={worldW} worldH={worldH} view={view} />
              {project.layers.map((l) => (
                <LayerShape key={l.id} layer={l} sources={sources} view={view} />
              ))}
            </KLayer>
            <KLayer listening={false}>
              {Array.from({ length: slideCount - 1 }, (_, i) => {
                const x = ((i + 1) * worldW * scale) / slideCount;
                return (
                  <Line key={i} points={[x, 0, x, worldH * scale]} stroke="#ff2d7a" strokeWidth={1} dash={[6, 4]} />
                );
              })}
              {selected && (
                <Shape
                  listening={false}
                  sceneFunc={(kctx) => {
                    const ctx = kctx._context;
                    const t = selected.transform;
                    ctx.save();
                    ctx.transform(...view);
                    ctx.transform(...layerLocalToWorld(t));
                    ctx.beginPath();
                    for (const c of maskPath({ type: "rect" }, t.width, t.height)) {
                      if (c.op === "moveTo") ctx.moveTo(c.x, c.y);
                      else if (c.op === "lineTo") ctx.lineTo(c.x, c.y);
                      else if (c.op === "close") ctx.closePath();
                    }
                    ctx.restore();
                    // Stroke after restore so the line width is in screen pixels.
                    ctx.lineWidth = 2;
                    ctx.strokeStyle = "#2d8cff";
                    ctx.stroke();
                  }}
                />
              )}
            </KLayer>
          </Stage>
        </div>
      )}
    </div>
  );
}
