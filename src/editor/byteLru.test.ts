import { describe, expect, it } from "vitest";

import { ByteLru } from "./byteLru";

describe("ByteLru", () => {
  it("evicts least recently used by bytes and releases what it drops", () => {
    const released: string[] = [];
    const lru = new ByteLru<string>(100, (v) => released.push(v));
    lru.set("a", "A", 40);
    lru.set("b", "B", 40);
    lru.get("a"); // b is now oldest
    lru.set("c", "C", 40);
    expect(released).toEqual(["B"]);
    expect([lru.has("a"), lru.has("b"), lru.has("c")]).toEqual([true, false, true]);
    expect(lru.usedBytes).toBe(80);
  });

  it("never exceeds the budget across many inserts", () => {
    const lru = new ByteLru<number>(150, () => {});
    for (let i = 0; i < 200; i++) {
      lru.set(`k${i}`, i, 7 + (i % 13) * 5);
      expect(lru.usedBytes).toBeLessThanOrEqual(150);
    }
    expect(lru.peakBytes).toBeLessThanOrEqual(150);
  });

  it("replacing a key releases the old value and recounts bytes", () => {
    const released: string[] = [];
    const lru = new ByteLru<string>(100, (v) => released.push(v));
    lru.set("t", "old", 30);
    lru.set("t", "new", 50);
    expect(released).toEqual(["old"]);
    expect(lru.usedBytes).toBe(50);
    expect(lru.get("t")).toBe("new");
  });

  it("keeps a single oversized entry alone instead of thrashing", () => {
    const released: string[] = [];
    const lru = new ByteLru<string>(100, (v) => released.push(v));
    lru.set("a", "A", 10);
    lru.set("huge", "H", 300);
    expect(released).toEqual(["A"]);
    expect(lru.size).toBe(1);
  });
});
