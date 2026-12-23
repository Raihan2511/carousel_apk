import { defineConfig, devices } from "@playwright/test";

// T3 preview/export parity (plan §8, P0-12): `pnpm test:parity`.
// The dev server serves parity.html; the spec renders each fixture project in
// carousel-core (cargo example) and in Konva, then compares. It also serves
// editor.html, the real editor driven by touch in e2e/editor-touch.spec.ts.
const PORT = 1430;

export default defineConfig({
  testDir: "e2e",
  // cargo serialises builds anyway, and the core render can be slow the first time.
  workers: 1,
  fullyParallel: false,
  timeout: 10 * 60 * 1000,
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${PORT}`,
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        // Same pixels on every machine: no display profile, no GPU raster.
        launchOptions: { args: ["--force-color-profile=srgb", "--disable-gpu"] },
      },
    },
  ],
  webServer: {
    command: `pnpm wasm && pnpm exec vite --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}/parity.html`,
    reuseExistingServer: !process.env.CI,
    timeout: 5 * 60 * 1000,
  },
});
