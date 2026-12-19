import { expect, test } from "vitest";
import { resolveProjectHeaderDisplay } from "../src/features/chrome/project-header-display";

test("a project label uses the longest fitting name and falls back to the mark", () => {
  const full = { label: "業務ツールと開発基盤の刷新プロジェクト", width: 306 };
  const alias = { label: "基盤刷新", width: 56 };
  expect(resolveProjectHeaderDisplay(306, full, alias)).toEqual({ stage: 1, label: full.label });
  expect(resolveProjectHeaderDisplay(305, full, alias)).toEqual({ stage: 2, label: alias.label });
  expect(resolveProjectHeaderDisplay(56, full, alias)).toEqual({ stage: 2, label: alias.label });
  expect(resolveProjectHeaderDisplay(55, full, alias)).toEqual({ stage: 3, label: null });
  expect(resolveProjectHeaderDisplay(120, full)).toEqual({ stage: 3, label: null });
});

test("all projects keeps the full label whenever it fits in the current language", () => {
  const english = { label: "All projects", width: 89 };
  const japanese = { label: "すべてのプロジェクト", width: 160 };
  const compact = { label: "全プロジェクト", width: 98 };
  expect(resolveProjectHeaderDisplay(100, english)).toEqual({ stage: 1, label: english.label });
  expect(resolveProjectHeaderDisplay(100, japanese, compact)).toEqual({ stage: 2, label: compact.label });
  expect(resolveProjectHeaderDisplay(90, japanese, compact)).toEqual({ stage: 3, label: null });
});
