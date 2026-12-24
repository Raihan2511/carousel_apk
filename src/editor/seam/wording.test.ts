import { describe, expect, it } from "vitest";

import { explain, sheetTitle } from "./wording";

describe("the export gate's words", () => {
  it("name what is on a cut", () => {
    expect(sheetTitle({ texts: 1, photos: 0, stuck: 0 })).toBe("1 text sits on a cut");
    expect(sheetTitle({ texts: 2, photos: 0, stuck: 0 })).toBe("2 texts sit on a cut");
    expect(sheetTitle({ texts: 0, photos: 1, stuck: 0 })).toBe("A face sits on a cut");
    expect(sheetTitle({ texts: 0, photos: 3, stuck: 0 })).toBe("Faces in 3 photos sit on a cut");
    expect(sheetTitle({ texts: 1, photos: 1, stuck: 0 })).toBe("Text and faces sit on a cut");
    expect(sheetTitle({ texts: 0, photos: 0, stuck: 0 })).toBe("Nothing on a cut");
  });

  it("say what Fix all does, and what it cannot", () => {
    expect(explain({ texts: 1, photos: 0, stuck: 0 })).toBe(
      "Part of it will land on the next slide or outside the picture. Fix all moves it just inside a slide.",
    );
    expect(explain({ texts: 0, photos: 1, stuck: 0 })).toBe(
      "A face in 1 photo will be split between two slides. Fix all shifts the photo a little.",
    );
    expect(explain({ texts: 0, photos: 1, stuck: 1 })).toMatch(/cannot be fixed for you/);
    expect(explain({ texts: 1, photos: 2, stuck: 1 })).toMatch(/moves the text and shifts the photos\. 1 cannot/);
    expect(explain({ texts: 0, photos: 0, stuck: 0 })).toBe("Everything is clear now.");
  });
});
