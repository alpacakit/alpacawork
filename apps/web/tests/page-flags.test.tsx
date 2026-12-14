import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { createRef, useRef, useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { useInboxPage, usePageFlag } from "@/features/inbox/inbox-page";
import { ChatHeightEdge } from "@/features/inbox/chat-height";
import { useFramePlacement } from "@/features/coordinator/use-frame-placement";
import { startI18n } from "@alpacawork/i18n";

afterEach(() => {
  cleanup();
});

describe("page root flags and flow placement", () => {
  test("usePageFlag keeps a root attribute across overlapping owners and clears it when the last unmounts", () => {
    function Owner({ active }: { active: boolean }) {
      usePageFlag("data-page-reader-sheet", active);
      return null;
    }

    const first = render(<Owner active />);
    expect(document.documentElement.hasAttribute("data-page-reader-sheet")).toBe(true);

    const second = render(<Owner active />);
    first.unmount();
    expect(document.documentElement.hasAttribute("data-page-reader-sheet")).toBe(true);

    second.rerender(<Owner active={false} />);
    expect(document.documentElement.hasAttribute("data-page-reader-sheet")).toBe(false);
    second.unmount();
  });

  test("useInboxPage mirrors form and rail mode on documentElement and cleans up on unmount", () => {
    function Screen({ rail }: { rail: "hover" | "pinned" }) {
      useInboxPage("columns", rail);
      return null;
    }

    const view = render(<Screen rail="hover" />);
    expect(document.documentElement.dataset.inboxPage).toBe("columns");
    expect(document.documentElement.dataset.inboxPageRail).toBe("hover");

    view.rerender(<Screen rail="pinned" />);
    expect(document.documentElement.dataset.inboxPageRail).toBe("pinned");

    view.unmount();
    expect(document.documentElement.dataset.inboxPage).toBeUndefined();
    expect(document.documentElement.dataset.inboxPageRail).toBeUndefined();
  });

  test("useFramePlacement in flow mode defers initial shape measurement past the mount layout pass", () => {
    const rafQueue: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    const cancelSpy = vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");

    function FlowHost() {
      const card = useRef<HTMLDivElement>(null);
      const panel = useRef<HTMLDivElement>(null);
      const entrance = useRef<HTMLDivElement>(null);
      useFramePlacement({ mode: "flow", surfaces: { card, panel, entrance }, open: true, expanded: false, own: null, ceiling: 12 });
      return <div ref={card}><div data-composer-frame /></div>;
    }

    try {
      const view = render(<FlowHost />);
      expect(rectSpy).not.toHaveBeenCalled();
      expect(rafQueue).toHaveLength(1);

      act(() => { rafQueue[0]!(16); });
      expect(rectSpy).toHaveBeenCalledTimes(1);
      view.unmount();
    } finally {
      rafSpy.mockRestore();
      cancelSpy.mockRestore();
      rectSpy.mockRestore();
    }
  });

  test("ChatHeightEdge marks the inbox ancestor while held and clears it on release or unmount", () => {
    startI18n();
    const inbox = createRef<HTMLDivElement>();
    const column = createRef<HTMLDivElement>();
    const stage = createRef<HTMLDivElement>();

    function Host({ showEdge = true }: { showEdge?: boolean }) {
      const [panel, setPanel] = useState<HTMLDivElement | null>(null);
      return (
        <div ref={inbox} data-inbox="columns">
          <div ref={column}>
            <div ref={stage} />
            <div ref={setPanel} />
            {showEdge && <ChatHeightEdge columnRef={column} stageRef={stage} panel={panel} />}
          </div>
        </div>
      );
    }

    const view = render(<Host />);
    const separator = view.getByRole("separator");
    fireEvent.pointerDown(separator, { pointerId: 1, clientY: 200 });
    expect(inbox.current!.hasAttribute("data-inbox-chat-held")).toBe(true);

    fireEvent.lostPointerCapture(separator);
    expect(inbox.current!.hasAttribute("data-inbox-chat-held")).toBe(false);

    fireEvent.pointerDown(separator, { pointerId: 2, clientY: 200 });
    expect(inbox.current!.hasAttribute("data-inbox-chat-held")).toBe(true);
    view.rerender(<Host showEdge={false} />);
    expect(inbox.current!.hasAttribute("data-inbox-chat-held")).toBe(false);
  });
});
