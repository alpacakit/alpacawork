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

test("one video plays at a time, a page put away stops it, and those that are gone are left alone", async () => {
  const main = render(<TaskVideo src="main.webm" />), other = render(<TaskVideo src="other.webm" />);
  const a = main.container.querySelector("video")!, b = other.container.querySelector("video")!;
  await act(async () => { await a.play(); await b.play(); });
  expect(a.paused).toBe(true); expect(b.paused).toBe(false);
  act(() => { window.dispatchEvent(new Event("pagehide")); });
  expect(b.paused).toBe(true);
  main.unmount(); other.unmount();
  const pause = vi.spyOn(b, "pause"); pause.mockClear();
  act(() => pauseTaskMedia());
  expect(pause).not.toHaveBeenCalled();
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
  press(">"); expect(element().playbackRate).toBe(3);
  press("<"); press("<"); expect(element().playbackRate).toBe(1);
  press("<"); press("<"); expect(element().playbackRate).toBe(0.2);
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

/** A playing video, its frame, and whether its controls stand over it; the clock is the test's. */
async function playingVideo(src: string) {
  render(<TaskVideo src={src} />);
  metadata();
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  const frame = document.querySelector<HTMLElement>("[data-video-frame]")!;
  const shown = () => frame.querySelector("[data-video-controls]")!.hasAttribute("data-shown");
  const pass = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
  expect(shown()).toBe(true);
  await act(async () => { fireEvent.click(element()); });
  expect(element().paused).toBe(false);
  return { frame, shown, pass };
}

test("the controls stand over a stopped video, and over a playing one only while the mouse is used on it", async () => {
  const { frame, shown, pass } = await playingVideo("shown.webm");
  const mouse = { pointerType: "mouse" };
  fireEvent.pointerMove(frame, mouse); pass(2900); expect(shown()).toBe(true);
  pass(200); expect(shown()).toBe(false);
  fireEvent.pointerMove(frame, mouse); expect(shown()).toBe(true);
  fireEvent.pointerLeave(frame, mouse); pass(200); expect(shown()).toBe(false);
  // Lying still on a button, the mouse keeps it there for its next click.
  const mute = screen.getByRole("button", { name: "Mute" });
  fireEvent.pointerMove(mute, mouse); pass(9000); expect(shown()).toBe(true);
  act(() => { fireEvent.pointerDown(mute, mouse); fireEvent.mouseDown(mute); fireEvent.pointerUp(mute, mouse); fireEvent.click(mute); }); pass(9000); expect(shown()).toBe(true);
  fireEvent.pointerLeave(frame, mouse); pass(200); expect(shown()).toBe(false);
  fireEvent.keyDown(frame, { key: "ArrowRight" }); expect(shown()).toBe(true);
  pass(3100); expect(shown()).toBe(false);
  await act(async () => { fireEvent.click(element()); });
  expect([element().paused, shown()]).toEqual([true, true]);
});

test("a control pressed with the pointer stays while it is held, and then leaves with the rest", async () => {
  const { frame, shown, pass } = await playingVideo("held.webm");
  const seek = screen.getByRole("slider", { name: "Playback position" });
  for (const pointerType of ["mouse", "touch"]) {
    act(() => { fireEvent.pointerDown(seek, { pointerType }); });
    expect(document.activeElement).toBe(seek);
    fireEvent.pointerLeave(frame, { pointerType }); pass(9000); expect(shown()).toBe(true);
    fireEvent.pointerUp(document.body, { pointerType }); pass(6100); expect(shown()).toBe(false);
  }
  // A key moves the bar the pointer left the focus on; only the keyboard's own walk to a control keeps it there.
  document.documentElement.dataset.input = "keyboard";
  onTestFinished(() => { delete document.documentElement.dataset.input; });
  fireEvent.keyDown(seek, { key: "ArrowRight" }); expect(shown()).toBe(true);
  pass(6100); expect(shown()).toBe(false);
  act(() => screen.getByRole("button", { name: "Mute" }).focus()); pass(9000); expect(shown()).toBe(true);
});

test("a video that waits for its data says so while its controls are away", async () => {
  const { frame, shown, pass } = await playingVideo("waits.webm");
  pass(3100); expect(shown()).toBe(false);
  expect(frame.querySelector("[data-video-waiting]")!.closest("[data-video-controls]")).toBeNull();
});

test("the black beside a picture takes a press as the picture does", async () => {
  const { frame } = await playingVideo("beside.webm");
  await act(async () => { fireEvent.pointerDown(frame, { pointerType: "mouse" }); fireEvent.click(frame); });
  expect(element().paused).toBe(true);
});

test("a press that began on a control and is let go over the picture leaves the video playing", async () => {
  const { frame } = await playingVideo("slipped.webm");
  // The browser gives such a click to what holds both.
  await act(async () => { fireEvent.pointerDown(screen.getByRole("button", { name: "Mute" }), { pointerType: "mouse" }); fireEvent.pointerUp(element(), { pointerType: "mouse" }); fireEvent.click(frame); });
  expect(element().paused).toBe(false);
});

test("the speed list, whose letting go the system may keep to itself, does not hold the controls", async () => {
  const { frame, shown, pass } = await playingVideo("list.webm");
  act(() => { fireEvent.pointerDown(screen.getByRole("combobox"), { pointerType: "mouse" }); });
  fireEvent.pointerLeave(frame, { pointerType: "mouse" }); pass(200); expect(shown()).toBe(false);
});

test("a body's frame is black past the picture, not the report's ground", () => {
  render(<TaskVideo src="black.webm" />);
  const frame = document.querySelector<HTMLElement>("[data-video-frame]")!;
  expect([frame.classList.contains("bg-scrim"), frame.classList.contains("bg-surface")]).toEqual([true, false]);
});

test("a finger's first tap on a playing video brings its controls, and the next one pauses it", async () => {
  const { shown, pass } = await playingVideo("tapped.webm");
  const tap = () => act(async () => { fireEvent.pointerDown(element(), { pointerType: "touch" }); fireEvent.click(element()); });
  pass(3100); expect(shown()).toBe(false);
  await tap(); expect([element().paused, shown()]).toEqual([false, true]);
  await tap(); expect([element().paused, shown()]).toEqual([true, true]);
});

test("the pointer over the seek sees the picture and the time it would go to, without moving the video", () => {
  render(<TaskVideo src="ahead.webm" />);
  Object.defineProperties(element(), { videoWidth: { value: 320, configurable: true }, videoHeight: { value: 180, configurable: true } });
  metadata(element(), 100);
  const at = element().currentTime;
  const seek = screen.getByRole("slider", { name: "Playback position" }).parentElement!.parentElement!;
  seek.getBoundingClientRect = () => ({ left: 0, width: 211, top: 0, height: 24, right: 211, bottom: 24, x: 0, y: 0, toJSON: () => ({}) });
  fireEvent.pointerMove(seek, { clientX: 105.5 });
  const preview = document.querySelector("[data-video-preview]")!;
  expect(preview.textContent).toBe("0:50");
  expect(preview.querySelector("video")!.getAttribute("src")).toBe("ahead.webm");
  expect(element().currentTime).toBe(at);
  fireEvent.pointerLeave(seek);
  expect(document.querySelector("[data-video-preview]")).toBeNull();
});
