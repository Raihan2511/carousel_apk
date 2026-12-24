// Small decodes of exported slides, for thumbnails and the reel preview.

async function loadImage(url: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.decoding = "async";
  img.src = url;
  await img.decode();
  return img;
}

/** Decode `url` and return it `height` device px tall; the full-size image is let go first. */
export async function decodeSmall(url: string, height: number): Promise<ImageBitmap> {
  const img = await loadImage(url);
  try {
    const s = Math.min(1, height / img.naturalHeight);
    return await createImageBitmap(img, {
      resizeWidth: Math.max(1, Math.round(img.naturalWidth * s)),
      resizeHeight: Math.max(1, Math.round(img.naturalHeight * s)),
      resizeQuality: "high",
    });
  } finally {
    img.src = "";
  }
}
