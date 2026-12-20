// Byte-counted LRU for preview bitmaps (plan §3: 150 MB app-wide proxy budget).
// Entries are evicted oldest-first by bytes, never by count, and `release` is
// called on every evicted or replaced value so the memory is actually freed
// (`ImageBitmap.close()`).

export const PREVIEW_BUDGET_BYTES = 150 * 1024 * 1024;

/** Decoded RGBA size of a bitmap. */
export const rgbaBytes = (width: number, height: number) => width * height * 4;

interface Entry<V> {
  value: V;
  bytes: number;
}

export class ByteLru<V> {
  private entries = new Map<string, Entry<V>>();
  private used = 0;
  private peak = 0;

  constructor(
    readonly budgetBytes: number,
    private readonly release: (value: V) => void,
  ) {}

  get usedBytes() {
    return this.used;
  }

  /** High-water mark since creation. */
  get peakBytes() {
    return this.peak;
  }

  get size() {
    return this.entries.size;
  }

  has(key: string) {
    return this.entries.has(key);
  }

  /** Returns the value and marks it most recently used. */
  get(key: string): V | undefined {
    const e = this.entries.get(key);
    if (!e) return undefined;
    this.entries.delete(key);
    this.entries.set(key, e);
    return e.value;
  }

  /**
   * Insert or replace, then evict least recently used entries until within
   * budget. An entry larger than the whole budget is still kept (alone), or the
   * preview would reload it forever.
   */
  set(key: string, value: V, bytes: number) {
    this.delete(key);
    this.evictUntilFits(bytes);
    this.entries.set(key, { value, bytes });
    this.used += bytes;
    this.peak = Math.max(this.peak, this.used);
  }

  delete(key: string) {
    const e = this.entries.get(key);
    if (!e) return;
    this.entries.delete(key);
    this.used -= e.bytes;
    this.release(e.value);
  }

  clear() {
    for (const key of [...this.entries.keys()]) this.delete(key);
  }

  private evictUntilFits(incoming: number) {
    for (const key of this.entries.keys()) {
      if (this.used + incoming <= this.budgetBytes) return;
      this.delete(key);
    }
  }
}
