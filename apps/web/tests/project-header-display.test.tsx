import { expect, test } from "vitest";
import { PROJECT_LABEL_TRUNCATE_MIN, resolveProjectHeaderDisplay } from "../src/features/chrome/project-header-display";

test("a single project picks formal name, then alias, then truncates only while wide enough, then mark only", () => {
  const english = { label: "Synthetic development project", width: 244 };
  const japanese = { label: "業務ツールと開発基盤の刷新プロジェクト", width: 306 };
  const alias = { label: "基盤刷新", width: 56 };

  expect(resolveProjectHeaderDisplay(306, japanese, alias, "single")).toEqual({ stage: 1, label: japanese.label });
  expect(resolveProjectHeaderDisplay(160, japanese, alias, "single")).toEqual({ stage: 2, label: alias.label });
  expect(resolveProjectHeaderDisplay(56, japanese, alias, "single")).toEqual({ stage: 2, label: alias.label });
  expect(resolveProjectHeaderDisplay(55, japanese, alias, "single")).toEqual({ stage: 3, label: null });

  expect(resolveProjectHeaderDisplay(PROJECT_LABEL_TRUNCATE_MIN, english, undefined, "single")).toEqual({ stage: 2, label: english.label });
  expect(resolveProjectHeaderDisplay(PROJECT_LABEL_TRUNCATE_MIN - 1, english, undefined, "single")).toEqual({ stage: 3, label: null });
  expect(resolveProjectHeaderDisplay(70, { label: "Mobile", width: 56 }, undefined, "single")).toEqual({ stage: 1, label: "Mobile" });
});

test("all projects keeps its full, short, and mark stages without cutting a label", () => {
  const english = { label: "All projects", width: 89 };
  const japanese = { label: "すべてのプロジェクト", width: 160 };
  const compact = { label: "全プロジェクト", width: 98 };

  expect(resolveProjectHeaderDisplay(100, english, english, "all")).toEqual({ stage: 1, label: english.label });
  expect(resolveProjectHeaderDisplay(100, japanese, compact, "all")).toEqual({ stage: 2, label: compact.label });
  expect(resolveProjectHeaderDisplay(90, japanese, compact, "all")).toEqual({ stage: 3, label: null });
  expect(resolveProjectHeaderDisplay(88, english, english, "all")).toEqual({ stage: 3, label: null });
});
