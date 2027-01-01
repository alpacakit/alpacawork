import { expect, test, vi } from "vitest";
import { fileShelves, folderSheet, folderOf, sheetOfFile, mediaSets, listFolder, pathExists, visibleFileMedia } from "../src/domain/task-files";
import { taskFileLink } from "../src/data/task-file-url";

const file = (name: string) => ({ name, size: 8, revision: "r", at: "2026-10-03T00:00:00.000Z" });

const shelve = (names: string[]) => fileShelves({ files: names.map(file) });
const names = (files: readonly { name: string }[]) => files.map(f => f.name);

test("the folder shelf holds every file outside work/; only files under work/ go to work", () => {
  const shelves = shelve([
    "work/demo/phone.mp4", "work/demo/compare.png", "work/demo/README.md", "work/demo/log.txt", "work/notes.md",
    "report.md", "memo.txt", "result.json", "run.log", "shots/a.png", "homework/a.md", "notes/work/b.md",
  ]);
  expect(names(shelves.folder)).toEqual([
    "report.md", "memo.txt", "result.json", "run.log", "shots/a.png", "homework/a.md", "notes/work/b.md",
  ]);
  // Every file is on exactly one shelf: only paths starting with work/ belong to work.
  expect(names(shelves.work)).toEqual([
    "work/demo/phone.mp4", "work/demo/compare.png", "work/demo/README.md", "work/demo/log.txt", "work/notes.md",
  ]);
});

test("work files alone leave no folder files", () => {
  const shelves = shelve(["work/log.txt", "work/plan.md"]);
  expect(shelves.folder).toEqual([]);
  expect(names(shelves.work)).toEqual(["work/log.txt", "work/plan.md"]);
  expect(shelve([])).toEqual({ folder: [], work: [] });
});

test("a folder lists its folder files, or its work files where it has none; a file opens over a list holding it", () => {
  const shelves = shelve(["work/sub/x.md", "work/y.log", "demo/a.png", "demo/b.log", "logs/r.log", "data/a.json", "data/b.md", "c.md"]);
  const sheet = (folder: string) => { const { work, files } = folderSheet(shelves, folder); return [work, names(files)]; };
  expect(sheet("")).toEqual([false, ["demo/a.png", "demo/b.log", "logs/r.log", "data/a.json", "data/b.md", "c.md"]]);
  expect(sheet("work/")).toEqual([true, ["work/sub/x.md", "work/y.log"]]);
  expect(sheet("demo/")).toEqual([false, ["demo/a.png", "demo/b.log"]]);
  expect(sheet("work/sub/")).toEqual([true, ["work/sub/x.md"]]);
  expect(sheet("data/")).toEqual([false, ["data/a.json", "data/b.md"]]);
  expect(sheet("logs/")).toEqual([false, ["logs/r.log"]]);
  expect(["demo/a.png", "c.md", "work/y.log", "data/a.json", "logs/r.log"].map(name => sheetOfFile(shelves, name)))
    .toEqual(["demo/", "", "work/", "data/", "logs/"]);
});

test("a path names the Task folder, a folder, or a file", () => {
  const names = ["spec.md", "shots/a.png"];
  expect(pathExists("", names)).toBe(true);
  expect(pathExists("shots/", names)).toBe(true);
  expect(pathExists("shot/", names)).toBe(false);
  expect(pathExists("shots/a.png", names)).toBe(true);
  expect(folderOf("shots/a.png")).toBe("shots/");
  expect(folderOf("shots/")).toBe("shots/");
});

test("a folder lists its own files and its subfolders with counts", () => {
  const listing = listFolder("", [file("a.md"), file("shots/x.png"), file("shots/deep/y.png"), file("work/z.txt")].map(f => f));
  expect(listing.files.map(f => f.name)).toEqual(["a.md"]);
  expect(listing.folders).toEqual([{ path: "shots/", count: 2 }, { path: "work/", count: 1 }]);
});

test("images that differ only in light/dark and desktop/mobile (or a width) form one ordered set", () => {
  const sets = mediaSets(["login-mobile-dark.png", "login-desktop-light.png", "login-desktop-dark.png", "login-mobile-light.png",
    "tree-1100-light.png", "tree-390-light.png", "logo.png", "notes.md"].map(file));
  expect(sets.map(set => [set.label, set.items.map(item => item.file.name), set.varies])).toEqual([
    ["login", ["login-desktop-light.png", "login-desktop-dark.png", "login-mobile-light.png", "login-mobile-dark.png"], ["device", "theme"]],
    ["logo", ["logo.png"], []],
    ["tree", ["tree-1100-light.png", "tree-390-light.png"], ["device"]],
  ]);
});

test("the file sheet exposes every visible version in reading order", () => {
  const files = ["images/chart.png", "images/home-desktop-dark.png", "images/home-desktop-light.png", "work/draft.png"].map(file);
  expect(visibleFileMedia(folderSheet(shelve(files.map(f => f.name)), "").files).flatMap(set => set.items.map(item => item.file.name))).toEqual([
    "images/chart.png", "images/home-desktop-light.png", "images/home-desktop-dark.png",
  ]);
});

test("videos share the image sheet and comparison set, while documents stay out", () => {
  const files = ["files/demo.mp4", "files/demo.webm", "files/still.png", "files/notes.md"].map(file);
  expect(visibleFileMedia(files).flatMap(set => set.items.map(item => item.file.name))).toEqual([
    "files/demo.mp4", "files/demo.webm", "files/still.png",
  ]);
  expect(mediaSets(files).find(set => set.label === "demo")?.items).toHaveLength(2);
});

test("the same name in two folders is two sets", () => {
  const sets = mediaSets(["a/x-light.png", "a/x-dark.png", "b/x-light.png", "b/x-dark.png"].map(file));
  expect(sets.map(set => set.key)).toEqual(["a/x", "b/x"]);
});

test("only the names the skill gives make versions: -desktop/-mobile or a width, not pc/sp/phone", () => {
  const sets = mediaSets(["home-pc-light.png", "home-sp-light.png", "home-phone-dark.png", "card-desktop-light.png", "card-mobile-light.png"].map(file));
  expect(sets.find(set => set.label === "card")!.varies).toEqual(["device"]);
  // pc, sp and phone stay part of the name, so these are three sets of one.
  expect(sets.filter(set => set.label.startsWith("home")).map(set => set.items.length)).toEqual([1, 1, 1]);
});

test("the reading order gathers each folder's images that form no set where the first of them comes", () => {
  const files = ["button-before.png", "button-after.png", "huge-desktop-light.png", "login-desktop-light.png",
    "login-desktop-dark.png", "ref-one.png", "ref-two.png", "settings-light.png", "settings-dark.png",
    "shots/z.png", "shots/card-light.png", "shots/card-dark.png"].map(file);
  expect(visibleFileMedia(files).flatMap(set => set.single ? set.items.map(item => item.file.name) : [set.key])).toEqual(
    ["button", "huge-desktop-light.png", "ref-one.png", "ref-two.png", "login", "settings", "shots/card", "shots/z.png"]);
});

test("a link to a file opens it in a tab where a tab shows it, and saves the original where a tab cannot", () => {
  const link = (name: string, size: number) => taskFileLink("T1", { name, size, revision: "r" }, 1024);
  for (const [name, size] of [["notes.md", 1024], ["huge.gif", 4096]] as const)
    expect(link(name, size), name).toEqual({ href: expect.stringMatching(/&v=r$/), saves: false });
  for (const [name, size] of [["notes.md", 1025], ["voice.m4a", 8], ["clip.mp4", 8], ["large.pdf", 8], ["build", 8]] as const)
    expect(link(name, size), name).toEqual({ href: expect.stringMatching(/&v=r&download=1$/), saves: true });
});

test("every list is newest first; a set comes at its newest version and keeps its comparison order", () => {
  const at = (name: string, hour: number) => ({ ...file(name), at: `2026-10-03T${String(hour).padStart(2, "0")}:00:00.000Z` });
  const files = [at("a/old.png", 1), at("b/card-light.png", 2), at("b/card-dark.png", 5), at("a/new.png", 4), at("z/last.png", 3),
    at("old.md", 1), at("new.md", 6), at("listed-old.md", 2), at("listed-new.md", 3)];
  const shelves = fileShelves({ files });
  expect(names(shelves.folder).filter(name => name.endsWith(".md"))).toEqual(["new.md", "listed-new.md", "listed-old.md", "old.md"]);
  expect(visibleFileMedia(shelves.folder).map(set => set.items.map(item => item.file.name))).toEqual([
    ["b/card-light.png", "b/card-dark.png"], ["a/new.png", "a/old.png"], ["z/last.png"],
  ]);
});

test("the time of each file is read once, however many files there are and however many places show them", () => {
  // Read at every comparison of a sort, a folder of many pictures held the screen for about 0.3 s each time one changed.
  const files = Array.from({ length: 500 }, (_, i) => ({ name: `shots/s${i}.png`, size: 1, revision: `${i}`, at: new Date(Date.UTC(2026, 0, 1) + (i * 7919) % 500 * 1000).toISOString() }));
  const parse = vi.spyOn(Date, "parse");
  try {
    const { folder } = fileShelves({ files });
    expect(parse.mock.calls.length).toBe(files.length);
    expect(fileShelves({ files }).folder).toBe(folder);
    parse.mockClear();
    const sets = mediaSets(files);
    expect(parse.mock.calls.length).toBe(files.length);
    const newestFirst = [...files].sort((a, b) => b.at.localeCompare(a.at)).map(file => file.name);
    expect(folder.map(file => file.name)).toEqual(newestFirst);
    expect(sets.map(set => set.key)).toEqual(newestFirst);
  } finally { parse.mockRestore(); }
});
