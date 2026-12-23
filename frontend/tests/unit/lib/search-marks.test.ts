import { describe, expect, it } from "vitest";

import type { SearchSegment } from "@/lib/api/types";
import { carryMarks } from "@/lib/search-marks";

const READ: SearchSegment[] = [
  { text: "soap", names: ["category"] },
  { text: " from ", names: [] },
  { text: "Tripoli", names: ["origin"] },
];

function marked(text: string, segments = READ): string {
  return carryMarks(segments, text)
    .map((segment) => (segment.names.length > 0 ? `[${segment.text}]` : segment.text))
    .join("");
}

describe("carryMarks", () => {
  it("changes nothing when the text is the one that was read", () => {
    expect(marked("soap from Tripoli")).toBe("[soap] from [Tripoli]");
  });

  it("always gives back exactly the text on screen", () => {
    for (const text of ["", "s", "soap from", "a soap from Tripoli", "صابون من Tripoli"]) {
      expect(
        carryMarks(READ, text)
          .map((segment) => segment.text)
          .join(""),
      ).toBe(text);
    }
  });

  it("keeps the marks before the cursor while more is typed after them", () => {
    expect(marked("soap from Tripoli under")).toBe("[soap] from [Tripoli] under");
  });

  it("grows the mark on the word still being typed", () => {
    expect(marked("soap from Tripolis")).toBe("[soap] from [Tripolis]");
  });

  it("moves later marks along with an edit in front of them", () => {
    expect(marked("olive soap from Tripoli")).toBe("olive [soap] from [Tripoli]");
  });

  it("shortens a mark with the word under it", () => {
    expect(marked("soap from Tripo")).toBe("[soap] from [Tripo]");
  });

  it("marks nothing before anything has been read", () => {
    expect(marked("soap", [])).toBe("soap");
  });
});
