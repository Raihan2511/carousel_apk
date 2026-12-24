// Writes every built template and a few Photo dumps as project files for the
// core's checker. Only runs under `pnpm check:templates` (TEMPLATE_OUT).

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, it } from "vitest";

import { initGeometrySync } from "../core/geometry";
import type { Aspect, Project } from "../core/types";
import { buildTemplate, photoSlots } from "./build";
import { TEMPLATES } from "./catalog";
import { dumpVariants } from "./dumpLayouts";
import { testPhotos } from "./testPhotos";

const OUT = process.env.TEMPLATE_OUT;
const ASPECTS: readonly Aspect[] = ["portrait3x4", "portrait4x5", "square"];
const DUMP_SIZES = [5, 6, 7, 9, 12, 16, 20];

describe.runIf(OUT)("export for check:templates", () => {
  beforeAll(() => {
    initGeometrySync(readFileSync(new URL("../wasm/pkg/carousel_wasm_bg.wasm", import.meta.url)));
    mkdirSync(OUT!, { recursive: true });
  });
  const write = (name: string, p: Project) => writeFileSync(path.join(OUT!, `${name}.json`), JSON.stringify(p));

  it("templates", () => {
    for (const aspect of ASPECTS) {
      for (const spec of TEMPLATES) {
        write(`${spec.id}-${aspect}`, buildTemplate(spec, aspect, testPhotos(Math.max(1, photoSlots(spec)))));
      }
    }
  });

  it("photo dumps", () => {
    for (const aspect of ASPECTS) {
      for (const n of DUMP_SIZES) {
        dumpVariants(testPhotos(n), aspect, 1).forEach((v, i) => write(`dump${n}-${i}-${aspect}`, v.project));
      }
    }
  });
});
