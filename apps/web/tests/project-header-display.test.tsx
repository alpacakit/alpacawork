import { expect, test } from "vitest";
import { projectHeaderRegion, resolveProjectHeaderDisplay } from "../src/features/chrome/project-header-display";

const wide = { kind: "single" as const, region: 1 as const };
const medium = { kind: "single" as const, region: 2 as const };
const tight = { kind: "single" as const, region: 3 as const };

test("the heading width picks the three display bands", () => {
  expect(projectHeaderRegion(130)).toBe(1);
  expect(projectHeaderRegion(129)).toBe(2);
  expect(projectHeaderRegion(72)).toBe(2);
  expect(projectHeaderRegion(71)).toBe(3);
});

test("a wide header shows a fitting formal name, otherwise the fitting alias, or truncates the formal name without one", () => {
  const english = { label: "Synthetic development project", width: 244 };
  const japanese = { label: "業務ツールと開発基盤の刷新プロジェクト", width: 306 };
  const alias = { label: "基盤刷新", width: 56 };
  expect(resolveProjectHeaderDisplay(198, english, undefined, wide)).toEqual({ stage: 1, label: english.label });
  expect(resolveProjectHeaderDisplay(306, japanese, alias, wide)).toEqual({ stage: 1, label: japanese.label });
  expect(resolveProjectHeaderDisplay(160, japanese, alias, wide)).toEqual({ stage: 2, label: alias.label });
});

test("a medium header shows a fitting formal name, otherwise a fitting alias, otherwise truncates while readable width remains", () => {
  const english = { label: "Synthetic development project", width: 244 };
  const japanese = { label: "業務ツールと開発基盤の刷新プロジェクト", width: 306 };
  const alias = { label: "基盤刷新", width: 56 };
  expect(resolveProjectHeaderDisplay(120, { label: "Mobile web", width: 60 }, alias, medium)).toEqual({ stage: 1, label: "Mobile web" });
  expect(resolveProjectHeaderDisplay(56, japanese, alias, medium)).toEqual({ stage: 2, label: alias.label });
  expect(resolveProjectHeaderDisplay(55, japanese, alias, medium)).toEqual({ stage: 2, label: japanese.label });
  expect(resolveProjectHeaderDisplay(42, english, undefined, medium)).toEqual({ stage: 2, label: english.label });
  expect(resolveProjectHeaderDisplay(41, english, undefined, medium)).toEqual({ stage: 3, label: null });
  expect(resolveProjectHeaderDisplay(120, english, undefined, medium)).toEqual({ stage: 2, label: english.label });
});

test("a tight header shows only the mark, with no label cut mid-way", () => {
  const english = { label: "Synthetic development project", width: 244 };
  expect(resolveProjectHeaderDisplay(120, english, undefined, tight)).toEqual({ stage: 3, label: null });
  expect(resolveProjectHeaderDisplay(120, english, undefined, medium)).toEqual({ stage: 2, label: english.label });
});

test("all projects keeps its full, short, and mark stages without cutting a label", () => {
  const english = { label: "All projects", width: 89 };
  const japanese = { label: "すべてのプロジェクト", width: 160 };
  const compact = { label: "全プロジェクト", width: 98 };
  expect(resolveProjectHeaderDisplay(100, english, english, { kind: "all", region: 1 })).toEqual({ stage: 1, label: english.label });
  expect(resolveProjectHeaderDisplay(100, japanese, compact, { kind: "all", region: 1 })).toEqual({ stage: 2, label: compact.label });
  expect(resolveProjectHeaderDisplay(90, japanese, compact, { kind: "all", region: 1 })).toEqual({ stage: 3, label: null });
  expect(resolveProjectHeaderDisplay(88, english, english, { kind: "all", region: 1 })).toEqual({ stage: 3, label: null });
});
