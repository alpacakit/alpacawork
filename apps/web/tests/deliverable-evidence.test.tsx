import { describe, expect, test } from "vitest";
import { collectAreaAnnotations, versionEvidence } from "@/features/reader/deliverable-evidence";

describe("deliverable-evidence part binding", () => {
  const checks = {
    id: "D12",
    items: [
      {
        task: "T1",
        item: "C1",
        text: "Header alignment",
        path: null,
        verdicts: [
          {
            kind: "ng" as const,
            seq: 1,
            version: 2,
            note: "Button spacing is uneven",
            at: "2026-12-15T12:00:00Z",
            preview: null,
            run_id: null,
            addressedBy: [],
            final: true,
            inEffect: true,
            evidence: [
              {
                deliverable: "D99",
                version: 1,
                name: "Review evidence",
                parts: [
                  {
                    label: "Header clip",
                    role: "change" as const,
                    kind: "file" as const,
                    path: "clip.png",
                    ref: null,
                    source_version: "D12@2",
                    source_label: "desktop",
                    area_x: 600,
                    area_y: 20,
                    area_w: 300,
                    area_h: 80,
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };

  test("returns NG area marks only for the measured part label", () => {
    const evidence = versionEvidence(checks, "D12", 2, "active");

    expect(evidence.annotationsForLabel("desktop")).toHaveLength(1);
    expect(evidence.annotationsForLabel("desktop")[0]?.label).toBe("Header clip");
    expect(evidence.annotationsForLabel("phone")).toEqual([]);
  });

  test("filters collectAreaAnnotations by targetPartLabel when source_label is present", () => {
    const verdicts = checks.items[0]!.verdicts;
    expect(collectAreaAnnotations(verdicts, "D12", "ng", 2, "desktop")).toHaveLength(1);
    expect(collectAreaAnnotations(verdicts, "D12", "ng", 2, "phone")).toEqual([]);
  });
});
