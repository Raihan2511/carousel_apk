// The editor's DrawSources: proxies and core-rendered text bitmaps, all held in
// one byte-budgeted LRU (150 MB) and released with `ImageBitmap.close()`.
//
// Proxies are decoded at the size the screen needs (power-of-two buckets, never
// above the proxy itself), so 20 photos on a phone cost a few MB rather than
// 20 × 1600² × 4. The matrix always uses the decoded bitmap's real size, which
// `image_to_world` is resolution-independent for.
//
// Text: at most one render per layer in flight; the newest wish waits and
// starts when it lands (latest wins). Mid-gesture, a text whose kind is
// unchanged and only its box differs is not re-rendered: draw.ts stretches the
// old bitmap, and the gesture's end (which bakes a scale into the font size)
// asks once. Failures reach the user in plain words through `reportError`.

import { convertFileSrc } from "@tauri-apps/api/core";

import { reportError } from "../app/errors";
import { renderTextPreview } from "../core/ipc";
import type { AssetId, ImageKind, ImportedAsset, Layer } from "../core/types";
import { ByteLru, PREVIEW_BUDGET_BYTES, rgbaBytes } from "./byteLru";
import type { Bitmap, DrawSources, TextBitmap } from "./draw";
import { useEditor } from "./store";

/** Largest text preview bitmap requested from the core (4 MP, 16 MB as RGBA). */
const TEXT_PREVIEW_MAX_PX = 4_000_000;

/** What the preview needs to find an asset's proxy after a restart. */
export interface AssetRecord {
  proxyPath: string;
  width: number;
  height: number;
}

// The project file stores only asset ids and IPC has no "proxy path for asset"
// command, so the UI remembers the proxy paths it was given at import.
const REGISTRY_KEY = "carouselStudio.assets.v1";
const MIN_BUCKET = 128;

function loadRegistry(): Record<AssetId, AssetRecord> {
  try {
    return JSON.parse(localStorage.getItem(REGISTRY_KEY) ?? "{}") as Record<AssetId, AssetRecord>;
  } catch {
    // A corrupt registry only costs placeholders until the next import.
    return {};
  }
}

async function loadImage(url: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.decoding = "async";
  img.src = url;
  await img.decode();
  return img;
}

/** Decode `url`, downscaled so its long edge is at most `longEdge`. */
async function decodeBitmap(url: string, longEdge: number): Promise<ImageBitmap> {
  const img = await loadImage(url);
  try {
    const s = Math.min(1, longEdge / Math.max(img.naturalWidth, img.naturalHeight));
    if (s >= 1) return await createImageBitmap(img);
    return await createImageBitmap(img, {
      resizeWidth: Math.max(1, Math.round(img.naturalWidth * s)),
      resizeHeight: Math.max(1, Math.round(img.naturalHeight * s)),
      resizeQuality: "high",
    });
  } finally {
    img.src = "";
  }
}

const nextPow2 = (n: number) => 2 ** Math.ceil(Math.log2(Math.max(1, n)));

/** Decode bucket (long edge, px) for drawing `layer` at `pxPerWorld`. */
function bucketFor(layer: Layer, kind: ImageKind, pxPerWorld: number): number {
  const t = layer.transform;
  const wantLong = Math.max(t.width / kind.crop.w, t.height / kind.crop.h) * pxPerWorld;
  return Math.max(MIN_BUCKET, nextPow2(wantLong));
}

/** A text bitmap and what it was rendered from: `key` in full, `kindKey` the text kind alone. */
type CachedText = TextBitmap & { key: string; kindKey: string };
type Cached = (Bitmap & { bucket: number }) | CachedText;

/** A text render waiting for the one in flight for its layer. */
interface TextWish {
  want: string;
  kindKey: string;
  layer: Layer;
  scale: number;
}

export class PreviewSources implements DrawSources {
  /** Device pixels per world pixel on screen; set by the canvas. */
  pxPerWorld = 0.25;
  /** Called when a bitmap finishes loading, so the canvas can redraw. */
  onLoad: () => void = () => {};
  onError: (message: string) => void = () => {};

  private registry = loadRegistry();
  private lru = new ByteLru<Cached>(PREVIEW_BUDGET_BYTES, (c) => {
    if (c.source instanceof ImageBitmap) c.source.close();
  });
  private inFlight = new Set<string>();
  private failed = new Set<string>();
  private textSeq = 0;
  private textWishes = new Map<string, TextWish>();
  private loadListeners = new Set<() => void>();

  get usedBytes() {
    return this.lru.usedBytes;
  }
  get peakBytes() {
    return this.lru.peakBytes;
  }
  get budgetBytes() {
    return this.lru.budgetBytes;
  }

  registerAssets(list: ImportedAsset[]) {
    for (const a of list) {
      this.registry[a.asset] = { proxyPath: a.proxyPath, width: a.width, height: a.height };
      this.failed.delete(`img:${a.asset}`);
    }
    localStorage.setItem(REGISTRY_KEY, JSON.stringify(this.registry));
  }

  knownAssets(): [AssetId, AssetRecord][] {
    return Object.entries(this.registry);
  }

  image(layer: Layer): Bitmap | null {
    const kind = layer.kind;
    if (kind.type !== "image") return null;
    const key = `img:${kind.asset}`;
    const bucket = bucketFor(layer, kind, this.pxPerWorld);
    const hit = this.lru.get(key) as (Bitmap & { bucket: number }) | undefined;
    // A smaller bitmap stays on screen while a sharper one decodes.
    if (!hit || hit.bucket < bucket) this.loadProxy(key, kind.asset, bucket);
    return hit ?? null;
  }

  /**
   * Sources for a small view at `pxPerWorld` (the overview strip). They draw
   * whatever bitmap is cached at any size, load an image only when there is
   * none yet, and never ask the core for a text render.
   */
  forScale(pxPerWorld: number): DrawSources {
    return {
      image: (layer) => {
        const kind = layer.kind;
        if (kind.type !== "image") return null;
        const key = `img:${kind.asset}`;
        const hit = this.lru.get(key) as Bitmap | undefined;
        if (!hit) this.loadProxy(key, kind.asset, bucketFor(layer, kind, pxPerWorld));
        return hit ?? null;
      },
      text: (layer) =>
        layer.kind.type === "text" ? ((this.lru.get(`txt:${layer.id}`) as TextBitmap | undefined) ?? null) : null,
    };
  }

  /** Also call `fn` whenever a bitmap finishes loading; returns the unsubscribe. */
  addLoadListener(fn: () => void): () => void {
    this.loadListeners.add(fn);
    return () => this.loadListeners.delete(fn);
  }

  text(layer: Layer): TextBitmap | null {
    if (layer.kind.type !== "text") return null;
    const cacheKey = `txt:${layer.id}`;
    const t = layer.transform;
    // A text box enlarged far past the screen must not ask the core for a
    // huge bitmap: cap it at TEXT_PREVIEW_MAX_PX (review finding #2).
    const cap = Math.sqrt(TEXT_PREVIEW_MAX_PX / Math.max(1, Math.abs(t.width * t.height)));
    const scale = Math.min(1, Math.ceil(this.pxPerWorld * 8) / 8, cap);
    const kindKey = JSON.stringify(layer.kind);
    const want = JSON.stringify([layer.kind, t.width, t.height, scale]);
    const hit = this.lru.get(cacheKey) as CachedText | undefined;
    const frozen = hit?.kindKey === kindKey && useEditor.getState().gestureActive;
    if (hit?.key !== want && !frozen) this.loadText(cacheKey, { want, kindKey, layer, scale });
    return hit ?? null;
  }

  private loaded() {
    this.onLoad();
    for (const fn of this.loadListeners) fn();
  }

  private loadProxy(key: string, asset: AssetId, bucket: number) {
    const rec = this.registry[asset];
    if (!rec || this.inFlight.has(key) || this.failed.has(key)) return;
    this.inFlight.add(key);
    decodeBitmap(convertFileSrc(rec.proxyPath), bucket)
      .then((bmp) => {
        // Smaller than asked means this is the whole proxy: never ask again.
        const got = Math.max(bmp.width, bmp.height) < bucket ? Infinity : bucket;
        const current = this.lru.get(key) as { bucket: number } | undefined;
        if (current && current.bucket >= got) {
          bmp.close();
          return;
        }
        this.lru.set(key, { source: bmp, width: bmp.width, height: bmp.height, bucket: got }, rgbaBytes(bmp.width, bmp.height));
        this.loaded();
      })
      .catch((e) => {
        this.failed.add(key);
        this.reportFailure(`Preview of photo ${asset.slice(0, 8)}`, e);
      })
      .finally(() => this.inFlight.delete(key));
  }

  private reportFailure(doing: string, e: unknown) {
    const words = reportError(doing, e);
    if (words) this.onError(words);
  }

  /** Render `wish` now, or once the render in flight for this layer lands. */
  private loadText(cacheKey: string, wish: TextWish) {
    if (this.failed.has(wish.want)) return;
    this.textWishes.set(cacheKey, wish);
    if (!this.inFlight.has(cacheKey)) this.startText(cacheKey);
  }

  private startText(cacheKey: string) {
    const wish = this.textWishes.get(cacheKey);
    if (!wish) return;
    this.textWishes.delete(cacheKey);
    const { want, kindKey, layer, scale } = wish;
    this.inFlight.add(cacheKey);
    const t = layer.transform;
    renderTextPreview(layer, scale)
      // The shell may reuse one file name per layer; defeat the image cache.
      .then((path) => decodeBitmap(`${convertFileSrc(path)}?v=${++this.textSeq}`, Infinity))
      .then((bmp) => {
        // Even if a newer wish is waiting, this is closer to it than what is cached.
        this.lru.set(
          cacheKey,
          {
            source: bmp,
            width: bmp.width,
            height: bmp.height,
            scale,
            boxWidth: t.width,
            boxHeight: t.height,
            key: want,
            kindKey,
          },
          rgbaBytes(bmp.width, bmp.height),
        );
        this.loaded();
      })
      .catch((e) => {
        this.failed.add(want);
        this.reportFailure("Text preview", e);
      })
      .finally(() => {
        this.inFlight.delete(cacheKey);
        this.startText(cacheKey);
      });
  }
}
