import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { startI18n, i18n } from "@alpacawork/i18n";
import type { TaskDetail } from "../src/data/types";
import { ImageSlider, type SliderImage } from "../src/features/reader/ImageSlider";
import { taskDeliverablesOptions } from "../src/data/deliverables";
import { FilesTab } from "../src/features/reader/files/FilesTab";
import { queryClient } from "../src/data/query-client";
import { useViewStore } from "../src/state/view-store";
import { openScreenLink } from "../src/state/bootstrap";
import { taskFilesLink } from "../src/data/task-file-url";
import { DeskTabsContext, useDeskTabs } from "../src/features/inbox/desk-tabs";
import { emptyTabs } from "../src/features/inbox/desk-layout";
import type { Slot } from "../src/features/inbox/tab-kinds";
import { TestWorkspace, dto, screenData, tree, valuesView } from "./fixtures";

beforeAll(async () => { startI18n(); await i18n.changeLanguage("en"); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const file = (name: string) => ({ name, size: 8, revision: "r", at: "2026-10-03T00:00:00.000Z" });
const sheet = (names: string[], path = "") => {
  const data = screenData(tree({ tasks: [dto()] }));
  const files = names.map(file);
  const task = { ...data.tasks[0]!, values: valuesView({}), body: "", logs: [], files, deliverableCount: 0, requestHeads: [], extractRows: {}, reply: undefined } as TaskDetail;
  render(<TestWorkspace data={data}><FilesTab task={task} path={path} /></TestWorkspace>);
};

test("a deliverable opens apart from its list, and pressing its row again closes it", () => {
  const data = screenData(tree({ tasks: [dto()] }));
  const task = { ...data.tasks[0]!, values: valuesView({}), body: "", logs: [], files: [], deliverableCount: 2, requestHeads: [], extractRows: {}, reply: undefined } as TaskDetail;
  queryClient.setQueryData(taskDeliverablesOptions(data.info.root, task.id).queryKey, { items: ["D1", "D2"].map(id => (
    { id, name: `Preview ${id}`, latest: 1, thumbnail: null, primary_path: "a.md", updated_at: "2026-10-03T00:00:00.000Z", dropped_at: null, turnVersions: [] })), heads: [] } as never);
  useViewStore.getState().openTask(task.id, { reader: true, pane: "files" });
  render(<TestWorkspace data={data}><FilesTab task={task} path="" /></TestWorkspace>);
  const row = screen.getByRole("button", { name: /Preview D2/ });
  expect(document.querySelector("[data-deliverable-pick][aria-current]")).toBeNull();
  fireEvent.click(row);
  expect(useViewStore.getState().view).toBe("deliverable:D2");
  expect(row.getAttribute("aria-current")).toBe("true");
  fireEvent.click(row);
  expect(useViewStore.getState().view).toBeNull();
});

test("every deliverable in sight is marked in the list, and pressing a marked row closes that one", () => {
  const data = screenData(tree({ tasks: [dto()] }));
  const task = { ...data.tasks[0]!, values: valuesView({}), body: "", logs: [], files: [], deliverableCount: 2, requestHeads: [], extractRows: {}, reply: undefined } as TaskDetail;
  queryClient.setQueryData(taskDeliverablesOptions(data.info.root, task.id).queryKey, { items: ["D1", "D2"].map(id => (
    { id, name: `Preview ${id}`, latest: 1, thumbnail: null, primary_path: "a.md", updated_at: "2026-10-03T00:00:00.000Z", dropped_at: null, turnVersions: [] })), heads: [] } as never);
  useViewStore.getState().openTask(task.id, { reader: true, pane: "files" });
  const at = (id: string, slot: Slot) => ({ id: `deliverable:${id}`, ref: { kind: "deliverable" as const, deliverableId: id }, at: slot, lastUsed: 1 });
  useDeskTabs.setState({ rightVisible: true, tasks: { [task.id]: { ...emptyTabs, open: [at("D1", "center.top"), at("D2", "right.top")], shown: { "center.top": "deliverable:D1", "right.top": "deliverable:D2" } } } });
  render(<TestWorkspace data={data}><DeskTabsContext value={task.id}><FilesTab task={task} path="" /></DeskTabsContext></TestWorkspace>);
  const marked = () => [...document.querySelectorAll("[data-deliverable-pick][aria-current]")].map(row => row.getAttribute("data-deliverable-pick"));
  expect(marked()).toEqual(["D1", "D2"]);
  fireEvent.click(screen.getByRole("button", { name: /Preview D2/ }));
  expect(marked()).toEqual(["D1"]);
});

test("the other files stay as they were turned while the tab is drawn anew or its folder moves, and a link to a folder unfolds them", () => {
  const data = screenData(tree({ tasks: [dto()] }));
  const task = { ...data.tasks[0]!, values: valuesView({}), body: "", logs: [], files: [file("report.md"), file("work/log.txt")], deliverableCount: 1, requestHeads: [], extractRows: {}, reply: undefined } as TaskDetail;
  const page = (path = "") => render(<TestWorkspace data={data}><FilesTab task={task} path={path} /></TestWorkspace>);
  const fold = () => document.querySelector("[data-files-other] [aria-expanded]")!;
  page();
  expect(fold().getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(fold());
  cleanup();
  page();
  expect(fold().getAttribute("aria-expanded")).toBe("true");
  // Into a folder, and Back out of it.
  fireEvent.click(screen.getByRole("button", { name: /^Work files/ }));
  cleanup();
  page();
  expect(fold().getAttribute("aria-expanded")).toBe("true");
  cleanup();
  page("work/");
  fireEvent.click(fold());
  expect(fold().getAttribute("aria-expanded")).toBe("false");
  act(() => openScreenLink(taskFilesLink(task.id, "work/")));
  expect(fold().getAttribute("aria-expanded")).toBe("true");
});

test("task folder files count towards the folder chip; only work/ files are listed apart", () => {
  sheet(["shots/demo.webm", "work/log.txt", "report.md", "memo.txt"]);
  expect(document.querySelector('[data-files-folders] [data-seg=""]')?.textContent).toMatch(/^Task files\s*3$/);
  expect(document.querySelector("[data-files-other]")).toBeNull();
  // Every file outside work/ is shown in task files; work/ files stay under Work files.
  const rows = [...document.querySelectorAll("[data-file-row]")].map(row => row.getAttribute("data-file-row"));
  expect(rows).toEqual(["report.md", "memo.txt"]);
  expect(screen.getByRole("button", { name: "demo.webm" })).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Work files\s*1$/ })).toBeTruthy();
  cleanup();
  sheet(["shots/demo.webm", "work/log.txt", "report.md", "memo.txt"], "work/");
  expect([...document.querySelectorAll("[data-file-row]")].map(row => row.getAttribute("data-file-row"))).toEqual(["work/log.txt"]);
});

test("work files alone open straight onto them without an empty screen; no file says so", () => {
  sheet(["work/log.txt"]);
  expect(document.querySelector('[data-files-folders] [data-seg=""]')).toBeNull();
  expect(screen.getByRole("button", { name: /^Work files\s*1$/ }).getAttribute("aria-current")).toBe("true");
  expect([...document.querySelectorAll("[data-file-row]")].map(row => row.getAttribute("data-file-row"))).toEqual(["work/log.txt"]);
  cleanup();
  sheet([]);
  expect(screen.getByText(i18n.t("reader:deliverable.none"))).toBeTruthy();
});

test("pictures in no set are named as the others of their folder, only beside a set", () => {
  sheet(["shots/a.png", "shots/b.png"]);
  expect(screen.getByText(i18n.t("reader:files.images"))).toBeTruthy();
  expect(screen.queryByText(i18n.t("reader:files.otherIn", { folder: "shots" }))).toBeNull();
  cleanup();
  sheet(["shots/a.png", "shots/card-light.png", "shots/card-dark.png", "c.png"]);
  expect(screen.getByText(i18n.t("reader:files.otherIn", { folder: "shots" }))).toBeTruthy();
  expect(screen.getByText(i18n.t("reader:files.otherMedia"))).toBeTruthy();
});

test("every picture shows the time it was written, a set's versions too", () => {
  const data = screenData(tree({ tasks: [dto()] }));
  const at = (name: string, minute: number) => ({ ...file(name), at: `2026-10-03T00:${String(minute).padStart(2, "0")}:00.000Z` });
  const files = [at("shots/card-light.png", 1), at("shots/card-dark.png", 2), at("shots/a.png", 3)];
  const task = { ...data.tasks[0]!, values: valuesView({}), body: "", logs: [], files, deliverableCount: 0, requestHeads: [], extractRows: {}, reply: undefined } as TaskDetail;
  render(<TestWorkspace data={data}><FilesTab task={task} path="" /></TestWorkspace>);
  expect(new Set([...document.querySelectorAll("section li time")].map(time => time.getAttribute("datetime"))))
    .toEqual(new Set(files.map(each => each.at)));
});

test("the file sheet gives every visible image one slide with set and version captions", async () => {
  sheet(["shots/chart.png", "shots/home-desktop-light.png", "shots/home-desktop-dark.png", "shots/home-mobile-light.png"]);
  fireEvent.click(screen.getByRole("button", { name: "home-desktop-light.png" }));
  expect(await screen.findByRole("dialog", { name: /home desktop light/i })).toBeTruthy();
  expect(screen.getByText("2 of 4")).toBeTruthy();
  expect(screen.getByText(/home desktop light/i)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Next image" }));
  expect(screen.getByText(/home desktop dark/i)).toBeTruthy();
});

test("an image over the attachment limit opens like any other, and a sound plays in the browser's player or leads to its original", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const data = screenData(tree({ tasks: [dto()], attachmentBytes: 1024 * 1024 }));
  const files = [{ ...file("swipe.gif"), size: 5 * 1024 * 1024 }, { ...file("voice.m4a"), size: 5 * 1024 * 1024 }];
  const task = { ...data.tasks[0]!, body: "", logs: [], files, deliverableCount: 0, requestHeads: [], extractRows: {}, reply: undefined } as TaskDetail;
  render(<TestWorkspace data={data}><FilesTab task={task} path="" /></TestWorkspace>);
  expect(screen.getByText(i18n.t("reader:files.media"))).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "swipe.gif" }));
  expect((await screen.findByRole("img", { name: "swipe.gif" })).getAttribute("src")).toMatch(/path=swipe\.gif&v=r$/);
  expect(screen.getByRole("link", { name: "Open original image swipe.gif in a new tab" }).getAttribute("target")).toBe("_blank");
  fireEvent.click(screen.getByRole("button", { name: "Next item" }));
  const audio = screen.getByRole("dialog", { name: "voice.m4a" }).querySelector("audio[controls]")!;
  expect(audio.getAttribute("src")).toMatch(/path=voice\.m4a&v=r$/);
  expect(screen.getByRole("link", { name: "Save original file voice.m4a" }).getAttribute("href")).toMatch(/&download=1$/);
  fireEvent.error(audio);
  expect(screen.getByText("Audio unavailable: voice.m4a")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Save original file voice.m4a" }).getAttribute("href")).toMatch(/path=voice\.m4a&v=r&download=1$/);
});

test("two broken images stay unavailable when moving back and forth", async () => {
  sheet(["shots/a.png", "shots/b.png"]);
  fireEvent.click(screen.getByRole("button", { name: "a.png" }));
  await screen.findByRole("dialog", { name: "a.png" });
  fireEvent.error(document.querySelector("[data-image-slider-large]")!);
  expect(screen.getByText(/Image unavailable: a.png/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Next image" }));
  fireEvent.error(document.querySelector("[data-image-slider-large]")!);
  expect(screen.getByText(/Image unavailable: b.png/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Previous image" }));
  expect(document.querySelector("[data-image-slider-large]")).toBeNull();
  expect(screen.getByText(/Image unavailable: a.png/)).toBeTruthy();
});

test("video opens in the same slider and stops when the next image is selected", async () => {
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  sheet(["shots/clip.webm", "shots/still.png"]);
  expect(screen.getByText(i18n.t("reader:files.media"))).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "clip.webm" }));
  const viewer = await screen.findByRole("dialog", { name: "clip.webm" });
  expect(viewer.querySelector("video:not([controls])")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Play" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Next item" }));
  expect(screen.getByText("2 of 2")).toBeTruthy();
  expect(pause).toHaveBeenCalled();
});

test("a slider decode failure returns focus from the removed seek to the viewer", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  sheet(["clip.webm", "still.png"]);
  fireEvent.click(screen.getByRole("button", { name: "clip.webm" }));
  const dialog = await screen.findByRole("dialog", { name: "clip.webm" });
  const video = dialog.querySelector("video")!;
  Object.defineProperty(video, "duration", { value: 10, configurable: true });
  fireEvent.loadedMetadata(video);
  screen.getByRole("slider", { name: "Playback position" }).focus();
  fireEvent.error(video);
  await waitFor(() => expect(document.activeElement).toBe(dialog));
  expect(screen.getByText("Video unavailable: clip.webm")).toBeTruthy();
  expect(screen.queryByRole("slider")).toBeNull();
});

test("an undecodable video poster shows an error instead of a play badge", () => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  sheet(["clip.webm"]);
  const button = screen.getByRole("button", { name: "clip.webm" });
  fireEvent.error(button.querySelector("video")!);
  expect(button.querySelector("[data-video-error]")).toBeTruthy();
  expect(button.textContent).not.toContain("▶");
});


test("the viewer hands focus back when a source or disabled input removes its owner, without stealing another control", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const item: SliderImage = { id: "clip", path: "clip.webm", alt: "clip", src: "clip.webm?v=1" };
  const select = vi.fn(), close = vi.fn();
  const view = render(<ImageSlider images={[item]} active={0} select={select} close={close} />);
  const dialog = await screen.findByRole("dialog", { name: "clip" });
  const load = () => { const video = dialog.querySelector("video")!; Object.defineProperty(video, "duration", { configurable: true, value: 10 }); fireEvent.loadedMetadata(video); return video; };
  load(); screen.getByRole("slider", { name: "Playback position" }).focus();
  view.rerender(<ImageSlider images={[{ ...item, src: "clip.webm?v=2" }]} active={0} select={select} close={close} />);
  await waitFor(() => expect(document.activeElement).toBe(dialog));
  const video = load(); screen.getByRole("slider", { name: "Playback position" }).focus();
  Object.defineProperty(video, "duration", { configurable: true, value: Infinity }); fireEvent.durationChange(video);
  await waitFor(() => expect(document.activeElement).toBe(dialog));
  const other = dialog.querySelector<HTMLButtonElement>("[data-image-slider-close]")!; other.focus();
  view.rerender(<ImageSlider images={[{ ...item, src: "clip.webm?v=3", showable: false }]} active={0} select={select} close={close} />);
  await waitFor(() => expect(screen.queryByRole("slider")).toBeNull());
  expect(document.activeElement).toBe(other);
});
