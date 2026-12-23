// The editor's DrawSources: proxies, core-rendered layer bitmaps (text,
// stickers, fills) and core-made derived photos (a filter or a blur), all held
// in one byte-budgeted LRU (150 MB) and released with `ImageBitmap.close()`.
//
// Proxies are decoded at the size the screen needs (power-of-two buckets, never
// above the proxy itself), so 20 photos on a phone cost a few MB rather than
// 20 × 1600² × 4. The matrix always uses the decoded bitmap's real size, which
// `image_to_world` is resolution-independent for.
//
// Layer bitmaps: at most one render per layer in flight; the newest wish waits
// and starts when it lands (latest wins). Mid-gesture, a layer whose kind is
// unchanged and only its box differs is not re-rendered: draw.ts stretches the
// old bitmap, and the gesture's end (which bakes a scale into a text's font
// size) asks once. Derived photos are keyed by asset, adjust and decode bucket,
// shared by every layer showing them, with the same one-in-flight rule per
// layer; while one loads, the layer's last derived photo stays on screen.
// Failures reach the user in plain words through `reportError`.

import { convertFileSrc } from "@tauri-apps/api/core";

import { reportError } from "../app/errors";
import { renderImagePreview, renderLayerPreview } from "../core/ipc";
import type { AssetId, ImageKind, ImportedAsset, Layer } from "../core/types";
import { ByteLru, PREVIEW_BUDGET_BYTES, rgbaBytes } from "./byteLru";
import { type Bitmap, type DrawSources, isAdjusted, type LayerBitmap } from "./draw";
import { useEditor } from "./store";

/** Largest layer preview bitmap requested from the core (4 MP, 16 MB as RGBA). */
const LAYER_PREVIEW_MAX_PX = 4_000_000;

/**
 * `longEdge` asked for a blurred photo: the core makes it at
 * `geometry::blur_source_size` (≤ `MAX_BLUR_SOURCE_EDGE`, 1024) whatever is
 * asked, so one fixed value keeps zooming from asking again.
 */
const BLUR_PREVIEW_EDGE = 1024;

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

/** Long edge asked of the core for `layer`'s derived photo at `pxPerWorld`. */
function adjustedBucket(layer: Layer, kind: ImageKind, pxPerWorld: number): number {
  return kind.adjust && kind.adjust.blur > 0 ? BLUR_PREVIEW_EDGE : bucketFor(layer, kind, pxPerWorld);
}

/** A layer bitmap and what it was rendered from: `key` in full, `kindKey` the layer's kind alone. */
type CachedRaster = LayerBitmap & { key: string; kindKey: string };
type CachedImage = Bitmap & { bucket: number };
type Cached = CachedImage | CachedRaster;

/** A layer render waiting for the one in flight for its layer. */
interface RasterWish {
  want: string;
  kindKey: string;
  layer: Layer;
  scale: number;
}

/** A derived photo waiting for the one in flight for its layer. */
interface AdjustedWish {
  /** LRU key: asset and adjust. */
  key: string;
  layer: Layer;
  bucket: number;
}

const isCoreDrawn = (layer: Layer) =>
  layer.kind.type === "text" || layer.kind.type === "sticker" || layer.kind.type === "fill";

/** What a failed render of `layer` is called in the plain-words error. */
const rasterName = (layer: Layer) =>
  layer.kind.type === "sticker" ? "Sticker" : layer.kind.type === "fill" ? "Background" : "Text";

/** LRU key of a layer's derived photo; the same for every layer showing that photo that way. */
const adjustedKey = (kind: ImageKind) => `adj:${kind.asset}:${JSON.stringify(kind.adjust)}`;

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
  private rasterSeq = 0;
  private rasterWishes = new Map<string, RasterWish>();
  private adjustedWishes = new Map<string, AdjustedWish>();
  /** Per layer id, the LRU key of the derived photo it last got. */
  private adjustedShown = new Map<string, string>();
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
   * Sources for a small view at `pxPerWorld` (the overview strip, the Layers
   * sheet's thumbnails). They draw whatever bitmap is cached at any size, and
   * ask for one (a proxy, a layer render, a derived photo) only when there is
   * none yet and none is on its way, so they never compete with the canvas.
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
      adjusted: (layer) => {
        const kind = layer.kind;
        if (kind.type !== "image" || !isAdjusted(kind)) return null;
        const hit = this.adjustedHit(layer, kind);
        if (!hit && !this.adjustedPending(layer)) this.loadAdjusted(layer, kind, pxPerWorld);
        return hit;
      },
      raster: (layer) => {
        if (!isCoreDrawn(layer)) return null;
        const cacheKey = `ras:${layer.id}`;
        const hit = this.lru.get(cacheKey) as CachedRaster | undefined;
        if (!hit && !this.inFlight.has(cacheKey) && !this.rasterWishes.has(cacheKey)) {
          this.loadRaster(cacheKey, this.rasterWish(layer, pxPerWorld));
        }
        return hit ?? null;
      },
    };
  }

  /** Also call `fn` whenever a bitmap finishes loading; returns the unsubscribe. */
  addLoadListener(fn: () => void): () => void {
    this.loadListeners.add(fn);
    return () => this.loadListeners.delete(fn);
  }

  /** A text, sticker or fill layer's bitmap at the canvas's scale; asks the core for it. */
  raster(layer: Layer): LayerBitmap | null {
    if (!isCoreDrawn(layer)) return null;
    const cacheKey = `ras:${layer.id}`;
    const wish = this.rasterWish(layer, this.pxPerWorld);
    const hit = this.lru.get(cacheKey) as CachedRaster | undefined;
    const frozen = hit?.kindKey === wish.kindKey && useEditor.getState().gestureActive;
    if (hit?.key !== wish.want && !frozen) this.loadRaster(cacheKey, wish);
    return hit ?? null;
  }

  /** `raster` for a text layer (the Slice B name). */
  text(layer: Layer): LayerBitmap | null {
    return layer.kind.type === "text" ? this.raster(layer) : null;
  }

  /** An image layer's photo with its `adjust`, made by the core at the canvas's scale. */
  adjusted(layer: Layer): Bitmap | null {
    const kind = layer.kind;
    if (kind.type !== "image" || !isAdjusted(kind)) return null;
    const exact = this.lru.get(adjustedKey(kind)) as CachedImage | undefined;
    // A smaller one stays on screen while a sharper one is made.
    if (!exact || exact.bucket < adjustedBucket(layer, kind, this.pxPerWorld)) {
      this.loadAdjusted(layer, kind, this.pxPerWorld);
    }
    return this.adjustedHit(layer, kind);
  }

  /** The render `layer` needs at `pxPerWorld`. */
  private rasterWish(layer: Layer, pxPerWorld: number): RasterWish {
    const t = layer.transform;
    // A box enlarged far past the screen must not ask the core for a huge
    // bitmap: cap it at LAYER_PREVIEW_MAX_PX (review finding #2).
    const cap = Math.sqrt(LAYER_PREVIEW_MAX_PX / Math.max(1, Math.abs(t.width * t.height)));
    const scale = Math.min(1, Math.ceil(pxPerWorld * 8) / 8, cap);
    return {
      want: JSON.stringify([layer.kind, t.width, t.height, scale]),
      kindKey: JSON.stringify(layer.kind),
      layer,
      scale,
    };
  }

  /** This photo's derived image at any size, else the last one the layer got (an older adjust). */
  private adjustedHit(layer: Layer, kind: ImageKind): Bitmap | null {
    const exact = this.lru.get(adjustedKey(kind)) as CachedImage | undefined;
    if (exact) return exact;
    const shown = this.adjustedShown.get(layer.id);
    return shown ? ((this.lru.get(shown) as CachedImage | undefined) ?? null) : null;
  }

  private adjustedPending(layer: Layer) {
    const queue = `adjq:${layer.id}`;
    return this.inFlight.has(queue) || this.adjustedWishes.has(queue);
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
  private loadRaster(cacheKey: string, wish: RasterWish) {
    if (this.failed.has(wish.want)) return;
    this.rasterWishes.set(cacheKey, wish);
    if (!this.inFlight.has(cacheKey)) this.startRaster(cacheKey);
  }

  private startRaster(cacheKey: string) {
    const wish = this.rasterWishes.get(cacheKey);
    if (!wish) return;
    this.rasterWishes.delete(cacheKey);
    const { want, kindKey, layer, scale } = wish;
    // Redraws while a render is in flight ask for it again; it has landed.
    if ((this.lru.get(cacheKey) as CachedRaster | undefined)?.key === want) return;
    this.inFlight.add(cacheKey);
    const t = layer.transform;
    renderLayerPreview(layer, scale)
      // The shell may reuse one file name per layer; defeat the image cache.
      .then((path) => decodeBitmap(`${convertFileSrc(path)}?v=${++this.rasterSeq}`, Infinity))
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
        this.reportFailure(`${rasterName(layer)} preview`, e);
      })
      .finally(() => {
        this.inFlight.delete(cacheKey);
        this.startRaster(cacheKey);
      });
  }

  /** Make `layer`'s derived photo at `pxPerWorld` now, or once the one in flight for this layer lands. */
  private loadAdjusted(layer: Layer, kind: ImageKind, pxPerWorld: number) {
    const key = adjustedKey(kind);
    const bucket = adjustedBucket(layer, kind, pxPerWorld);
    if (this.failed.has(`${key}@${bucket}`)) return;
    const queue = `adjq:${layer.id}`;
    this.adjustedWishes.set(queue, { key, layer, bucket });
    if (!this.inFlight.has(queue)) this.startAdjusted(queue);
  }

  private startAdjusted(queue: string) {
    const wish = this.adjustedWishes.get(queue);
    if (!wish) return;
    this.adjustedWishes.delete(queue);
    const { key, layer, bucket } = wish;
    // Another layer showing the same photo the same way may have made it meanwhile.
    const current = this.lru.get(key) as CachedImage | undefined;
    if (current && current.bucket >= bucket) {
      this.adjustedShown.set(layer.id, key);
      this.startAdjusted(queue);
      return;
    }
    this.inFlight.add(queue);
    renderImagePreview(layer, bucket)
      .then((path) => decodeBitmap(convertFileSrc(path), bucket))
      .then((bmp) => {
        this.adjustedShown.set(layer.id, key);
        // Smaller than asked means this is all the core makes: never ask again.
        const got = Math.max(bmp.width, bmp.height) < bucket ? Infinity : bucket;
        const cached = this.lru.get(key) as CachedImage | undefined;
        if (cached && cached.bucket >= got) {
          bmp.close();
          return;
        }
        this.lru.set(key, { source: bmp, width: bmp.width, height: bmp.height, bucket: got }, rgbaBytes(bmp.width, bmp.height));
        this.loaded();
      })
      .catch((e) => {
        this.failed.add(`${key}@${bucket}`);
        this.reportFailure("Photo style preview", e);
      })
      .finally(() => {
        this.inFlight.delete(queue);
        this.startAdjusted(queue);
      });
  }
}
