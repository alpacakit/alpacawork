import { describe, expect, test } from "vitest";
import { deliverableReference } from "@alpacawork/contract";
import { deliverableAddress, viewerTarget } from "@/domain/viewer-target";
import { resolveDeliverableView, type DeliverablePartLike } from "@/features/reader/deliverable-view";

const desktopWhole: DeliverablePartLike = {
  label: "desktop",
  role: "whole",
  kind: "file",
  path: "desktop.png",
};

const phoneWhole: DeliverablePartLike = {
  label: "phone",
  role: "whole",
  kind: "file",
  path: "phone.png",
};

const headerChange: DeliverablePartLike = {
  label: "header",
  role: "change",
  kind: "file",
  path: "header.png",
  source_label: "desktop",
  area_x: 600,
  area_y: 20,
  area_w: 320,
  area_h: 90,
};

const sidebarChange: DeliverablePartLike = {
  label: "sidebar",
  role: "change",
  kind: "file",
  path: "sidebar.png",
  source_label: "desktop",
  area_x: 10,
  area_y: 140,
  area_w: 220,
  area_h: 160,
};

const guideWhole: DeliverablePartLike = {
  label: "guide",
  role: "whole",
  kind: "file",
  path: "guide.md",
};

describe("resolveDeliverableView", () => {
  test("defaults to change when change parts exist, whole when only whole parts exist, and compare when against is given", () => {
    const withChange = resolveDeliverableView({
      version: { number: 2 },
      parts: [desktopWhole, headerChange, sidebarChange],
      base: 1,
    });
    expect(withChange.mode).toBe("change");
    expect(withChange.availableModes).toEqual(["change", "whole", "compare"]);
    expect(withChange.visibleChangeParts.map(p => p.label)).toEqual(["header", "sidebar"]);

    const wholeOnly = resolveDeliverableView({
      version: { number: 2 },
      parts: [guideWhole],
      base: 1,
    });
    expect(wholeOnly.mode).toBe("whole");
    expect(wholeOnly.available.change).toBe(false);
    expect(wholeOnly.availableModes).toEqual(["whole", "compare"]);

    const explicitCompare = resolveDeliverableView({
      against: 1,
      version: { number: 2 },
      parts: [desktopWhole, headerChange],
      base: 1,
    });
    expect(explicitCompare.mode).toBe("compare");
  });

  test("honors explicit part and requested mode, and falls back in change -> compare -> whole order", () => {
    const wholePartRef = resolveDeliverableView({
      requestedPart: "desktop",
      version: { number: 2 },
      parts: [desktopWhole, phoneWhole, headerChange],
      base: 1,
    });
    expect(wholePartRef.mode).toBe("whole");
    expect(wholePartRef.selected).toBe("desktop");
    expect(wholePartRef.preferWholeCompare).toBe(true);

    const changePartRef = resolveDeliverableView({
      requestedPart: "sidebar",
      version: { number: 2 },
      parts: [desktopWhole, headerChange, sidebarChange],
      base: 1,
    });
    expect(changePartRef.mode).toBe("change");
    expect(changePartRef.visibleChangeParts.map(p => p.label)).toEqual(["sidebar"]);
    expect(changePartRef.selected).toBe("sidebar");

    const fallbackToCompare = resolveDeliverableView({
      requestedMode: "change",
      version: { number: 2 },
      parts: [desktopWhole],
      base: 1,
    });
    expect(fallbackToCompare.mode).toBe("compare");

    const fallbackToWhole = resolveDeliverableView({
      requestedMode: "compare",
      version: { number: 1 },
      parts: [desktopWhole],
      base: null,
    });
    expect(fallbackToWhole.mode).toBe("whole");
  });

  test("builds focus comparisons against the matching base whole image and skips unlinked or missing bases", () => {
    const unlinkedChange: DeliverablePartLike = {
      label: "note",
      role: "change",
      kind: "file",
      path: "note.png",
    };
    const resolved = resolveDeliverableView({
      requestedMode: "compare",
      version: { number: 2 },
      parts: [desktopWhole, phoneWhole, headerChange, sidebarChange, unlinkedChange],
      base: 1,
      comparisonParts: [
        { label: "desktop", from: desktopWhole, to: desktopWhole, diff: null },
        { label: "phone", from: null, to: phoneWhole, diff: null },
      ],
    });
    expect(resolved.focusComparisons.map(fc => ({ label: fc.label, source: fc.sourceLabel, crop: fc.crop }))).toEqual([
      { label: "header", source: "desktop", crop: { x: 600, y: 20, w: 320, h: 90 } },
      { label: "sidebar", source: "desktop", crop: { x: 10, y: 140, w: 220, h: 160 } },
    ]);

    const narrowed = resolveDeliverableView({
      requestedMode: "compare",
      requestedPart: "header",
      version: { number: 2 },
      parts: [desktopWhole, headerChange, sidebarChange],
      base: 1,
      comparisonParts: [{ label: "desktop", from: desktopWhole, to: desktopWhole, diff: null }],
    });
    expect(narrowed.focusComparisons.map(fc => fc.label)).toEqual(["header"]);
    expect(narrowed.pair?.label).toBe("desktop");
  });

  test("projects both NG and change area marks only onto the measured whole part, and omits change marks when disabled", () => {
    const resolved = resolveDeliverableView({
      version: { number: 2 },
      parts: [desktopWhole, phoneWhole, headerChange, sidebarChange],
      base: 1,
    });
    const ngFor = (label: string) => label === "desktop"
      ? [{ id: "ng:1", x: 10, y: 10, w: 40, h: 20, label: "NG clip", tone: "ng" as const }]
      : [];
    expect(resolved.annotationsFor(desktopWhole, ngFor).map(a => `${a.tone}:${a.label}`)).toEqual([
      "ng:NG clip",
      "change:header",
      "change:sidebar",
    ]);
    expect(resolved.annotationsFor(desktopWhole, ngFor, { includeChangeMarks: false }).map(a => `${a.tone}:${a.label}`)).toEqual([
      "ng:NG clip",
    ]);
    expect(resolved.annotationsFor(phoneWhole, ngFor)).toEqual([]);
    expect(resolved.annotationsFor(headerChange, ngFor)).toEqual([]);
  });
});

describe("deliverableAddress and deliverableReference", () => {
  test("round-trips explicit show mode across whole, change, and compare", () => {
    for (const mode of ["whole", "change", "compare"] as const) {
      const address = deliverableAddress("D12", { version: 2, part: "desktop", mode });
      expect(viewerTarget(address)).toEqual({ kind: "deliverable", id: "D12", version: 2, part: "desktop", mode });
      expect(deliverableReference(`deliverable:D12@2#desktop?show=${mode}`)).toEqual({
        id: "D12",
        version: 2,
        against: undefined,
        part: "desktop",
        show: mode,
      });
    }
    expect(deliverableReference("deliverable:D12@1..2")).toEqual({
      id: "D12",
      against: 1,
      version: 2,
      part: undefined,
      show: "compare",
    });
    expect(deliverableReference("deliverable:D12@2?show=unknown")).toBeNull();
  });
});
