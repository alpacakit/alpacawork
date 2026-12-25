import { describe, expect, test } from "vitest";
import { deliverableReference } from "@alpacawork/contract";
import { originalUrl } from "@/data/task-file-url";
import { deliverableMediumId, isMarkdownMediumId, parseDeliverableMediumId } from "@/domain/markdown";
import { deliverableAddress, viewerTarget } from "@/domain/viewer-target";
import {
  compareSlideSide,
  effectiveStatus,
  pairLook,
  resolveCompareBaseOptions,
  resolveDeliverableMediaSlides,
  resolveDeliverableView,
  type DeliverableComparisonPart,
  type DeliverablePartLike,
} from "@/features/reader/deliverable-view";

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
      parts: [desktopWhole, phoneWhole, headerChange],
      base: 1,
    });
    expect(explicitCompare.mode).toBe("compare");
    expect(explicitCompare.options).toEqual([]);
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
        { label: "desktop", status: "unchanged", from: desktopWhole, to: desktopWhole, diff: null },
        { label: "phone", status: "added", from: null, to: phoneWhole, diff: null, earlier: null },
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
      comparisonParts: [{ label: "desktop", status: "unchanged", from: desktopWhole, to: desktopWhole, diff: null }],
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

describe("comparison strip and pairLook", () => {
  const part = (label: string): DeliverablePartLike => ({ label, role: "whole", kind: "file", path: `${label}.png` });
  const pair = (
    label: string,
    status: DeliverableComparisonPart["status"],
    extra: Partial<DeliverableComparisonPart> = {},
  ): DeliverableComparisonPart => ({
    label,
    status,
    from: status === "added" ? null : part(label),
    to: status === "removed" ? null : part(label),
    diff: null,
    ...extra,
  });

  test("orders the strip changed, added, removed and folds unchanged, selecting the first changed part", () => {
    const earlierPart = part("returned");
    const comparisonParts: DeliverableComparisonPart[] = [
      pair("same", "unchanged"),
      pair("removed", "removed"),
      pair("changed", "changed"),
      pair("added", "added", { earlier: null }),
      pair("returned-same", "added", { earlier: { version: 1, same: true, part: earlierPart } }),
      pair("returned-changed", "added", { earlier: { version: 1, same: false, part: earlierPart } }),
    ];
    const view = resolveDeliverableView({
      requestedMode: "compare",
      version: { number: 2 },
      parts: [part("same"), part("changed"), part("added")],
      base: 1,
      comparisonParts,
    });
    expect(view.options.map(option => option.label)).toEqual(["changed", "returned-changed", "added", "removed"]);
    expect(view.unchangedOptions).toEqual([
      { label: "same", mark: null },
      { label: "returned-same", mark: "same" },
    ]);
    expect(view.noFileChanges).toBe(false);
    expect(view.selected).toBe("changed");
    expect(view.pair?.label).toBe("changed");
    expect(effectiveStatus("added", { same: true })).toBe("unchanged");
    expect(effectiveStatus("added", { same: false })).toBe("changed");
    expect(effectiveStatus("added", null)).toBe("added");

    const explicit = resolveDeliverableView({
      requestedMode: "compare",
      requestedPart: "returned-same",
      version: { number: 2 },
      parts: [part("same"), part("changed"), part("added")],
      base: 1,
      comparisonParts,
    });
    expect(explicit.selected).toBe("returned-same");
    expect(resolveDeliverableView({
      requestedMode: "whole",
      version: { number: 2 },
      parts: [part("same"), part("changed")],
      base: 1,
      comparisonParts,
    }).unchangedOptions).toEqual([]);

    const allUnchanged = resolveDeliverableView({
      requestedMode: "compare",
      version: { number: 2 },
      parts: [part("same")],
      base: 1,
      comparisonParts: [
        pair("same", "unchanged"),
        pair("returned-same", "added", { earlier: { version: 1, same: true, part: earlierPart } }),
      ],
    });
    expect(allUnchanged.noFileChanges).toBe(false);
  });

  test("pairLook decides each status's mark, headings, tags and content", () => {
    const from = 7, to = 8;
    const changed = pairLook(pair("x", "changed"), from, to);
    expect(changed).toMatchObject({
      mark: "changed", single: false,
      left: { version: 7, content: { kind: "part", version: 7 } },
      right: { version: 8, content: { kind: "part", version: 8 } },
    });

    const added = pairLook(pair("x", "added", { earlier: null }), from, to);
    expect(added.mark).toBe("added");
    expect(added.left).toMatchObject({ version: 7, content: { kind: "absent", version: 7 } });
    expect(added.right).toMatchObject({ version: 8, tag: { kind: "added", version: 8 }, content: { kind: "part", version: 8 } });

    const earlierPart = { label: "x", role: "whole" as const, kind: "file", path: "x-old.png" };
    const changedSince = pairLook(
      pair("x", "added", { earlier: { version: 10, same: false, part: earlierPart } }), 11, 12,
    );
    expect(changedSince.mark).toBe("changed");
    expect(changedSince.left).toMatchObject({
      version: 10, note: { kind: "absentIn", version: 11 },
      content: { kind: "part", version: 10, part: earlierPart },
    });
    expect(changedSince.right).toMatchObject({
      version: 12, tag: { kind: "changedSince", version: 10 }, content: { kind: "part", version: 12 },
    });

    const same = pair("x", "added", { earlier: { version: 10, same: true, part: earlierPart } });
    const sameLook = pairLook(same, 11, 12);
    expect(sameLook.mark).toBe("same");
    expect(sameLook.left).toMatchObject({
      version: 11, content: { kind: "absent", version: 11, sameAs: 10, showBeside: 10 },
    });
    expect(sameLook.right).toMatchObject({ version: 12, content: { kind: "part", version: 12 } });
    expect(sameLook.right?.tag).toBeUndefined();
    const beside = pairLook(same, 11, 12, { showBeside: true });
    expect(beside.left).toMatchObject({
      version: 10, note: { kind: "absentIn", version: 11 },
      content: { kind: "part", version: 10, part: earlierPart },
    });
    expect(beside.right).toMatchObject({ tag: { kind: "sameAs", version: 10 } });

    const removed = pairLook(pair("x", "removed"), from, to);
    expect(removed.mark).toBe("removed");
    expect(removed.left).toMatchObject({ version: 7, content: { kind: "part", version: 7 } });
    expect(removed.right).toMatchObject({
      version: 8, tag: { kind: "removed", version: 8 }, content: { kind: "absent", version: 8 },
    });

    const unchanged = pairLook(pair("x", "unchanged"), from, to);
    expect(unchanged).toMatchObject({
      mark: null, single: true, left: null,
      right: { version: 8, tag: { kind: "sameAs", version: 7 }, content: { kind: "part", version: 8 } },
    });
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

    const againstAddr = deliverableAddress("D12", { version: 4, mode: "compare", against: 1 });
    expect(viewerTarget(againstAddr)).toEqual({
      kind: "deliverable",
      id: "D12",
      version: 4,
      mode: "compare",
      against: 1,
    });
  });

  test("resolveCompareBaseOptions exposes previous, initial (v1), and all earlier versions only from v3 onward", () => {
    expect(resolveCompareBaseOptions(null)).toBeNull();
    expect(resolveCompareBaseOptions({ number: 1, based_on: null })).toBeNull();
    expect(resolveCompareBaseOptions({ number: 2, based_on: 1 })).toBeNull();
    expect(resolveCompareBaseOptions({ number: 3, based_on: 2 })).toEqual({
      previous: 2,
      initial: 1,
      all: [2, 1],
    });
    expect(resolveCompareBaseOptions({ number: 4, based_on: 3 })).toEqual({
      previous: 3,
      initial: 1,
      all: [3, 2, 1],
    });
    // A link can compare with a later version; the control has to be able to show it.
    expect(resolveCompareBaseOptions({ number: 3, based_on: 2 }, 5)?.all).toEqual([5, 2, 1]);
    expect(resolveCompareBaseOptions({ number: 4, based_on: 1 })).toEqual({
      previous: 1,
      initial: 1,
      all: [3, 2, 1],
    });
  });
});

describe("resolveDeliverableMediaSlides", () => {
  const formatVersion = (n: number) => `Version ${n}`;
  const clipWhole: DeliverablePartLike = { label: "demo", role: "whole", kind: "file", path: "demo.mp4" };

  test("emits current media part in frame scope and all media parts in stage scope, skipping non-media", () => {
    const view = resolveDeliverableView({
      requestedMode: "whole",
      version: { number: 2 },
      parts: [desktopWhole, guideWhole, clipWhole],
      base: 1,
    });
    const ngFor = (label: string) => label === "desktop"
      ? [{ id: "ng:1", x: 10, y: 10, w: 40, h: 20, label: "Clipped", tone: "ng" as const }]
      : [];

    const frameSlides = resolveDeliverableMediaSlides({
      id: "D12",
      version: 2,
      base: 1,
      title: "Screen",
      view,
      scope: "frame",
      formatVersion,
      currentNgAnnotations: ngFor,
    });
    expect(frameSlides.map(s => ({ key: s.key, path: s.path, hasAnnotations: !!s.annotations?.length }))).toEqual([
      { key: "whole:desktop", path: "desktop.png", hasAnnotations: true },
    ]);

    const stageSlides = resolveDeliverableMediaSlides({
      id: "D12",
      version: 2,
      base: 1,
      title: "Screen",
      view,
      scope: "stage",
      formatVersion,
      currentNgAnnotations: ngFor,
    });
    expect(stageSlides.map(s => ({ key: s.key, path: s.path }))).toEqual([
      { key: "whole:desktop", path: "desktop.png" },
      { key: "whole:demo", path: "demo.mp4" },
    ]);
  });

  test("emits change stack slides in change mode and focus or whole before/after pairs in compare mode", () => {
    const changeView = resolveDeliverableView({
      requestedMode: "change",
      version: { number: 2 },
      parts: [desktopWhole, headerChange, sidebarChange],
      base: 1,
    });
    const changeSlides = resolveDeliverableMediaSlides({
      id: "D12",
      version: 2,
      base: 1,
      title: "Screen",
      view: changeView,
      scope: "frame",
      formatVersion,
    });
    expect(changeSlides.map(s => s.key)).toEqual(["change:header", "change:sidebar"]);

    const compareView = resolveDeliverableView({
      requestedMode: "compare",
      version: { number: 2 },
      parts: [desktopWhole, headerChange],
      base: 1,
      comparisonParts: [{ label: "desktop", status: "changed", from: desktopWhole, to: desktopWhole, diff: null }],
    });
    const focusSlides = resolveDeliverableMediaSlides({
      id: "D12",
      version: 2,
      base: 1,
      title: "Screen",
      view: compareView,
      scope: "frame",
      formatVersion,
    });
    expect(focusSlides.map(s => ({ key: s.key, tones: s.annotations?.map(a => a.tone) ?? [] }))).toEqual([
      { key: "focus:header:from", tones: ["change"] },
      { key: "focus:header:to", tones: [] },
    ]);

    const wholeCompareSlides = resolveDeliverableMediaSlides({
      id: "D12",
      version: 2,
      base: 1,
      title: "Screen",
      view: compareView,
      scope: "frame",
      compareWhole: true,
      formatVersion,
    });
    expect(wholeCompareSlides.map(s => ({ key: s.key, tones: s.annotations?.map(a => a.tone) ?? [] }))).toEqual([
      { key: "compare:from:desktop", tones: [] },
      { key: "compare:to:desktop", tones: ["change"] },
    ]);

    expect(compareSlideSide("compare:from:desktop")).toBe("from");
    expect(compareSlideSide("compare:to:desktop")).toBe("to");
    expect(compareSlideSide("focus:header:from")).toBe("from");
    expect(compareSlideSide("focus:header:to")).toBe("to");
    expect(compareSlideSide("whole:desktop")).toBeNull();
    expect(compareSlideSide("change:header")).toBeNull();
  });

  test("stage compare lists the clicked side's version in order and keeps the clicked focus slide", () => {
    const phoneV1: DeliverablePartLike = { label: "phone", role: "whole", kind: "file", path: "phone-v1.png", ordinal: 1 };
    const phoneV2: DeliverablePartLike = { label: "phone", role: "whole", kind: "file", path: "phone.png" };
    const clipV1: DeliverablePartLike = { label: "clip", role: "whole", kind: "file", path: "clip-v1.mp4", ordinal: 2 };
    const clipV2: DeliverablePartLike = { label: "clip", role: "whole", kind: "file", path: "clip.mp4" };
    const noteV1: DeliverablePartLike = { label: "note", role: "whole", kind: "file", path: "note-v1.png", ordinal: 0 };
    const headerForPhone: DeliverablePartLike = {
      label: "header", role: "change", kind: "file", path: "header.png", source_label: "phone",
      area_x: 10, area_y: 20, area_w: 100, area_h: 40,
    };
    const comparisonParts: DeliverableComparisonPart[] = [
      { label: "phone", status: "changed", from: phoneV1, to: phoneV2, diff: null },
      { label: "clip", status: "unchanged", from: clipV1, to: clipV2, diff: null },
      { label: "note", status: "removed", from: noteV1, to: null, diff: null },
    ];
    const view = resolveDeliverableView({
      requestedMode: "compare",
      version: { number: 2 },
      parts: [phoneV2, clipV2, headerForPhone],
      base: 1,
      comparisonParts,
    });
    const ngFor = (label: string) => label === "phone"
      ? [{ id: "ng:1", x: 10, y: 20, w: 100, h: 40, label: "NG", tone: "ng" as const }]
      : [];
    const stageParams = {
      id: "D12", version: 2, base: 1, title: "Screen", view, scope: "stage" as const, formatVersion,
      currentNgAnnotations: ngFor, previousNgAnnotations: ngFor,
    };

    const fromSlides = resolveDeliverableMediaSlides({ ...stageParams, compareSide: "from", clickedSlideKey: "focus:header:from" });
    expect(fromSlides.map(slide => ({ key: slide.key, path: slide.path, src: slide.src }))).toEqual([
      { key: "compare:from:note", path: "note-v1.png", src: "/api/deliverables/D12/versions/1/parts/note" },
      { key: "focus:header:from", path: "phone-v1.png", src: "/api/deliverables/D12/versions/1/parts/phone" },
      { key: "compare:from:clip", path: "clip-v1.mp4", src: "/api/deliverables/D12/versions/1/parts/clip" },
    ]);
    expect(fromSlides[1]!.annotations?.map(annotation => annotation.id)).toEqual(["crop-focus:header"]);
    expect(fromSlides[1]!.alt).toBe("Screen · phone · Version 1");
    expect(fromSlides[2]!.alt).toBe("Screen · clip · Version 1");

    const toSlides = resolveDeliverableMediaSlides({ ...stageParams, compareSide: "to", clickedSlideKey: "focus:header:to" });
    expect(toSlides.map(slide => ({ key: slide.key, path: slide.path, src: slide.src }))).toEqual([
      { key: "focus:header:to", path: "header.png", src: "/api/deliverables/D12/versions/2/parts/header" },
      { key: "compare:to:clip", path: "clip.mp4", src: "/api/deliverables/D12/versions/2/parts/clip" },
    ]);
    expect(toSlides[0]!.alt).toBe("Screen · phone · Version 2");
    expect(toSlides[1]!.annotations ?? []).toEqual([]);

    const frameSlides = resolveDeliverableMediaSlides({ ...stageParams, scope: "frame", view });
    expect(frameSlides.map(slide => slide.key)).toEqual(["focus:header:from", "focus:header:to"]);
  });
});

describe("deliverableMediumId and originalUrl", () => {
  test("round-trips deliverable slide URL identities and rejects malformed tuples", () => {
    const id = deliverableMediumId("log:T1:L1", 2, 1);
    expect(parseDeliverableMediumId(id)).toEqual({ key: "log:T1:L1", occurrence: 2, slideIndex: 1 });
    expect(isMarkdownMediumId(id)).toBe(true);
    for (const bad of ['["R","deliverable",-1,0]', '["R","deliverable",0,-1]', '["","deliverable",0,0]', '["R","deliverable",0]']) {
      expect(parseDeliverableMediumId(bad)).toBeNull();
      expect(isMarkdownMediumId(bad)).toBe(false);
    }
  });

  test("originalUrl appends download=1 with ? for bare paths and & for query URLs", () => {
    expect(originalUrl("/api/deliverables/D1/v/2/part/desktop.png")).toBe("/api/deliverables/D1/v/2/part/desktop.png?download=1");
    expect(originalUrl("/api/tasks/T1/file?path=shot.png")).toBe("/api/tasks/T1/file?path=shot.png&download=1");
  });
});
