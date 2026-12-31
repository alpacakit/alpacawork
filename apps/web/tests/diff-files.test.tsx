import { renderToStaticMarkup } from "react-dom/server";
import { summarizeDiffFiles } from "@alpacawork/contract/report-diff";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { startI18n, i18n } from "@alpacawork/i18n";
import { formatReportDiff, reportDiffHead, type ReportDiff } from "@alpacawork/contract/report-diff";
import type { TaskDetail } from "../src/data/types";
import { MarkdownBody } from "../src/features/reader/MarkdownBody";
import { diffDocument, UnifiedFileDiff } from "../src/features/reader/diff/DiffPages";
import { codeRows, groupFiles, proseChanges, proseRows, readFilePatch, readDiff, sideBySide } from "../src/features/reader/diff/diff-files";
import { describeDiff } from "../src/features/reader/diff/diff-source";
import type { StructuredDiffDocument } from "../src/features/reader/diff/diff-types";
import { excerpt, wordChanges } from "../src/features/reader/diff/word-changes";
import { surfacesOf } from "../src/state/history-step";
import { viewerTarget } from "../src/domain/viewer-target";
import { queryClient } from "../src/data/query-client";
import { useViewStore } from "../src/state/view-store";
import { chooseLook } from "../src/features/reader/viewer/viewer-look";
import { TestWorkspace, dto, screenData, tree } from "./fixtures";


beforeAll(async () => { startI18n(); await i18n.changeLanguage("en"); });
afterEach(() => { cleanup(); queryClient.clear(); vi.restoreAllMocks(); useViewStore.setState({ view: null }); });

// Fictional seed text keeps Japanese word-diff boundaries and long-paragraph elision.
const BEFORE = "図鑑の見本は架空の植物を描いた。" + "葉の色は青と緑を交互に並べ、花の形は丸と星で区別する。見本番号を説明の先頭に添え、初めて読む人が図と本文を読み比べられるようにする。図の並びは catalog.md に載せる。";
const ADDED = "最初のページは、架空の見本を guide.md の順番に読み比べる。";
const AFTER = BEFORE.slice(0, 14) + ADDED + BEFORE.slice(14);

test("a sentence added to a long Japanese paragraph is the only colour, the rest of the paragraph cut to … around it", () => {
  const pieces = excerpt(wordChanges(BEFORE, AFTER), 20);
  expect(pieces.filter(piece => piece.kind === "add" || piece.kind === "del")).toEqual([{ kind: "add", text: ADDED }]);
  // Before it, the paragraph's start is short enough to stay; after it, only 20 letters and then …
  expect(pieces.at(-1)).toEqual({ kind: "gap" });
  expect(pieces.map(piece => piece.kind === "gap" ? "…" : piece.text).join("")).toBe(AFTER.slice(0, 14 + ADDED.length + 20) + "…");
  // A changed word in the middle is the removed word and the added word, the shared words around them untouched.
  expect(wordChanges("方針は AGENTS.md より優先する。", "方針は CLAUDE.md より優先する。").filter(piece => piece.kind !== "same"))
    .toEqual([{ kind: "del", text: "AGENTS" }, { kind: "add", text: "CLAUDE" }]);
});

test("lines that only stand where others were removed are not coloured as one changed paragraph", () => {
  // A heading and a sentence removed, an unrelated paragraph and a new heading added.
  const rows = [{ kind: "del", text: "## 図鑑" }, { kind: "del", text: "載せる植物は、架空の見本の一覧で種類ごとに指定する。" },
    { kind: "add", text: "読み始めは、図の番号の確認から葉の色を比べるところまでを guide.md に従って進める。" },
    { kind: "add", text: "載せる植物は、架空の見本の一覧で種類ごとに指定し、無ければ番号を使う。" },
    { kind: "add", text: "## 種類ごとに植物を指定する" }] as const;
  const changes = proseChanges(rows).map(change => change.pieces.filter(piece => piece.kind !== "same" && piece.kind !== "gap").map(piece => piece.kind));
  // The heading is removed alone; the new paragraph is added alone; the sentence that changed is the one coloured by its words.
  expect(changes).toEqual([["del"], ["add"], ["del", "add"], ["add"]]);
  expect(proseChanges(rows)[0]!.pieces).toEqual([{ kind: "del", text: "## 図鑑" }]);
});

test("a paragraph too large to compare by words is one change, quickly", () => {
  const a = Array.from({ length: 4000 }, (_, i) => `語${i}、`).join(""), b = Array.from({ length: 4000 }, (_, i) => `字${i}。`).join("");
  const started = performance.now();
  const pieces = wordChanges(a, b);
  expect(performance.now() - started).toBeLessThan(1000);
  expect(pieces.map(piece => piece.kind)).toEqual(["del", "add"]);
  expect(pieces.map(piece => piece.text)).toEqual([a, b]);
});

const patchOf = (path: string, rows: string[], head = "") => `diff --git a/${path} b/${path}\n${head}--- ${head ? "/dev/null" : `a/${path}`}\n+++ b/${path}\n` +
  `@@ -${head ? "0,0" : `1,${rows.filter(row => !row.startsWith("+")).length}`} +1,${rows.filter(row => !row.startsWith("-")).length} @@\n${rows.join("\n")}\n`;
const REPORT: ReportDiff = {
  source: { command: "git -C /r diff 333333333..sample/catalog-guide", repo: "/r", base: { sha: "a".repeat(40), written: "333333333" },
    head: { sha: "b".repeat(40), written: "sample/catalog-guide" }, paths: [] },
  commits: null,
  files: [
    { path: "catalog/plants/catalog.md", oldPath: null, change: "modified", added: 1, deleted: 1, kept: true },
    { path: "catalog/plants/guide.md", oldPath: null, change: "added", added: 2, deleted: 0, kept: true },
    { path: "catalog/plants/big data.md", oldPath: null, change: "added", added: 9000, deleted: 0, kept: false },
  ],
  patch: patchOf("catalog/plants/catalog.md", ["-" + BEFORE, "+" + AFTER]) +
    patchOf("catalog/plants/guide.md", ["+# Setup", "+Read the fictional sample first."], "new file mode 100644\n"),
};
const PLAIN = patchOf("src/a.ts", ["-const a = 1;", "+const a = 2;"]);

test.each([
  ["numbered", PLAIN, [["1", "−"], ["1", "+"]]],
  ["headerless", "-const a = 1;\n+const a = 2;", [["−"], ["+"]]],
] as const)("%s diff viewers keep gutter text out of selected code", (_kind, patch, gutter) => {
  const doc = diffDocument(patch, "file.diff", text => text);
  const body = doc.kind === "pages" ? doc.pages[0]!.body({ split: false, source: true, wrap: true }) : doc.content;
  const { container } = render(<TestWorkspace data={screenData(tree())}>
    <div>{body}</div>
    <UnifiedFileDiff onFollow={() => {}} diff={patch} fileName="pr.diff" split={false} showSource full />
  </TestWorkspace>);
  const groups = [...container.querySelectorAll("[data-line-rows]")];
  expect(groups).toHaveLength(2);
  for (const group of groups) {
    const changed = [...group.querySelectorAll("[data-line=del], [data-line=add]")];
    expect(changed.map(row => [...row.querySelectorAll(":scope > .select-none")]
      .map(cell => cell.textContent).filter(Boolean))).toEqual(gutter);
    expect(changed.map(row => [...row.children].filter(cell => !cell.classList.contains("select-none"))
      .map(cell => cell.textContent))).toEqual([["const a = 1;"], ["const a = 2;"]]);
  }
});

test("an offscreen diff file has its rows and their review highlight", async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("const a = 2;"));
  const patch = Array.from({ length: 6 }, (_, index) => PLAIN.replaceAll("a.ts", `file-${index}.ts`)).join("");
  const { container } = render(<TestWorkspace data={screenData(tree({ tasks: [dto()] }))}>
    <UnifiedFileDiff onFollow={() => {}} diff={patch} split={false} showSource textHighlight={{ excerptUrl: "/evidence.txt", label: "Review mark", tone: "ng" }} />
  </TestWorkspace>);
  const distant = container.querySelectorAll<HTMLElement>("[data-diff-section]")[5]!;
  expect(within(distant).getByText("file-5.ts")).toBeTruthy();
  expect((await within(distant).findByText("Review mark")).closest("[data-diff-flagged]")?.getAttribute("data-diff-flagged")).toBe("ng");
});

const rowsOf = (file: { patch: string | null; binary: boolean }) => {
  if (!file.patch || file.binary) return null;
  const doc = readFilePatch(file.patch);
  return doc.kind === "structured" ? proseRows(doc) : null;
};
const unreadFile = (file: { patch: string | null; binary: boolean }) => !!file.patch && !file.binary && readFilePatch(file.patch).kind !== "structured";

test("a report diff lists every file with what its header says was done to it, also one whose lines it did not keep; a binary file in a plain patch keeps the others' rows", () => {
  const diff = readDiff(formatReportDiff(REPORT));
  if (diff.kind !== "files") throw new Error("not listed");
  expect(diff.files.map(file => [file.path, file.change, file.kept, rowsOf(file) !== null])).toEqual([
    ["catalog/plants/catalog.md", "change", true, true], ["catalog/plants/guide.md", "new", true, true], ["catalog/plants/big data.md", "new", false, false]]);
  // The file without lines says how to see them: the header's repo, both versions and the file, as a shell reads it.
  expect(diff.files[2]!.command).toBe(`git -C /r diff ${"a".repeat(12)}..${"b".repeat(12)} -- 'catalog/plants/big data.md'`);
  expect(proseChanges(rowsOf(diff.files[0]!)!).flatMap(change => change.pieces.filter(piece => piece.kind === "add"))).toEqual([{ kind: "add", text: ADDED }]);
  const binary = "diff --git a/logo.png b/logo.png\nindex 1111111..2222222 100644\nBinary files a/logo.png and b/logo.png differ\n";
  const plain = readDiff(binary + PLAIN);
  if (plain.kind !== "files") throw new Error("not listed");
  expect(plain.files.map(file => [file.path, rowsOf(file)?.length ?? null])).toEqual([["logo.png", null], ["src/a.ts", 3]]);
  // Words that are no patch stay as written.
  expect(readDiff("no patch here")).toEqual({ kind: "raw", text: "no patch here", tooLarge: false });
});

function show(text: string, names: string[], served: Record<string, string>, report = true, roots: string[] = []) {
  // The Task's folder holds the files as its files read says.
  const files = names.map(name => ({ name, size: (served[name] ?? "").length, revision: "r", at: "2001-02-04T00:00:00.000Z" }));
  const data = screenData(tree({ tasks: [dto({ files })] }));
  const task = { ...data.tasks[0]!, body: "", logs: [], requestHeads: [], extractRows: {}, reply: undefined, files } as TaskDetail;
  const asked: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
    const url = new URL(String(input), "http://localhost"), name = url.searchParams.get("path")!;
    if (!url.pathname.endsWith("/file")) return new Response(JSON.stringify({ roots }));
    const head = url.searchParams.get("part") === "head";
    asked.push(`${name}${head ? "#head" : ""}`);
    if (!(name in served)) return new Response("", { status: 404 });
    return new Response(head ? reportDiffHead(served[name]!) : served[name]);
  });
  return { ...render(<TestWorkspace data={data}><MarkdownBody task={task} text={text} report={report} onFollow={() => {}} /></TestWorkspace>), asked, task };
}

test("a diff names each file under its page link, totals only when not one file, and stays visible at zero", () => {
  const url = "https://github.com/acme/app/pull/9";
  const linked = formatReportDiff({ ...REPORT, source: { ...REPORT.source, url },
    files: REPORT.files.map((file, index) => index === 0 ? { ...file, oldPath: "catalog/old.md", change: "renamed" } : file) });
  const withLink = render(<TestWorkspace data={screenData(tree())}>
    <UnifiedFileDiff onFollow={() => {}} diff={linked} fileName="pr.diff" split={false} showSource={false} full />
  </TestWorkspace>);
  const link = withLink.container.querySelector<HTMLAnchorElement>(`a[href="${url}"]`);
  expect(link?.textContent).toContain(url);
  expect(link?.getAttribute("title")).toBe(url);
  expect(withLink.container.querySelectorAll("[data-diff-counts]")).toHaveLength(1);
  const names = [...withLink.container.querySelectorAll<HTMLElement>("[data-diff-file-name]")];
  expect(names.map(name => name.getAttribute("data-diff-file-name"))).toEqual([
    "catalog/plants/catalog.md", "catalog/plants/guide.md", "catalog/plants/big data.md",
  ]);
  expect(names[0]!.parentElement?.textContent).toContain("← catalog/old.md");
  expect(names[1]!.parentElement?.textContent).toContain("catalog/plants/");
  expect([...withLink.container.querySelectorAll<HTMLElement>("[data-diff-file-stats]")].map(el => el.textContent)).toEqual([
    "+1 −1", "+2", "+9000",
  ]);
  cleanup();
  const withoutLink = render(<TestWorkspace data={screenData(tree())}>
    <UnifiedFileDiff onFollow={() => {}} diff={formatReportDiff(REPORT)} fileName="pr.diff" split={false} showSource={false} full />
  </TestWorkspace>);
  expect(withoutLink.container.querySelector("a")).toBeNull();
  expect(withoutLink.container.querySelectorAll("[data-diff-counts]")).toHaveLength(1);
  expect(withoutLink.container.querySelectorAll("[data-diff-file-name]")).toHaveLength(3);
  cleanup();
  const single = formatReportDiff({ ...REPORT, files: [REPORT.files[0]!],
    patch: patchOf("catalog/plants/catalog.md", ["-" + BEFORE, "+" + AFTER]) });
  const one = render(<TestWorkspace data={screenData(tree())}>
    <UnifiedFileDiff onFollow={() => {}} diff={single} fileName="one.diff" split={false} showSource={false} full />
  </TestWorkspace>);
  expect(one.container.querySelector("[data-diff-counts]")).toBeNull();
  const oneNames = [...one.container.querySelectorAll<HTMLElement>("[data-diff-file-name]")];
  expect(oneNames.map(name => name.getAttribute("data-diff-file-name"))).toEqual(["catalog/plants/catalog.md"]);
  expect(oneNames[0]!.parentElement?.textContent).toContain("catalog/plants/");
  cleanup();
  const none = render(<TestWorkspace data={screenData(tree())}>
    <UnifiedFileDiff onFollow={() => {}} diff={formatReportDiff({ ...REPORT, files: [], patch: "" })} fileName="none.diff" split={false} showSource={false} full />
  </TestWorkspace>);
  expect(none.container.querySelector("[data-unified-diff]")).toBeNull();
  expect(none.container.querySelector("[data-diff-file-name]")).toBeNull();
  expect(none.container.querySelector("[data-diff-counts]")?.textContent).toContain("0");
});

test("a report's diffs are a summary in place of their command block, reading no row; opening one names it in the URL's surfaces", async () => {
  const text = "Made guide.md.\n\n```sh\ngit -C /r diff 333333333...sample/catalog-guide\ngit -C /r diff main..sample/other\n```\n\n![diff](diffs/one.diff)\n![diff](diffs/two.diff)\n\nAfter.";
  const one = formatReportDiff({ ...REPORT, source: { ...REPORT.source, command: "git -C /r diff 333333333...sample/catalog-guide" },
    commits: { title: "T9001: catalog guide in its own file (T9001)", total: 3, list: [] } });
  const view = show(text, ["diffs/one.diff", "diffs/two.diff"], { "diffs/one.diff": one, "diffs/two.diff": PLAIN });
  await waitFor(() => expect(view.container.querySelectorAll("[data-diff-open]")).toHaveLength(2));
  const card = view.container.querySelector<HTMLElement>("[data-diff-summary]")!;
  // Each diff under its own heading, named by its commits' title without its task IDs, never by its versions; the
  // command no diff names stays to copy. The block it stands for is not drawn again.
  expect([...card.querySelectorAll("[data-diff-range]")].map(code => code.textContent)).toEqual(["git -C /r diff main..sample/other"]);
  expect([...card.querySelectorAll("[data-diff-title]")].map(title => title.textContent)).toEqual(["catalog guide in its own file"]);
  expect(card.querySelector("[data-diff-commit-count]")?.textContent).toBe("3 commits");
  expect(card.textContent).not.toMatch(/333333333|sample\/catalog-guide|aaaaaaaa/);
  expect(view.container.querySelectorAll("[data-code-block]")).toHaveLength(0);
  expect(screen.getByText("After.")).toBeTruthy();
  expect(view.asked.sort()).toEqual(["diffs/one.diff#head", "diffs/two.diff#head"]);
  fireEvent.click(view.container.querySelectorAll<HTMLElement>("[data-diff-open]")[1]!);
  expect(useViewStore.getState().view).toBe(`${view.task.id}/diffs/two.diff`);
  expect(view.asked).toHaveLength(2);
});

test("a path in the task's code places opens in the viewer; any other is its path to copy, as before", async () => {
  const view = show("Read /home/me/repo/src/a.ts and /home/me/other/b.ts.", [], {}, true, ["/home/me/repo"]);
  const inside = await waitFor(() => { const button = view.container.querySelector<HTMLElement>('[data-code-path="/home/me/repo/src/a.ts"]'); expect(button).toBeTruthy(); return button!; });
  expect(view.container.querySelector('[data-code-path="/home/me/other/b.ts"]')).toBeNull();
  // A path folds only after a "/": its file's name stays whole, kept with its copy mark.
  expect([inside.textContent, inside.parentElement!.classList.contains("whitespace-nowrap"), inside.closest("code")!.querySelectorAll("wbr").length]).toEqual(["a.ts", true, 5]);
  expect(within(view.container).getAllByRole("button", { name: /Copy path/ })).toHaveLength(2);
  fireEvent.click(inside);
  expect(useViewStore.getState().view).toBe(`${view.task.id}//home/me/repo/src/a.ts`);
});

test("a diff that changes no file says so and has nothing to open", async () => {
  const none = formatReportDiff({ ...REPORT, files: [], patch: "" });
  const view = show("![diff](diffs/none.diff)", ["diffs/none.diff"], { "diffs/none.diff": none });
  await waitFor(() => expect(view.container.querySelector("[data-diff-unchanged]")).toBeTruthy());
  expect(view.container.querySelector("[data-diff-open]")).toBeNull();
  expect(view.container.querySelector("[data-diff-counts]")).toBeNull();
});

test("a diff file the Task does not hold says so where the summary would be, in a body as in a report", async () => {
  for (const report of [true, false]) {
    const view = show("![diff](diffs/gone.diff)", [], {}, report);
    expect(await within(view.container).findByText(/The diff file is missing: gone\.diff/)).toBeTruthy();
    expect(within(view.container).getByRole("link", { name: "Open the file list" })).toBeTruthy();
    cleanup();
  }
});

test("the viewer is a surface over the reader; what it reads is a Task's file or one of its code locations, a diff read as one", () => {
  expect(surfacesOf("?task=T1&view=T1%2Fdiffs%2Fa.diff")).toEqual(["T1", "view:T1/diffs/a.diff"]);
  expect(["T1/diffs/a.diff", "T1/notes.md", "T1//home/me/repo/src/a.patch", "T1/../x", "nothing"].map(viewerTarget)).toEqual([
    { kind: "file", owner: "T1", path: "diffs/a.diff", where: "task", reads: "diff" },
    { kind: "file", owner: "T1", path: "notes.md", where: "task", reads: "file" },
    { kind: "file", owner: "T1", path: "/home/me/repo/src/a.patch", where: "code", reads: "diff" }, null, null]);
});

// A patch a member put in the Task folder by hand: git format-patch's mail head, its diffstat and signature around git's diff.
const FORMAT_PATCH = "From 3f2a9c1b7d4e0000000000000000000000000000 Mon Sep 17 00:00:00 2001\nFrom: Member <member@example.invalid>\n" +
  "Date: Sun, 8 Nov 2026 00:00:00 +0900\nSubject: [PATCH] docs: add the setup step\n\n---\n docs/guide.md | 2 +-\n src/a.ts      | 2 +-\n" +
  " 2 files changed, 2 insertions(+), 2 deletions(-)\n\n" +
  patchOf("docs/guide.md", ["-" + BEFORE, "+" + AFTER]) + PLAIN + "-- \n2.43.0\n";

test("a patch put in the Task folder by hand lists its files as the patch says, git format-patch's alike", () => {
  for (const [text, files] of [[PLAIN, ["src/a.ts"]], [FORMAT_PATCH, ["docs/guide.md", "src/a.ts"]]] as const) {
    const diff = readDiff(text);
    if (diff.kind !== "files") throw new Error("not listed");
    expect(diff.files.map(file => [file.path, file.added, file.deleted])).toEqual(files.map(path => [path, 1, 1]));
    // The document's added sentence alone is coloured, though the mail head and signature stand around the diff.
    if (text === FORMAT_PATCH) expect(proseChanges(rowsOf(diff.files[0]!)!).flatMap(change => change.pieces.filter(piece => piece.kind === "add"))).toEqual([{ kind: "add", text: ADDED }]);
  }
});

test("a summary counts files and lines", () => {
  expect(summarizeDiffFiles([{ added: 2, deleted: 1 }, { added: null, deleted: null }, { added: 3, deleted: 0 }])).toEqual({ files: 3, added: 5, deleted: 1 });
});

test("the list is by folder, in name order; a name in two folders stands under each; a filter keeps matching paths", () => {
  const files = ["src/b/index.ts", "tests/b.test.ts", "README.md", "src/a/index.ts", "docs/guide.md", "src/a/util.test.ts"].map(path => ({ path }));
  const list = (query?: string) => groupFiles(files, query).map(group => [group.folder, group.files.map(file => file.path)]);
  expect(list()).toEqual([["", ["README.md"]], ["docs/", ["docs/guide.md"]], ["src/a/", ["src/a/index.ts", "src/a/util.test.ts"]],
    ["src/b/", ["src/b/index.ts"]], ["tests/", ["tests/b.test.ts"]]]);
  expect(list("INDEX")).toEqual([["src/a/", ["src/a/index.ts"]], ["src/b/", ["src/b/index.ts"]]]);
  expect(list("nothing")).toEqual([]);
});

test("code rows carry their line numbers, each hunk the function git names after @@, and a changed line only its changed words", () => {
  const patch = "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -10,3 +10,3 @@ export function resolve(settings) {\n" +
    "   const rules = settings.rules;\n-  return extract({ rules }, settings.body);\n+  return extract({ rules }, project.body);\n-  unrelated();\n+  // a comment\n";
  const doc = describeDiff(patch) as StructuredDiffDocument;
  const rows = codeRows(doc);
  const line = (at: number) => { const { start, contentEnd } = doc.lines[at]!; return doc.text.slice(start, contentEnd); };
  expect(rows.map(row => row.kind === "hunk" ? ["hunk", row.next, row.context] : [row.kind, row.old, row.next])).toEqual([
    ["hunk", 10, "export function resolve(settings) {"], ["ctx", 10, 10], ["del", 11, null], ["add", null, 11], ["del", 12, null], ["add", null, 12]]);
  const words = rows.map(row => row.kind === "del" || row.kind === "add"
    ? row.words?.map(([start, end]) => line(row.line).slice(start, end)) ?? null : undefined);
  // The changed line marks its changed word; a line that shares nothing with the one in its place is changed whole, unmarked.
  expect(words).toEqual([undefined, undefined, ["settings"], ["project"], null, null]);
});

test("a removed line and its new one stay a pair across git's no-newline mark between them", () => {
  const patch = "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,1 +1,1 @@\n-const a = 1;\n\\ No newline at end of file\n+const a = 2;\n";
  const doc = describeDiff(patch) as StructuredDiffDocument;
  const line = (at: number) => { const { start, contentEnd } = doc.lines[at]!; return doc.text.slice(start, contentEnd); };
  expect(codeRows(doc).flatMap(row => row.kind === "add" || row.kind === "del" ? [row.words?.map(([from, to]) => line(row.line).slice(from, to))] : []))
    .toEqual([["1"], ["2"]]);
});

test("a file git names in quotes and escapes (a Japanese name) stays in the list, read as git wrote it; one it cannot read stays as written", () => {
  const quoted = '"a/\\347\\224\\273\\345\\203\\217.png" "b/\\347\\224\\273\\345\\203\\217.png"';
  const binary = `diff --git ${quoted}\nindex 1111111..2222222 100644\nBinary files ${quoted.replace('" "', '" and "')} differ\n`;
  const broken = 'diff --git "a/odd name\nindex 1111111..2222222 100644\nBinary files differ\n';
  const diff = readDiff(patchOf("docs/note.md", ["-a", "+b"]) + binary + broken);
  if (diff.kind !== "files") throw new Error("not listed");
  expect(diff.files.map(file => [file.path, file.binary])).toEqual([["docs/note.md", false], ["画像.png", true], ['"a/odd name', true]]);
});

test("a patch with its own mail signature counts only its lines; a part still unread is kept as written, not as no change", () => {
  const signed = FORMAT_PATCH.replace(/-- \n2\.43\.0\n$/, "-- \nReviewed fixture\nby the team\n");
  const diff = readDiff(signed);
  if (diff.kind !== "files") throw new Error("not listed");
  expect(diff.files.map(file => [file.path, file.added, file.deleted, unreadFile(file)])).toEqual([["docs/guide.md", 1, 1, false], ["src/a.ts", 1, 1, false]]);
  // A hunk whose counts do not hold is not read: no count, its part kept to be shown as written.
  const unread = readDiff(patchOf("src/b.ts", ["-const b = 1;", "+const b = 2;"]).replace("@@ -1,1 +1,1 @@", "@@ -1,5 +1,5 @@"));
  if (unread.kind !== "files") throw new Error("not listed");
  expect(unread.files.map(file => [file.path, unreadFile(file), file.added, file.patch?.includes("+const b = 2;")])).toEqual([["src/b.ts", true, null, true]]);
});

test("side by side, a changed line stands beside the line in its place, and lines only removed beside lines only added", () => {
  const row = (kind: string, text = "") => ({ kind, text });
  const rows = [row("hunk"), row("ctx", "a"), row("del", "const total = 1;"), row("del", "removed()"), row("add", "const total = 2;"),
    row("add", "added()"), row("add", "more()"), row("ctx", "b")];
  expect(sideBySide(rows)).toEqual([
    { kind: "band", row: 0 },
    { kind: "pair", left: 1, right: 1 },
    { kind: "pair", left: 2, right: 4 },
    { kind: "pair", left: 3, right: 5 },
    { kind: "pair", left: null, right: 6 },
    { kind: "pair", left: 7, right: 7 },
  ]);
});

test("a long diff opens with the rows of its first files, and the others follow", () => {
  const long = Array.from({ length: 6 }, (_, i) => patchOf(`src/part-${i}.ts`, Array.from({ length: 80 }, (_, line) => `+const v${line} = ${i};`))).join("");
  const diff = <TestWorkspace data={screenData()}><UnifiedFileDiff onFollow={() => {}} diff={long} fileName="long.diff" split={false} showSource full /></TestWorkspace>;
  const drawn = (html: string) => html.split("data-line-rows=").length - 1;
  // The markup of the first render alone, before React goes on with the rest.
  expect(drawn(renderToStaticMarkup(diff))).toBe(2);
  expect(drawn(render(diff).container.innerHTML)).toBe(6);
});

test("a diff's marks fold every file or none, keep lines whole on both sides, and stay in place where only documents are read", () => {
  const long = "const words = '" + "leaf ".repeat(60) + "';";
  const code = (name: string) => patchOf(name, ["-const a = 1;", "+" + long]);
  const show = (diff: string, split = false) => render(<TestWorkspace data={screenData()}><UnifiedFileDiff onFollow={() => {}} diff={diff} split={split} /></TestWorkspace>).container;
  const mark = (at: HTMLElement, name: string) => at.querySelector<HTMLButtonElement>(`[data-view-mark=${name}]`);
  const press = (at: HTMLElement, name: string) => fireEvent.click(mark(at, name)!);
  const heads = (at: HTMLElement) => [...at.querySelectorAll<HTMLElement>("button[data-diff-file-head]")];
  const opened = (at: HTMLElement) => heads(at).map(head => head.getAttribute("aria-expanded"));

  const several = show(code("a.ts") + code("b.ts"));
  // One file closed: the mark still closes what is open, and only then opens every file.
  fireEvent.click(heads(several)[0]!);
  expect([opened(several), mark(several, "fold")!.title]).toEqual([["false", "true"], "Collapse all"]);
  press(several, "fold");
  expect([opened(several), mark(several, "fold")!.title]).toEqual([["false", "false"], "Expand all"]);
  press(several, "fold");
  expect(opened(several)).toEqual(["true", "true"]);
  expect(mark(several, "source")).toBeNull();
  cleanup();

  // One file: beside its name, with nothing to fold. Each side keeps its lines whole, row by row level with the other.
  const one = show(code("a.ts"), true);
  expect([one.querySelector("[data-diff-header]"), mark(one, "fold")]).toEqual([null, null]);
  expect(one.querySelector("[data-diff-file-head] [data-view-mark=wrap]")).not.toBeNull();
  press(one, "wrap");
  const sides = [...one.querySelectorAll("[data-side-rows] > [data-diff-code]")];
  expect(sides.map(side => [...side.querySelectorAll("[data-line-id]")].map(line => line.getAttribute("data-line-id"))))
    .toEqual([["s1"], ["s1"]]);
  expect(sides.map(side => side.textContent)).toEqual([expect.stringContaining("const a = 1;"), expect.stringContaining(long)]);
  cleanup();

  // A rename alone has no lines at all.
  expect(mark(show("diff --git a/a.ts b/b.ts\nsimilarity index 100%\nrename from a.ts\nrename to b.ts\n"), "wrap")).toBeNull();
  cleanup();

  // A document has lines to wrap only as written.
  const doc = show(patchOf("notes.md", ["-" + BEFORE, "+" + AFTER]));
  expect(mark(doc, "wrap")!.disabled).toBe(true);
  try {
    press(doc, "source");
    expect(mark(doc, "wrap")!.disabled).toBe(false);
  } finally { chooseLook({ source: false }); }
});

test("the first files of a diff are laid out as it opens, so what unfolds it moves by their real height", () => {
  const long = Array.from({ length: 6 }, (_, i) => patchOf(`src/part-${i}.ts`, Array.from({ length: 80 }, (_, line) => `+const v${line} = ${i};`))).join("");
  const { container } = render(<TestWorkspace data={screenData()}><UnifiedFileDiff onFollow={() => {}} diff={long} fileName="long.diff" split={false} showSource full /></TestWorkspace>);
  const deferred = [...container.querySelectorAll("[data-diff-section]")].map(file => file.innerHTML.includes("[content-visibility:auto]"));
  expect(deferred).toEqual([false, false, true, true, true, true]);
});
