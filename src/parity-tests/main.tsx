// T3 parity page (parity.html, dev server only). Renders each slide of a fixture
// project at export size with the editor's own LayerShape/draw.ts code; the
// only difference from the editor is the view matrix (`world_to_slide` instead
// of a screen scale) and where bitmaps come from (fixture files, not proxies).

import Konva from "konva";
import { createRef } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { Layer as KLayer, Stage } from "react-konva";

import { initGeometry, worldSize, worldToSlide } from "../core/geometry";
import type { Layer } from "../core/types";
import type { Bitmap, DrawSources, TextBitmap } from "../editor/draw";
import { BackgroundShape, LayerShape } from "../editor/LayerShape";
import type { ParityInput } from "./protocol";

async function decode(dataUrl: string): Promise<ImageBitmap> {
  const img = new Image();
  img.src = dataUrl;
  await img.decode();
  return createImageBitmap(img);
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

const root = createRoot(document.getElementById("root") as HTMLElement);

async function parityRender({ project, images, texts }: ParityInput): Promise<string[]> {
  // Export pixels, not device pixels.
  Konva.pixelRatio = 1;

  const imageBitmaps = new Map<string, Bitmap>();
  const textBitmaps = new Map<string, TextBitmap>();
  for (const l of project.layers) {
    const k = l.kind;
    if (k.type === "image" && !imageBitmaps.has(k.asset)) {
      const url = images[k.asset];
      if (!url) throw new Error(`no fixture image for asset ${k.asset}`);
      const b = await decode(url);
      imageBitmaps.set(k.asset, { source: b, width: b.width, height: b.height });
    } else if (k.type === "text") {
      const url = texts[l.id];
      if (!url) throw new Error(`no core text bitmap for layer ${l.id}`);
      const b = await decode(url);
      const t = l.transform;
      textBitmaps.set(l.id, {
        source: b,
        width: b.width,
        height: b.height,
        scale: 1,
        boxWidth: t.width,
        boxHeight: t.height,
      });
    }
  }
  const sources: DrawSources = {
    image: (l: Layer) => (l.kind.type === "image" ? (imageBitmaps.get(l.kind.asset) ?? null) : null),
    text: (l: Layer) => textBitmaps.get(l.id) ?? null,
  };

  const [worldW, worldH] = worldSize(project);
  const slideW = worldW / project.slideCount;
  const out: string[] = [];
  try {
    for (let i = 0; i < project.slideCount; i++) {
      const view = worldToSlide(project.aspect, i);
      const stage = createRef<Konva.Stage>();
      flushSync(() =>
        root.render(
          <Stage ref={stage} width={slideW} height={worldH}>
            <KLayer>
              <BackgroundShape background={project.background} worldW={worldW} worldH={worldH} view={view} />
              {project.layers.map((l) => (
                <LayerShape key={l.id} layer={l} sources={sources} view={view} />
              ))}
            </KLayer>
          </Stage>,
        ),
      );
      await nextFrame();
      const s = stage.current;
      const drawn = s?.find("Shape").length ?? 0;
      if (!s || drawn !== project.layers.length + 1) {
        throw new Error(`slide ${i}: stage has ${drawn} shapes, expected ${project.layers.length + 1}`);
      }
      out.push(s.toDataURL({ pixelRatio: 1, mimeType: "image/png" }));
    }
  } finally {
    root.render(null);
    for (const b of [...imageBitmaps.values(), ...textBitmaps.values()]) (b.source as ImageBitmap).close();
  }
  return out;
}

void initGeometry().then(() => {
  window.parityRender = parityRender;
  window.parityReady = true;
});
