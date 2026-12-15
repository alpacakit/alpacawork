import { expect, test } from "vitest";
import { lineMatchesEvidence } from "../src/features/reader/deliverable-data";
import { collectAreaAnnotations, findTextEvidence } from "../src/features/reader/deliverable-evidence";

test("collectAreaAnnotations filters by subjectVersion when given instead of matching any version of the deliverable", () => {
  const verdicts = [
    {
      item: "C1",
      evidence: [
        {
          deliverable: "D10",
          version: 1,
          parts: [
            { label: "old-area", kind: "file", source_version: "D1@38", area_x: 0.1, area_y: 0.2, area_w: 0.3, area_h: 0.4 },
            { label: "current-area", kind: "file", source_version: "D1@52", area_x: 0.2, area_y: 0.3, area_w: 0.4, area_h: 0.5 },
            { label: "other-deliverable", kind: "file", source_version: "D2@52", area_x: 0.5, area_y: 0.5, area_w: 0.2, area_h: 0.2 },
            { label: "unversioned-area", kind: "file", source_version: null, area_x: 0.0, area_y: 0.0, area_w: 0.1, area_h: 0.1 },
          ],
        },
      ],
    },
  ];

  expect(collectAreaAnnotations(verdicts, "D1", "ng", 52).map(a => a.label)).toEqual([
    "current-area",
    "unversioned-area",
  ]);
  expect(collectAreaAnnotations(verdicts, "D1", "ng").map(a => a.label)).toEqual([
    "old-area",
    "current-area",
    "unversioned-area",
  ]);
});

test("lineMatchesEvidence matches exact or containing lines without false-matching short fragments like '-'", () => {
  const needles = ["- Avoid vague wording in the guide."];
  expect(lineMatchesEvidence("- Avoid vague wording in the guide.", needles)).toBe(true);
  expect(lineMatchesEvidence("  - Avoid vague wording in the guide.  ", needles)).toBe(true);
  expect(lineMatchesEvidence("Note: - Avoid vague wording in the guide. (see section 2)", needles)).toBe(true);
  expect(lineMatchesEvidence("-", needles)).toBe(false);
  expect(lineMatchesEvidence("guide.", needles)).toBe(false);
  expect(lineMatchesEvidence("", needles)).toBe(false);
});

test("findTextEvidence scopes source_version-bound excerpts to the matching subject version", () => {
  const verdicts = [
    {
      item: "C1",
      evidence: [
        {
          deliverable: "D10",
          version: 1,
          parts: [
            { label: "excerpt", kind: "file", path: "excerpt.txt", source_version: "D1@2" },
          ],
        },
      ],
    },
  ];

  expect(findTextEvidence(verdicts, "ng", "D1", 2)?.excerptUrl).toBe("/api/deliverables/D10/versions/1/parts/excerpt");
  expect(findTextEvidence(verdicts, "ng", "D1", 3)).toBeNull();
  expect(findTextEvidence(verdicts, "ng", "D3", 1)).toBeNull();
});
