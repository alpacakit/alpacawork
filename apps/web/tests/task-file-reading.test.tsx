import { expect, test } from "vitest";
import { fileOpening } from "../src/domain/task-files";
import { deliverableAddress, turnsAddress, viewerCopy, viewerTarget } from "../src/domain/viewer-target";
import { kinds, tabAddress, tabFromView } from "@/features/inbox/tab-kinds";
import { decodeText } from "../src/domain/text-bytes";
import { fileReading } from "../src/features/reader/viewer/FilePages";
import { fileTakes } from "../src/features/reader/viewer/Viewer";
import { isStep } from "../src/state/history-step";
import type { Navigation } from "../src/state/view-store";

test("turn links keep an opaque turn key and select one item tab for the addressed task", () => {
  const turnKey = "返事 + &?/#";
  const address = turnsAddress("T1", turnKey);
  expect(viewerTarget(address)).toEqual({ kind: "turns", task: "T1", turnKey });
  expect(viewerTarget(turnsAddress("T1"))).toEqual({ kind: "turns", task: "T1" });
  expect(viewerTarget("turns:T1/notes.md")).toBeNull();
  expect(kinds.turns).toMatchObject({ defaultHome: "right.top", scope: "item" });
  for (const device of ["desk", "phone"] as const) {
    const tab = tabFromView("T1", "task", address, undefined, device);
    expect(tab).toMatchObject({ kind: "turns", id: "turns", turnKey });
    expect(tabAddress("T1", tab!)).toEqual({ pane: "task", view: address });
    expect(tabFromView("T2", "task", address, undefined, device)).toBeNull();
  }
});

test("a Task's folder opens as the Files tab's sheet, a picture as its slide, any other file in the viewer over its folder", () => {
  expect(fileOpening("T1", "")).toEqual({ path: "", image: null, view: null });
  expect(fileOpening("T1", "docs/")).toEqual({ path: "docs/", image: null, view: null });
  expect(fileOpening("T1", "shots/a.png")).toEqual({ path: "shots/", image: "shots/a.png", view: null });
  for (const name of ["docs/a.md", "a.yml", "src/x.ts", "diffs/fix.diff", "Makefile", "report.pdf"])
    expect(fileOpening("T1", name)).toEqual({ path: name.slice(0, name.lastIndexOf("/") + 1), image: null, view: `T1/${name}` });
});

test("a document reads as it reads, a page as drawn, a table as cells, any other text by its lines", () => {
  expect(["a.md", "B.MD", "page.html", "t.csv", "t.tsv", "c.yml", "d.json", "e.ts", "f.txt", "g.log", "Makefile"].map(fileReading))
    .toEqual(["document", "document", "page", "table", "table", "lines", "lines", "lines", "lines", "lines", "lines"]);
});

test("a Task's HTML opens in the browser as its page; other files and a code location's HTML do not", () => {
  const read = { text: null, failure: null, range: null, letters: null, original: "/file?path=a" };
  const file = {} as NonNullable<Parameters<typeof fileTakes>[1]["file"]>;
  const page = (path: string, drawn?: typeof file) => fileTakes({ owner: "T1", path, reads: "file" }, { ...read, file: drawn }).page;
  expect([page("a.html", file), page("a.md", file), page("/repo/a.html")]).toEqual(["/file?path=a&frame=1", null, null]);
  expect(fileTakes({ owner: "T1", path: "a.html", reads: "file" }, { ...read, file, failure: "too large" }).page).toBeNull();
});

test("bytes are text in UTF-8 or Shift_JIS; a NUL byte or bytes neither reads are not text, never garbled words", () => {
  const sjis = new Uint8Array([0x82, 0xa0, 0x82, 0xa2]);
  expect([decodeText(new TextEncoder().encode("名前: ok\n")), decodeText(sjis), decodeText(new Uint8Array())]).toEqual(["名前: ok\n", "あい", ""]);
  expect(decodeText(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00, 0x01]))).toBeNull();
  expect(decodeText(new Uint8Array([0xff, 0xfe, 0xfd, 0x80]))).toBeNull();
});

test("the viewer moving to another document is a step of its own, as opening and closing it are not alike", () => {
  const at = (view: string | null): Navigation => ({ list: "inbox", summary: false, project: null, task: "T1", taskAddress: null, pane: "files", path: "", query: "", image: null, view, event: null, automations: null, automation: null, analysis: null, changes: null });
  const url = (view: string | null) => new URL(`http://x/?task=T1&tab=files${view ? `&view=${encodeURIComponent(view)}` : ""}`);
  const step = (from: string | null, to: string | null) => isStep(at(from), at(to), url(from), url(to));
  expect([step(null, "T1/a.md"), step("T1/a.md", "T1/b.yml"), step("T1/a.md", null), step("T1/a.md", "T1/a.md")]).toEqual([true, true, false, false]);
});

test("a Task's file read in the viewer copies with its Task; a code file by its absolute path; a diff's pages their own", () => {
  expect(["T151/samples/a.yml", "T150//repo/src/a.ts", "T151/diffs/x.diff"].map(address => {
    const target = viewerTarget(address);
    return target?.kind === "file" && viewerCopy(target);
  }))
    .toEqual(["T151/samples/a.yml", "/repo/src/a.ts", null]);
});

test("a deliverable's address keeps the part it opens, whatever characters its label has", () => {
  const view = { version: 3, part: "最初の画面（下まで） 100%" };
  expect(viewerTarget(deliverableAddress("D12", view))).toEqual({ kind: "deliverable", id: "D12", ...view });
  expect(viewerTarget(deliverableAddress("D12", { history: true, mode: "compare" }))).toEqual({ kind: "deliverable", id: "D12", history: true, mode: "compare" });
});

test("a checklist address and a file with checklist words resolve separately", () => {
  expect(viewerTarget("checklist:T1")).toEqual({ kind: "checklist", task: "T1" });
  expect(viewerTarget("checklist:T1/C2")).toEqual({ kind: "checklist", task: "T1", item: "C2" });
  expect(viewerTarget("T1/checklist:T1")).toMatchObject({ kind: "file", owner: "T1", path: "checklist:T1" });
  expect(viewerTarget("checklist:T1/notes.md")).toBeNull();
});
