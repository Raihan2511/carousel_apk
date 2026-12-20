// react-konva wrappers around draw.ts. Konva's own x/y/scale/rotation stay at
// identity: the core's matrix (composed with `view`) is the only transform.
// Shared by the editor and the T3 parity page.

import { memo } from "react";
import { Shape } from "react-konva";

import type { Layer, Matrix, Rgba8 } from "../core/types";
import { drawBackground, drawLayer, type DrawSources } from "./draw";

export const LayerShape = memo(function LayerShape(props: { layer: Layer; sources: DrawSources; view: Matrix }) {
  const { layer, sources, view } = props;
  return (
    <Shape
      listening={false}
      perfectDrawEnabled={false}
      sceneFunc={(ctx) => drawLayer(ctx._context, layer, sources, view)}
    />
  );
});

export const BackgroundShape = memo(function BackgroundShape(props: {
  background: Rgba8;
  worldW: number;
  worldH: number;
  view: Matrix;
}) {
  const { background, worldW, worldH, view } = props;
  return (
    <Shape
      listening={false}
      perfectDrawEnabled={false}
      sceneFunc={(ctx) => drawBackground(ctx._context, background, worldW, worldH, view)}
    />
  );
});
