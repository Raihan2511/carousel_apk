import { describe, expect, it } from "vitest";

import type { Project } from "../core/types";
import { emptyHistory, HISTORY_LIMIT, record, redoStep, undoStep } from "./history";

const project = (n: number): Project => ({
  schemaVersion: 1,
  id: "p",
  name: `v${n}`,
  aspect: "portrait4x5",
  slideCount: 3,
  background: { r: 255, g: 255, b: 255, a: 255 },
  layers: [],
});

const step = (n: number) => ({ label: `step ${n}`, before: project(n - 1), after: project(n) });

describe("history", () => {
  it("undo and redo walk the steps in order", () => {
    let h = record(record(emptyHistory, step(1)), step(2));

    const u2 = undoStep(h)!;
    expect(u2.label).toBe("step 2");
    expect(u2.project.name).toBe("v1");
    const u1 = undoStep(u2.history)!;
    expect(u1.project.name).toBe("v0");
    expect(undoStep(u1.history)).toBeNull();

    const r1 = redoStep(u1.history)!;
    expect(r1.label).toBe("step 1");
    expect(r1.project.name).toBe("v1");
    h = redoStep(r1.history)!.history;
    expect(h.past.map((e) => e.label)).toEqual(["step 1", "step 2"]);
    expect(redoStep(h)).toBeNull();
  });

  it("a new step clears what was undone", () => {
    const h = undoStep(record(record(emptyHistory, step(1)), step(2)))!.history;
    expect(h.future).toHaveLength(1);

    const after = record(h, { label: "other", before: project(1), after: project(9) });
    expect(after.future).toHaveLength(0);
    expect(redoStep(after)).toBeNull();
    expect(after.past.map((e) => e.label)).toEqual(["step 1", "other"]);
  });

  it(`keeps at most ${HISTORY_LIMIT} steps, dropping the oldest`, () => {
    let h = emptyHistory;
    for (let n = 1; n <= HISTORY_LIMIT + 5; n++) h = record(h, step(n));
    expect(h.past).toHaveLength(HISTORY_LIMIT);
    expect(h.past[0].label).toBe("step 6");
    expect(h.past[HISTORY_LIMIT - 1].label).toBe(`step ${HISTORY_LIMIT + 5}`);
  });

  it("never mutates the history it is given", () => {
    const h = record(emptyHistory, step(1));
    const frozen = { past: [...h.past], future: [...h.future] };
    undoStep(h);
    record(h, step(2));
    expect(h).toEqual(frozen);
  });
});
