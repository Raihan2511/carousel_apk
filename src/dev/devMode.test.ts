// Dev mode: seven quick taps on the Projects title toggle it, and it is
// remembered across launches.

import { afterEach, describe, expect, it, vi } from "vitest";

function fakeStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("dev mode", () => {
  it("toggles on the seventh quick tap and is remembered", async () => {
    const storage = fakeStorage();
    vi.stubGlobal("localStorage", storage);
    vi.resetModules();
    const dev = await import("./devMode");

    for (let i = 0; i < dev.DEV_TAPS - 1; i++) expect(dev.tapTitle(i * 300)).toBe(false);
    expect(dev.useDevMode.getState().on).toBe(false);
    expect(dev.tapTitle((dev.DEV_TAPS - 1) * 300)).toBe(true);
    expect(dev.useDevMode.getState().on).toBe(true);

    vi.resetModules();
    const again = await import("./devMode");
    expect(again.useDevMode.getState().on).toBe(true);
  });

  it("slow taps start counting again", async () => {
    vi.stubGlobal("localStorage", fakeStorage());
    vi.resetModules();
    const dev = await import("./devMode");
    for (let i = 0; i < dev.DEV_TAPS * 2; i++) expect(dev.tapTitle(i * 2000)).toBe(false);
    expect(dev.useDevMode.getState().on).toBe(false);
  });
});
