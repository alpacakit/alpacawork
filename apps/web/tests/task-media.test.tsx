import { afterEach, beforeAll, beforeEach, expect, test, vi, onTestFinished } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { startI18n, i18n } from "@alpacawork/i18n";
import { TaskVideo, pauseTaskMedia } from "../src/features/reader/TaskMedia";
import { useToasts } from "../src/lib/notify";
import { Profiler } from "react";

/** What the video's failures said: toasts, not a line under the video. */
const said = () => useToasts.getState().toasts.filter(toast => toast.kind === "error").map(toast => String(toast.text)).join(" ");

beforeAll(async () => { startI18n(); await i18n.changeLanguage("en"); });
beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (this: HTMLMediaElement) {
    Object.defineProperty(this, "paused", { value: true, configurable: true }); this.dispatchEvent(new Event("pause"));
  });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async function (this: HTMLMediaElement) {
    Object.defineProperty(this, "paused", { value: false, configurable: true }); this.dispatchEvent(new Event("play"));
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const element = () => document.querySelector("video")!;
const metadata = (v = element(), duration = 120) => {
  Object.defineProperty(v, "readyState", { value: 1, configurable: true });
  Object.defineProperty(v, "duration", { value: duration, configurable: true }); fireEvent.loadedMetadata(v);
};

test("equal media notifications retain the rendered controls", () => {
  const committed = vi.fn();
  render(<Profiler id="video" onRender={committed}><TaskVideo viewer src="clip.webm" /></Profiler>);
  metadata();
  element().currentTime = 25; fireEvent.timeUpdate(element());
  committed.mockClear();
  for (let i = 0; i < 10; i++) fireEvent.timeUpdate(element());
  // Development React may commit its first bailout after a changed value; subsequent equal events must not repeat it.
  expect(committed.mock.calls.length).toBeLessThanOrEqual(1);
  element().currentTime = 26; fireEvent.timeUpdate(element());
  expect(committed).toHaveBeenCalled();
  expect(screen.getByRole("slider", { name: "Playback position" }).getAttribute("aria-valuetext")).toBe("0:26 / 2:00");
});

test("live media events drive the control row and unknown duration cannot seek", () => {
  render(<TaskVideo viewer src="clip.webm" aria-label="clip" />);
  expect(element().controls).toBe(false);
  expect((screen.getByRole("slider", { name: "Playback position" }) as HTMLInputElement).disabled).toBe(true);
  metadata();
  element().currentTime = 25; fireEvent.timeUpdate(element());
  expect(screen.getByRole("slider", { name: "Playback position" }).getAttribute("aria-valuetext")).toBe("0:25 / 2:00");
  fireEvent.play(element());
  Object.defineProperty(element(), "paused", { value: false, configurable: true }); fireEvent.play(element());
  expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Pause" }));
  expect(screen.getByRole("button", { name: "Play" })).toBeTruthy();
  metadata(element(), Infinity);
  expect((screen.getByRole("slider", { name: "Playback position" }) as HTMLInputElement).disabled).toBe(true);
  expect(screen.getByRole("slider", { name: "Playback position" }).getAttribute("aria-valuetext")).not.toMatch(/Infinity|NaN/);
});

test("a play rejection leaves a usable paused player and a readable reason, distinct from a decode failure", async () => {
  render(<TaskVideo viewer src="clip.webm" aria-label="clip" />);
  vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(new DOMException("denied", "NotAllowedError"));
  fireEvent.click(screen.getByRole("button", { name: "Play" }));
  await waitFor(() => expect(said()).toContain("Could not start"));
  expect(document.querySelector("[data-video-status]")).toBeNull();
  fireEvent.error(element());
  expect(screen.getByRole("status").textContent).toContain("Video unavailable: clip");
  expect(screen.queryByRole("slider")).toBeNull();
});

test("a start the player was stopped out of before its data came is no failure", async () => {
  render(<TaskVideo src="slow.webm" aria-label="clip" />);
  const before = said();
  let stopped!: (reason: unknown) => void;
  vi.mocked(HTMLMediaElement.prototype.play).mockImplementationOnce(() => new Promise<void>((_, reject) => { stopped = reject; }));
  fireEvent.click(screen.getByRole("button", { name: "Play" }));
  await act(async () => { pauseTaskMedia(); stopped(new DOMException("interrupted by pause()", "AbortError")); });
  expect(said()).toBe(before);
  expect(screen.getByRole("button", { name: "Play" })).toBeTruthy();
});

for (const kind of ["reject", "absent"] as const) test(`fullscreen ${kind} restores inline controls and reports the failure`, async () => {
  render(<TaskVideo viewer src="clip.webm" />);
  if (kind !== "absent") Object.defineProperty(element(), "requestFullscreen", { configurable: true,
    value: () => Promise.reject(new Error("denied")) });
  fireEvent.click(screen.getByRole("button", { name: "Full screen" }));
  await waitFor(() => expect(said()).toContain("Could not open full screen"));
  expect(element().controls).toBe(false);
  expect(element().hasAttribute("data-video-fullscreen")).toBe(false);
});

test("WebKit begin/end are browser-boundary signals; source replacement clears the old lifetime", () => {
  const view = render(<TaskVideo viewer src="first.webm" />);
  const first = element();
  fireEvent(first, new Event("webkitbeginfullscreen"));
  expect(first.controls).toBe(true);
  expect(first.hasAttribute("data-video-fullscreen")).toBe(true);
  fireEvent(first, new Event("webkitendfullscreen"));
  expect(first.controls).toBe(false);
  metadata(first, 8000);
  view.rerender(<TaskVideo viewer src="second.webm" />);
  expect(element()).not.toBe(first);
  expect(first.paused).toBe(true);
  expect((screen.getByRole("slider", { name: "Playback position" }) as HTMLInputElement).disabled).toBe(true);
  fireEvent(first, new Event("webkitbeginfullscreen"));
  expect(element().controls).toBe(false);
});

test("unmount pauses a play whose promise completes after its video has left", async () => {
  let finish!: () => void;
  vi.mocked(HTMLMediaElement.prototype.play).mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  const view = render(<TaskVideo viewer src="clip.webm" />);
  const removed = element();
  fireEvent.click(screen.getByRole("button", { name: "Play" }));
  view.unmount();
  await act(async () => { Object.defineProperty(removed, "paused", { value: false, configurable: true }); finish(); });
  expect(removed.paused).toBe(true);
});

test("a recording starts where it was last left, wherever it is shown next, and never past its end", () => {
  const left = render(<TaskVideo src="left.webm" />);
  metadata();
  element().currentTime = 7;
  left.unmount();
  // Away before its head arrived: the place stays.
  render(<TaskVideo src="left.webm" />).unmount();
  const again = render(<TaskVideo viewer src="left.webm" />);
  metadata(element(), 5);
  expect(element().currentTime).toBe(5);
  element().currentTime = 0;
  again.unmount();
  render(<TaskVideo src="left.webm" />);
  metadata();
  expect(element().currentTime).toBeLessThan(0.01);
});

test("a video playing in a frame plays on in the page built again round it, and a second one on the page leaves it alone", () => {
  const frame = render(<div key="small"><TaskVideo src="frame.webm" /></div>);
  metadata();
  fireEvent.click(screen.getByRole("button", { name: "Play" }));
  element().currentTime = 4;
  frame.rerender(<section key="large"><TaskVideo src="frame.webm" /></section>);
  metadata();
  expect([element().currentTime, element().paused]).toEqual([4, false]);
  const second = render(<TaskVideo src="frame.webm" />);
  const other = second.container.querySelector("video")!;
  metadata(other);
  expect([element().paused, other.paused]).toEqual([false, true]);
});

test("a fullscreen request that enters after unmount leaves only its old video and cannot restore native inline controls", async () => {
  let finish!: () => void;
  const view = render(<TaskVideo viewer src="clip.webm" />);
  const removed = element();
  Object.defineProperty(removed, "requestFullscreen", { value: () => new Promise<void>(resolve => { finish = resolve; }) });
  const exit = vi.fn(async () => { Object.defineProperty(document, "fullscreenElement", { value: null, configurable: true }); });
  Object.defineProperty(document, "exitFullscreen", { value: exit, configurable: true });
  fireEvent.click(screen.getByRole("button", { name: "Full screen" }));
  view.unmount();
  await act(async () => {
    Object.defineProperty(document, "fullscreenElement", { value: removed, configurable: true }); finish();
  });
  expect(exit).toHaveBeenCalledTimes(1);
  expect(removed.controls).toBe(false);
  delete (document as unknown as { fullscreenElement?: Element | null }).fullscreenElement;
  delete (document as unknown as { exitFullscreen?: () => Promise<void> }).exitFullscreen;
});

test("volume zero can be unmuted, volume changes unmute, and labels follow the element", () => {
  render(<TaskVideo viewer src="clip.webm" />);
  fireEvent.change(screen.getByRole("slider", { name: "Volume" }), { target: { value: "0" } });
  fireEvent.volumeChange(element());
  fireEvent.click(screen.getByRole("button", { name: "Unmute" }));
  fireEvent.volumeChange(element());
  expect(element().volume).toBe(1);
  expect(element().muted).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Mute" }));
  fireEvent.volumeChange(element());
  expect(screen.getByRole("button", { name: "Unmute" })).toBeTruthy();
  fireEvent.change(screen.getByRole("slider", { name: "Volume" }), { target: { value: "0.3" } });
  expect(element().muted).toBe(false);
  expect(element().volume).toBe(.3);
});

test("one registry stops videos in both documents, pagehide stops the detached-window element, and cleanup unregisters it", async () => {
  const frame = document.createElement("iframe"); document.body.append(frame);
  const at = frame.contentDocument!;
  const main = render(<TaskVideo src="main.webm" />);
  const other = render(<TaskVideo src="other.webm" />, { container: at.body });
  const a = main.container.querySelector("video")!, b = at.querySelector("video")!;
  // jsdom gives the iframe its own unimplemented media prototype too.
  b.play = a.play.bind(b); b.pause = a.pause.bind(b);
  await act(async () => { await a.play(); await b.play(); });
  expect(a.paused).toBe(true); expect(b.paused).toBe(false);
  act(() => { at.defaultView!.dispatchEvent(new Event("pagehide")); });
  expect(b.paused).toBe(true);
  other.unmount();
  const pause = vi.spyOn(b, "pause"); pause.mockClear();
  act(() => pauseTaskMedia());
  expect(pause).not.toHaveBeenCalled();
  frame.remove();
});


test("a media write failure reports its cause and draws the real value, then a successful action recovers", () => {
  render(<TaskVideo viewer src="clip.webm" />);
  const recorded = vi.spyOn(console, "error").mockImplementation(() => {});
  Object.defineProperty(element(), "volume", { configurable: true, get: () => 1, set: () => { throw new Error("injected volume setter"); } });
  fireEvent.change(screen.getByRole("slider", { name: "Volume" }), { target: { value: "0" } });
  expect(said()).toContain("Could not change");
  expect(recorded).toHaveBeenCalledWith("[task video controls]", expect.any(Error));
  expect((screen.getByRole("slider", { name: "Volume" }) as HTMLInputElement).value).toBe("1");
  fireEvent.click(screen.getByRole("button", { name: "Mute" }));
  expect(screen.queryByRole("status")).toBeNull();
  expect(element().muted).toBe(true);
});

test("both ranges own focus on pointer start and seek arrows move five seconds independent of length", () => {
  render(<TaskVideo viewer src="ranges.webm" />);
  metadata(element(), 8000);
  const seek = screen.getByRole("slider", { name: "Playback position" });
  fireEvent.pointerDown(seek, { pointerType: "touch" });
  expect(document.activeElement).toBe(seek);
  fireEvent.keyDown(seek, { key: "ArrowRight" });
  expect(element().currentTime).toBeCloseTo(5.001);
  fireEvent.keyDown(seek, { key: "ArrowLeft" });
  expect(element().currentTime).toBeCloseTo(.001);
  const volume = screen.getByRole("slider", { name: "Volume" });
  fireEvent.pointerDown(volume, { pointerType: "touch" });
  expect(document.activeElement).toBe(volume);
});

test("a body's video takes the player's keys while the focus is in it, and leaves typing and shortcuts alone", async () => {
  const open = vi.fn();
  render(<><TaskVideo src="keys.webm" expand={{ open }} /><input aria-label="note" /></>);
  metadata(element(), 120);
  const frame = document.querySelector<HTMLElement>("[data-video-frame]")!;
  const press = (key: string, more = {}) => fireEvent.keyDown(frame, { key, ...more });
  await act(async () => { press(" "); });
  expect(element().paused).toBe(false);
  await act(async () => { press("k"); });
  expect(element().paused).toBe(true);
  press("ArrowRight"); press("ArrowRight"); press("ArrowLeft");
  expect(element().currentTime).toBe(5);
  press("m"); expect(element().muted).toBe(true);
  press(">"); expect(element().playbackRate).toBe(2);
  press("<"); expect(element().playbackRate).toBe(1);
  press("f"); expect(open).toHaveBeenCalledTimes(1);
  press("f", { metaKey: true });
  fireEvent.keyDown(screen.getByLabelText("note"), { key: "f" });
  expect(open).toHaveBeenCalledTimes(1);
});

test("the info mark lists the keys as they work here: the arrows move in a body's video, and with Shift where they move between items", async () => {
  const listed = async () => {
    fireEvent.pointerEnter(screen.getByRole("button", { name: "Keyboard shortcuts" }), { pointerType: "mouse" });
    const card = await waitFor(() => { const found = document.querySelector("[data-video-keys-card]"); expect(found).toBeTruthy(); return found!; });
    return [...card.querySelectorAll("dt")].map(name => `${name.textContent}: ${[...name.nextElementSibling!.children].map(key => key.textContent).join(" ")}`);
  };
  render(<TaskVideo src="keys-body.webm" />); metadata();
  // After a key, too, the card leaves the focus in the video, where its keys work.
  const frame = document.querySelector<HTMLElement>("[data-video-frame]")!;
  frame.focus();
  document.documentElement.dataset.input = "keyboard";
  onTestFinished(() => { delete document.documentElement.dataset.input; });
  expect(await listed()).toContain("Back / forward 5 s: ← →");
  expect(document.activeElement).toBe(frame);
  cleanup();
  render(<TaskVideo viewer paged src="keys-viewer.webm" />); metadata(element(), 10);
  expect(await listed()).toEqual(expect.arrayContaining(["Back / forward 1 s: Shift ← →", "Previous / next item: ← →"]));
});
