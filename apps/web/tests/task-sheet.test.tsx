import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { useLayoutEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { TaskSheet, useSheetControl } from "../src/features/reader/TaskSheet";
import { PreservedSurface } from "../src/components/ui/preserved-surface";
import { useScreenHeight, type SheetControl } from "../src/components/ui/bottom-sheet";
import { FIRST_SHARE, sheetShare, setSheetShare } from "../src/state/sheets";

/** The phone's task sheet: how it rests once a finger lets go. */
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

let control: SheetControl;
function Grip({ children }: { children?: ReactNode }) {
  control = useSheetControl()!;
  return <div {...control.grip} data-test-grip>{children}</div>;
}
function Moving({ onClose = () => {}, children }: { onClose?: () => boolean | void; children?: ReactNode }) {
  const [whole, onWhole] = useState(false);
  return <TaskSheet whole={whole} onWhole={onWhole} onClose={onClose} rising={false}><Grip>{children}</Grip></TaskSheet>;
}
/** A mouse pressed on the sheet's grip, as the browser sends it: the sheet hears it (TaskSheet `begin`). */
const pressGrip = (frame: HTMLElement, y: number, time: number) => {
  const grip = frame.querySelector<HTMLElement>("[data-test-grip]")!;
  grip.dispatchEvent(pointer("pointerdown", y, time));
};
const pointer = (type: string, y: number, time: number) => {
  const event = new Event(type, { bubbles: true });
  Object.assign(event, { pointerId: 1, clientX: 0, clientY: y, isPrimary: true, button: 0, pointerType: "mouse" });
  Object.defineProperty(event, "timeStamp", { value: time });
  return event;
};

test("let go at the height it already stands at, a sheet rests as tall as it stands, not as tall as the screen", async () => {
  vi.stubGlobal("innerHeight", 915);
  setSheetShare(0.85);
  render(<Moving />);
  const frame = control.frame.current!;
  frame.getAnimations = () => [];
  vi.spyOn(frame, "getBoundingClientRect").mockImplementation(() => ({ top: 915 - Number.parseFloat(frame.style.height) }) as DOMRect);
  expect(frame.style.height).toBe("778px");
  await act(async () => {
    pressGrip(frame, 100, 100);
    frame.dispatchEvent(pointer("pointermove", 90, 300));
    frame.dispatchEvent(pointer("pointerup", 90, 500));
    await Promise.resolve();
  });
  expect(sheetShare.get()).toBe(0.85);
  expect(frame.dataset.sheetHeld).toBeUndefined();
  expect(frame.style.height).toBe("778px");
  expect(frame.style.transform).toBe("");
});

test("a press let go over what it opened (a menu over the header) ends there: a later move of the pointer leaves the sheet where it stands", async () => {
  vi.stubGlobal("innerHeight", 844);
  setSheetShare(2 / 3);
  render(<Moving />);
  const frame = control.frame.current!;
  frame.getAnimations = () => [];
  const menu = document.createElement("div"); document.body.append(menu);
  await act(async () => {
    pressGrip(frame, 300, 100);
    menu.dispatchEvent(pointer("pointerup", 300, 150));
    frame.dispatchEvent(pointer("pointermove", 100, 300));
    await Promise.resolve();
  });
  expect(frame.dataset.sheetHeld).toBeUndefined();
  expect(frame.style.transform).toBe("");
  expect(frame.style.height).toBe("563px");
  menu.remove();
});

test("a sheet gone while it is held (Back meanwhile) ends the press: a later move or let go does nothing", () => {
  vi.stubGlobal("innerHeight", 844);
  const view = render(<Moving />);
  const frame = control.frame.current!;
  act(() => pressGrip(frame, 300, 100));
  view.unmount();
  const errors: string[] = [];
  const collect = (event: ErrorEvent) => { errors.push(event.message); event.preventDefault(); };
  addEventListener("error", collect);
  try {
    window.dispatchEvent(pointer("pointermove", 200, 200));
    window.dispatchEvent(pointer("pointerup", 200, 300));
  } finally { removeEventListener("error", collect); }
  expect(errors).toEqual([]);
});

test("the hand's destination is stored before motion ends; a resize during settlement only fits the display", async () => {
  vi.stubGlobal("innerHeight", 915); setSheetShare(2 / 3);
  render(<Moving />);
  const frame = control.frame.current!; frame.getAnimations = () => [];
  vi.spyOn(frame, "getBoundingClientRect").mockImplementation(() => ({ top: 915 - Number.parseFloat(frame.style.height) }) as DOMRect);
  let finish!: () => void;
  const finished = new Promise<void>(resolve => { finish = resolve; });
  vi.spyOn(frame, "animate").mockReturnValue({ finished, cancel() {} } as unknown as Animation);
  act(() => {
    pressGrip(frame, 100, 100);
    window.dispatchEvent(pointer("pointermove", 250, 300));
    window.dispatchEvent(pointer("pointerup", 250, 500));
  });
  const saved = 460 / 915;
  expect(sheetShare.get()).toBe(saved);
  expect(localStorage.getItem("alpacawork.sheetHeight")).toBe(String(saved));
  act(() => { vi.stubGlobal("innerHeight", 650); window.dispatchEvent(new Event("resize")); });
  await act(async () => { finish(); await finished; });
  expect(frame.style.height).toBe(`${Math.round(saved * 650)}px`);
  expect(sheetShare.get()).toBe(saved);
});

test("a cancelled drag restores the stored destination without overwriting it", async () => {
  vi.stubGlobal("innerHeight", 915); setSheetShare(0.5); render(<Moving />);
  const frame = control.frame.current!; frame.getAnimations = () => [];
  vi.spyOn(frame, "getBoundingClientRect").mockReturnValue({ top: 457 } as DOMRect);
  await act(async () => {
    pressGrip(frame, 100, 100);
    window.dispatchEvent(pointer("pointermove", 250, 300));
    window.dispatchEvent(pointer("pointercancel", 250, 500));
    await Promise.resolve();
  });
  expect(sheetShare.get()).toBe(0.5); expect(frame.style.height).toBe("458px");
});

test("a sheet slid away whose unsaved changes are asked about first comes back to where it stood", async () => {
  vi.stubGlobal("innerHeight", 915); setSheetShare(2 / 3);
  const onClose = vi.fn(() => false);
  render(<Moving onClose={onClose} />);
  const frame = control.frame.current!; frame.getAnimations = () => [];
  vi.spyOn(frame, "getBoundingClientRect").mockImplementation(() => ({ top: 915 - Number.parseFloat(frame.style.height) }) as DOMRect);
  vi.spyOn(frame, "animate").mockImplementation(() => ({ ready: Promise.resolve(), finished: Promise.resolve(), cancel() {} }) as unknown as Animation);
  await act(async () => {
    pressGrip(frame, 310, 100);
    window.dispatchEvent(pointer("pointermove", 900, 300));
    window.dispatchEvent(pointer("pointerup", 900, 500));
    await Promise.resolve();
  });
  // Closing takes long enough to hold back frames, so the fall is started first.
  expect(vi.mocked(frame.animate).mock.lastCall![0]).toContainEqual({ transform: "translateY(calc(100% + 0px))" });
  expect(onClose).not.toHaveBeenCalled();
  // A press that comes before the frame finds the sheet already closing, so what it opens is not closed with it.
  act(() => { document.body.dispatchEvent(pointer("pointerdown", 100, 600)); });
  expect(onClose).toHaveBeenCalledOnce();
  await act(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  expect(onClose).toHaveBeenCalledOnce();
  expect(frame.style.height).toBe("610px");
  expect(frame.style.transform).toBe("");
});

test.each([
  ["however late its fall is drawn", false, 40],
  ["closed by the next press before the page is told of its fall", true, 30],
])("a sheet slid away, %s, goes on falling from where the screen has it: the picture left behind takes the fall's start", async (_, pressed, start) => {
  vi.stubGlobal("innerHeight", 915); setSheetShare(2 / 3);
  Object.defineProperty(document, "timeline", { configurable: true, value: { currentTime: 30 } });
  const made: { frames: Keyframe[]; startTime: number | null }[] = [];
  let told: (() => void) | undefined;
  const native = Object.getOwnPropertyDescriptor(Element.prototype, "animate");
  Object.defineProperty(Element.prototype, "animate", { configurable: true, writable: true, value: (frames: Keyframe[]) => {
    // The page is told when an animation started once it is on the screen; a cancelled animation forgets it.
    const animation = { frames, startTime: null as number | null, ready: new Promise<void>(done => { told ??= () => { animation.startTime = 40; done(); }; }),
      finished: new Promise(() => {}), cancel() { animation.startTime = null; } };
    made.push(animation);
    return animation;
  } });
  const closed = vi.fn();
  const Closing = () => {
    const [open, setOpen] = useState(true);
    return open ? <Moving onClose={() => { closed(); setOpen(false); }} /> : null;
  };
  try {
    render(<Closing />);
    const frame = control.frame.current!; frame.getAnimations = () => [];
    vi.spyOn(frame, "getBoundingClientRect").mockImplementation(() => ({ top: 915 - Number.parseFloat(frame.style.height) }) as DOMRect);
    act(() => {
      pressGrip(frame, 310, 100);
      window.dispatchEvent(pointer("pointermove", 900, 300));
      window.dispatchEvent(pointer("pointerup", 900, 500));
    });
    if (pressed) act(() => { document.body.dispatchEvent(pointer("pointerdown", 100, 520)); });
    else {
      for (let frames = 0; frames < 4; frames++) await act(() => new Promise(done => requestAnimationFrame(done)));
      expect(closed).not.toHaveBeenCalled();
      told!();
    }
    await act(() => vi.waitFor(() => expect(closed).toHaveBeenCalledOnce()));
    expect(made).toHaveLength(2);
    expect(made[1]!.frames).toEqual(made[0]!.frames);
    expect(made[1]!.startTime).toBe(start);
  } finally {
    Reflect.deleteProperty(document, "timeline");
    if (native) Object.defineProperty(Element.prototype, "animate", native);
    else delete (Element.prototype as { animate?: unknown }).animate;
  }
});

test.each([
  ["sinks with what it showed, then comes back up from there as tall as what it shows now", false],
  ["comes back at once where motion is reduced", true],
])("a sheet slid away over what it showed before %s", async (_, calm) => {
  vi.stubGlobal("innerHeight", 915); setSheetShare(2 / 3);
  if (calm) {
    const match = window.matchMedia;
    onTestFinished(() => { window.matchMedia = match; });
    window.matchMedia = (query) => query.includes("reduced-motion") ? { matches: true, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList : match(query);
  }
  let returned = false;
  const Two = () => {
    const [shows, show] = useState("T2");
    return <TaskSheet whole={shows === "T1"} onWhole={() => {}} shows={shows} returns={() => true} rising={false}
      onClose={() => { returned = true; show("T1"); }}><Grip /></TaskSheet>;
  };
  render(<Two />);
  const frame = control.frame.current!; frame.getAnimations = () => [];
  // Where the fall has the sheet when it is turned back: 800 px down the screen.
  vi.spyOn(frame, "getBoundingClientRect").mockImplementation(() => ({ top: 800, height: Number.parseFloat(frame.style.height) }) as DOMRect);
  let done: (() => void) | undefined;
  const moves: Keyframe[][] = [];
  frame.animate = ((frames: Keyframe[]) => {
    moves.push(frames);
    return { ready: Promise.resolve(), finished: new Promise<void>(resolve => { done = resolve; }), cancel() {} } as unknown as Animation;
  }) as typeof frame.animate;
  await act(async () => {
    pressGrip(frame, 310, 100);
    window.dispatchEvent(pointer("pointermove", 900, 300));
    window.dispatchEvent(pointer("pointerup", 900, 500));
    for (let frames = 0; frames < 3; frames++) await new Promise(next => requestAnimationFrame(next));
  });
  // The fall is on the screen, and what it showed falls with it.
  if (!calm) expect([moves.length, returned]).toEqual([1, false]);
  await act(() => vi.waitFor(() => expect(returned).toBe(true)));
  if (!calm) {
    expect(moves).toHaveLength(2);
    expect(moves[1]!.at(-1)).toEqual({ transform: "translateY(0px)" });
    expect(frame.style.transform).toBe("translateY(800px)");
    await act(async () => done!());
  }
  expect([control.frame.current, frame.style.height, frame.style.transform]).toEqual([frame, "915px", ""]);
});

const keptRaw = (raw: string | null) => {
  if (raw === null) localStorage.removeItem("alpacawork.sheetHeight"); else localStorage.setItem("alpacawork.sheetHeight", raw);
  window.dispatchEvent(new Event("pageshow"));
};

test("a sheet rises when first shown, and already stands when what covered it is gone", () => {
  const animate = vi.fn(() => ({ finished: new Promise(() => {}), cancel() {} }) as unknown as Animation);
  const native = Object.getOwnPropertyDescriptor(Element.prototype, "animate");
  Object.defineProperty(Element.prototype, "animate", { configurable: true, writable: true, value: animate });
  try {
    const page = (shown: boolean) => <PreservedSurface shown={shown}>
      <TaskSheet whole={false} onWhole={() => {}} onClose={() => {}} rising><Grip /></TaskSheet>
    </PreservedSurface>;
    const view = render(page(true));
    expect(animate).toHaveBeenCalledTimes(1);
    view.rerender(page(false));
    animate.mockClear();
    view.rerender(page(true));
    expect(animate).not.toHaveBeenCalled();
  } finally {
    if (native) Object.defineProperty(Element.prototype, "animate", native);
    else delete (Element.prototype as { animate?: unknown }).animate;
  }
});

test.each(["broken", "5"])("a kept height of %s stands at the first share and is not written over", (raw) => {
  keptRaw(raw);
  expect(sheetShare.get()).toBe(FIRST_SHARE);
  expect(localStorage.getItem("alpacawork.sheetHeight")).toBe(raw);
  keptRaw(null);
});

test("the whole screen and back again never replace what is kept, even an unreadable height", async () => {
  vi.stubGlobal("innerHeight", 915); keptRaw("broken"); render(<Moving />);
  const frame = control.frame.current!; frame.getAnimations = () => [];
  vi.spyOn(frame, "getBoundingClientRect").mockImplementation(() => ({ top: 915 - Number.parseFloat(frame.style.height) }) as DOMRect);
  vi.spyOn(frame, "animate").mockImplementation(() => ({ finished: Promise.resolve(), cancel() {} }) as unknown as Animation);
  await act(async () => { control.toggleWhole(); await Promise.resolve(); });
  expect(frame.style.height).toBe("915px");
  await act(async () => { control.toggleWhole(); await Promise.resolve(); });
  expect(frame.style.height).toBe("610px");
  expect(localStorage.getItem("alpacawork.sheetHeight")).toBe("broken");
  keptRaw(null);
});

/** A grip whose header opened something drawn elsewhere (a menu in a portal): the sheet only hears its own DOM. */
const MovingWithMenu = () => <Moving>{createPortal(<div data-test-menu />, document.body)}</Moving>;

test("a press in what the header opened elsewhere (a portal) does not move the sheet: only the sheet's own grip does", () => {
  vi.stubGlobal("innerHeight", 915); setSheetShare(0.5);
  render(<MovingWithMenu />);
  const frame = control.frame.current!; frame.getAnimations = () => [];
  const menu = document.querySelector<HTMLElement>("[data-test-menu]")!;
  act(() => {
    menu.dispatchEvent(pointer("pointerdown", 100, 100));
    window.dispatchEvent(pointer("pointermove", 300, 200));
  });
  expect(frame.dataset.sheetHeld).toBeUndefined();
  expect(frame.style.transform).toBe("");
  act(() => { window.dispatchEvent(pointer("pointerup", 300, 300)); });
  act(() => {
    pressGrip(frame, 100, 400);
    window.dispatchEvent(pointer("pointermove", 300, 500));
  });
  expect(frame.dataset.sheetHeld).toBe("");
  act(() => { window.dispatchEvent(pointer("pointerup", 300, 600)); });
});

function Heights({ children }: { children?: ReactNode }) {
  const first = useScreenHeight(), second = useScreenHeight();
  return <><output>{first}/{second}</output>{children}</>;
}

test("a resize before subscribing, later resizes, and a fresh mount reach every height reader", () => {
  const height = vi.spyOn(window, "innerHeight", "get").mockReturnValue(900);
  function BeforeSubscription() {
    useLayoutEffect(() => { height.mockReturnValue(700); window.dispatchEvent(new Event("resize")); }, []);
    return null;
  }
  const view = render(<Heights><BeforeSubscription /></Heights>);
  expect(view.getByRole("status").textContent).toBe("700/700");
  act(() => { height.mockReturnValue(650); window.dispatchEvent(new Event("resize")); });
  expect(view.getByRole("status").textContent).toBe("650/650");
  view.unmount(); height.mockReturnValue(500);
  const fresh = render(<Heights />);
  expect(fresh.getByRole("status").textContent).toBe("500/500");
});
