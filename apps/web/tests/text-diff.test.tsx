import { i18n, startI18n } from "@alpacawork/i18n";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { FieldDiffList } from "../src/features/change-history/FieldDiffList";
import { readDiff } from "../src/features/reader/diff/diff-files";
import { TextDiff } from "../src/features/reader/diff/TextDiff";
import { buildFilesPatch, buildTextDiff } from "../src/features/reader/diff/text-diff";
import { chooseLook } from "../src/features/reader/viewer/viewer-look";
import { TestWorkspace, screenData } from "./fixtures";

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

  test("emits git headers for added, deleted, empty, and quoted paths that readDiff parses as structured files", () => {
    const oldFiles = new Map([
      ["removed.sh", "echo old\n"],
      ["docs/notes b/guide.md", "Old guide\n"],
    ]);
    const newFiles = new Map([
      ["references/canary.md", "# Canary\nReady\n"],
      ["empty.txt", ""],
      ["docs/notes b/guide.md", "New guide\n"],
    ]);
    const result = buildFilesPatch(oldFiles, newFiles);
    expect(result.patch).toContain("new file mode 100644\n--- /dev/null\n+++ b/references/canary.md");
    expect(result.patch).toContain("deleted file mode 100644\n--- a/removed.sh\n+++ /dev/null");
    expect(result.patch).toContain('diff --git "a/docs/notes b/guide.md" "b/docs/notes b/guide.md"');

    const parsed = readDiff(result.patch);
    expect(parsed.kind).toBe("files");
    if (parsed.kind !== "files") return;
    expect(parsed.files.map((f) => [f.path, f.change])).toEqual([
      ["removed.sh", "deleted"],
      ["docs/notes b/guide.md", "change"],
      ["references/canary.md", "new"],
      ["empty.txt", "new"],
    ]);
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

  test("pairs similar modified lines in multiline prose, folds unchanged runs, and keeps single-line gaps visible", () => {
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

    const folds = model.blocks.filter((b) => b.kind === "fold");
    expect(folds).toHaveLength(2);
    expect(folds[0]!.rows.length).toBeGreaterThanOrEqual(2);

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
    expect(model.blocks.some((b) => b.kind === "fold")).toBe(false);
    expect(model.changed).toBe(2);
  });
});

describe("TextDiff and FieldDiffList components", () => {
  beforeAll(async () => {
    await startI18n();
    await i18n.changeLanguage("en");
  });

  afterEach(() => {
    cleanup();
    chooseLook({ split: null, source: false });
  });

  test("expands a fold through LineRows, keeps its visible label as accessible name, and moves focus to the first revealed line", () => {
    const before = [
      "unchanged 1",
      "unchanged 2",
      "unchanged 3",
      "keep before",
      "use old limit",
      "keep after",
    ].join("\n");
    const after = [
      "unchanged 1",
      "unchanged 2",
      "unchanged 3",
      "keep before",
      "use new limit",
      "keep after",
    ].join("\n");

    const { container } = render(
      <FieldDiffList changes={[{ label: "policy", before, after }]} />,
    );
    const foldButton = container.querySelector<HTMLButtonElement>("button[data-line-band]");
    expect(foldButton).toBeTruthy();
    expect(foldButton?.getAttribute("aria-label")).toBeNull();
    expect(foldButton?.textContent).toContain("Show 3 unchanged lines");
    expect(container.textContent).not.toContain("unchanged 1");

    foldButton!.focus();
    fireEvent.click(foldButton!);
    expect(container.textContent).toContain("unchanged 1");
    expect(container.querySelector("button[data-line-band]")).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.getAttribute("data-line-id")).toBe("b0-r0");
    expect(document.activeElement?.textContent).toContain("unchanged 1");
  });

  test("collapses individually opened folds when toggling Changes only and reflects full state when all folds are opened", () => {
    const before = [
      "top 1",
      "top 2",
      "top 3",
      "before mid",
      "old rule",
      "after mid",
      "bottom 1",
      "bottom 2",
      "bottom 3",
    ].join("\n");
    const after = [
      "top 1",
      "top 2",
      "top 3",
      "before mid",
      "new rule",
      "after mid",
      "bottom 1",
      "bottom 2",
      "bottom 3",
    ].join("\n");

    const { container } = render(
      <FieldDiffList changes={[{ label: "policy", before, after }]} />,
    );

    const toggle = () => container.querySelector<HTMLButtonElement>("[data-text-diff-full-toggle]")!;
    const folds = () => container.querySelectorAll<HTMLButtonElement>("button[data-line-band]");

    expect(folds()).toHaveLength(2);
    expect(toggle().textContent).toBe("Show full text");

    // Open the first fold individually, then toggle Show full -> Changes only: both folds must collapse again.
    fireEvent.click(folds()[0]!);
    expect(folds()).toHaveLength(1);
    expect(toggle().textContent).toBe("Show full text");

    fireEvent.click(toggle());
    expect(folds()).toHaveLength(0);
    expect(toggle().textContent).toBe("Changes only");

    fireEvent.click(toggle());
    expect(folds()).toHaveLength(2);
    expect(toggle().textContent).toBe("Show full text");

    // Opening all folds individually switches the header toggle to Changes only.
    fireEvent.click(folds()[0]!);
    fireEvent.click(folds()[0]!);
    expect(folds()).toHaveLength(0);
    expect(toggle().textContent).toBe("Changes only");
  });

  test("omits redundant Added badges on pure-creation items while showing Added when paired with comparisons", () => {
    const pureCreation = render(
      <FieldDiffList
        changes={[
          { label: "text", before: null, after: "New check" },
          { label: "pass", before: null, after: "Passes criteria" },
        ]}
      />,
    );
    expect(pureCreation.container.querySelector("[data-change-diff-stats]")).toBeNull();
    pureCreation.unmount();

    const pureRecreation = render(
      <FieldDiffList variant="restore" changes={[{ label: "text", before: null, after: "New check" }]} />,
    );
    expect(pureRecreation.container.querySelector("[data-change-diff-stats], [data-change-diff-legend]")).toBeNull();
    pureRecreation.unmount();

    const mixedUpdate = render(
      <FieldDiffList
        changes={[
          { label: "text", before: "Old check", after: "New check" },
          { label: "command", before: null, after: "pnpm test:web" },
        ]}
      />,
    );
    const commandRow = mixedUpdate.container.querySelector('[data-change-diff-row="command"]');
    expect(commandRow?.querySelector("[data-change-diff-stats]")?.textContent).toContain("Added");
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

  test("renders multi-file automation code changes through UnifiedFileDiff with collapse, prose view, and source toggle", async () => {
    const before = JSON.stringify([{ path: "automation.ts", source: "export const n = 1;\n" }]);
    const after = JSON.stringify([
      { path: "automation.ts", source: "export const n = 2;\n" },
      { path: "notes.md", source: "# Notes\nUpdated rule\n" },
    ]);
    const { container } = render(
      <TestWorkspace data={screenData()}>
        <FieldDiffList
          changes={[
            { label: "limits", before: "1", after: "2" },
            { label: "code", before, after },
          ]}
        />
      </TestWorkspace>,
    );
    expect(container.querySelector('[data-change-diff-row="code"] [data-unified-diff]')).toBeNull();
    fireEvent.click(container.querySelector('[data-change-diff-row="code"] [data-diff-collapse]')!);

    const sections = container.querySelectorAll('[data-change-diff-row="code"] [data-diff-section]');
    expect(sections).toHaveLength(2);
    expect(container.querySelector('[data-change-diff-row="code"] [data-unified-diff]')?.textContent).toContain("export const n = 2;");
    await waitFor(() =>
      expect(container.querySelector('[data-change-diff-row="code"] [data-unified-diff]')?.textContent).toContain("Updated rule"),
    );
    // Prose-vs-source toggle is mounted in the shared header and switches the markdown file to code rows.
    const sourceBtn = container.querySelector<HTMLButtonElement>('[data-change-diff-row="code"] [data-diff-header] [role="group"] button[aria-pressed="false"]');
    expect(sourceBtn).toBeTruthy();
    fireEvent.click(sourceBtn!);
    await waitFor(() =>
      expect(container.querySelector('[data-change-diff-row="code"] [data-unified-diff]')?.textContent).toContain("# Notes"),
    );
  });
});
