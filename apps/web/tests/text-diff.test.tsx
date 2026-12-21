import { i18n, startI18n } from "@alpacawork/i18n";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { TextDiff } from "../src/features/reader/diff/TextDiff";
import { buildFilesPatch, buildTextDiff } from "../src/features/reader/diff/text-diff";

describe("buildFilesPatch", () => {
  test("creates a unified git patch for changed files and skips unchanged ones", () => {
    const oldFiles = new Map([
      ["main.ts", "const x = 1;\n"],
      ["same.ts", "export const y = 2;\n"],
    ]);
    const newFiles = new Map([
      ["main.ts", "const x = 2;\n"],
      ["same.ts", "export const y = 2;\n"],
      ["added.ts", "export const z = 3;\n"],
    ]);
    const result = buildFilesPatch(oldFiles, newFiles);
    expect(result.added).toBe(2);
    expect(result.removed).toBe(1);
    expect(result.patch).toContain("diff --git a/main.ts b/main.ts");
    expect(result.patch).toContain("diff --git a/added.ts b/added.ts");
    expect(result.patch).not.toContain("same.ts");
  });
});

describe("buildTextDiff", () => {
  test("classifies empty, whole additions, whole removals, and atomic replacements", () => {
    expect(buildTextDiff(null, null)).toEqual({ kind: "empty" });
    expect(buildTextDiff("", "")).toEqual({ kind: "empty" });

    const added = buildTextDiff(null, "Line 1\nLine 2");
    expect(added).toMatchObject({ kind: "whole", side: "add", lines: ["Line 1", "Line 2"] });

    const removed = buildTextDiff("Only line", null);
    expect(removed).toMatchObject({ kind: "whole", side: "del", lines: ["Only line"] });

    expect(buildTextDiff("Version 2", "Version 3", { atomic: true })).toEqual({
      kind: "replace",
      before: "Version 2",
      after: "Version 3",
    });
    expect(buildTextDiff("A", "B")).toEqual({
      kind: "replace",
      before: "A",
      after: "B",
    });
  });

  test("highlights changed words inline for single-line Japanese and English edits", () => {
    const ja = buildTextDiff(
      "変えた画面を PC とスマホの両方の幅で実際に操作して確かめてある",
      "変えた画面を PC とスマホ（360px・412px）の両方で実際に操作して確かめてある",
    );
    expect(ja.kind).toBe("inline");
    if (ja.kind !== "inline") return;
    expect(ja.truncated).toBe(false);
    expect(ja.pieces.some((p) => p.kind === "add" && p.text.includes("360px"))).toBe(true);
    expect(ja.pieces.some((p) => p.kind === "same" && p.text.includes("変えた画面を"))).toBe(true);

    const longPrefix = "あ".repeat(140);
    const longSuffix = "い".repeat(140);
    const longInline = buildTextDiff(`${longPrefix}変更前の語句${longSuffix}`, `${longPrefix}変更後の語句${longSuffix}`);
    expect(longInline.kind).toBe("inline");
    if (longInline.kind !== "inline") return;
    expect(longInline.truncated).toBe(true);
    expect(longInline.excerptPieces.some((p) => p.kind === "gap")).toBe(true);
  });

  test("pairs similar modified lines in multiline prose, folds long unchanged runs with Markdown headings, and keeps single-line gaps visible", () => {
    const before = [
      "## 基本方針",
      "- ルール1",
      "- ルール2",
      "- ルール3",
      "- ルール4",
      "## レビューとマージ",
      "- 作業ブランチから PR を出す",
      "- 往復上限は最大3回を目安とする",
      "- マージ後にブランチを消す",
      "- テスト結果を確認する",
      "- 記録を残す",
    ].join("\n");
    const after = [
      "## 基本方針",
      "- ルール1",
      "- ルール2",
      "- ルール3",
      "- ルール4",
      "## レビューとマージ",
      "- 作業ブランチから PR を出す",
      "- 往復上限は最大6回を上限とする",
      "- マージ後にブランチを消す",
      "- テスト結果を確認する",
      "- 記録を残す",
    ].join("\n");

    const model = buildTextDiff(before, after);
    expect(model.kind).toBe("lines");
    if (model.kind !== "lines") return;

    expect(model.changed).toBe(1);
    expect(model.added).toBe(0);
    expect(model.removed).toBe(0);
    expect(model.hasFolds).toBe(true);

    const folds = model.blocks.filter((b) => b.kind === "fold");
    expect(folds).toHaveLength(2);
    expect(folds[0]!.heading).toBe("レビューとマージ");
    expect(folds[0]!.rows.length).toBeGreaterThanOrEqual(2);
    // Trailing fold has no following change, so it carries no section heading.
    expect(folds[1]!.heading).toBeNull();

    const changeRow = model.blocks
      .flatMap((b) => (b.kind === "lines" ? b.rows : []))
      .find((r) => r.kind === "change");
    expect(changeRow?.kind).toBe("change");
    if (changeRow?.kind === "change") {
      expect(changeRow.pieces.filter((p) => p.kind !== "same").map((p) => [p.kind, p.text])).toEqual([
        ["del", "3"],
        ["add", "6"],
        ["del", "目安"],
        ["add", "上限"],
      ]);
    }
  });

  test("does not create a fold band for a single unchanged line between changes and ignores trailing newline mismatch", () => {
    const before = "line 1\nline 2\nline 3\nline 4\nline 5";
    const after = "line 1 changed\nline 2\nline 3\nline 4\nline 5 changed\n";
    const model = buildTextDiff(before, after);
    expect(model.kind).toBe("lines");
    if (model.kind !== "lines") return;
    // Lines 2 and 4 are context (distance 1); line 3 alone would be a 1-line gap, so it stays visible without folding.
    expect(model.hasFolds).toBe(false);
    expect(model.changed).toBe(2);
  });
});

describe("TextDiff component", () => {
  beforeAll(async () => {
    await startI18n();
    await i18n.changeLanguage("en");
  });

  afterEach(cleanup);

  test("expands folded unchanged blocks individually and supports showAll", () => {
    const before = [
      "## Intro",
      "unchanged 1",
      "unchanged 2",
      "unchanged 3",
      "## Rules",
      "keep before",
      "use old limit",
      "keep after",
    ].join("\n");
    const after = [
      "## Intro",
      "unchanged 1",
      "unchanged 2",
      "unchanged 3",
      "## Rules",
      "keep before",
      "use new limit",
      "keep after",
    ].join("\n");

    const model = buildTextDiff(before, after);
    const { container, rerender } = render(<TextDiff model={model} />);
    const foldButton = container.querySelector<HTMLButtonElement>("[data-text-diff-fold]");
    expect(foldButton).toBeTruthy();
    expect(foldButton?.textContent).toContain("Rules");
    expect(container.textContent).not.toContain("unchanged 1");

    fireEvent.click(foldButton!);
    expect(container.textContent).toContain("unchanged 1");
    expect(container.querySelector("[data-text-diff-fold]")).toBeNull();

    // Fresh model with showAll renders all rows immediately without fold buttons.
    rerender(<TextDiff model={buildTextDiff(before, after)} showAll />);
    expect(container.querySelector("[data-text-diff-fold]")).toBeNull();
    expect(container.textContent).toContain("unchanged 1");
  });

  test("folds long whole additions and expands on click", () => {
    const longText = Array.from({ length: 10 }, (_, i) => `Line ${i + 1}`).join("\n");
    const model = buildTextDiff(null, longText);
    const { container } = render(<TextDiff model={model} />);
    expect(container.textContent).toContain("Line 6");
    expect(container.textContent).not.toContain("Line 10");

    const toggle = container.querySelector<HTMLButtonElement>("[data-text-diff-whole-toggle]")!;
    expect(toggle.textContent).toContain("4");
    fireEvent.click(toggle);
    expect(container.textContent).toContain("Line 10");
  });
});
