import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { createRef, useRef, useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { useInboxPage, usePageFlag } from "@/features/inbox/inbox-page";
import { PreservedSurface } from "@/components/ui/preserved-surface";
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

  test("usePageFlag clears its root attribute while hidden inside PreservedSurface and restores it on reveal", () => {
    function Flagged() {
      usePageFlag("data-page-reader-sheet");
      return <div />;
    }

    const view = render(<PreservedSurface shown><Flagged /></PreservedSurface>);
    expect(document.documentElement.hasAttribute("data-page-reader-sheet")).toBe(true);

    view.rerender(<PreservedSurface shown={false}><Flagged /></PreservedSurface>);
    expect(document.documentElement.hasAttribute("data-page-reader-sheet")).toBe(false);

    view.rerender(<PreservedSurface shown><Flagged /></PreservedSurface>);
    expect(document.documentElement.hasAttribute("data-page-reader-sheet")).toBe(true);
    view.unmount();
    expect(document.documentElement.hasAttribute("data-page-reader-sheet")).toBe(false);
  });

  test("useInboxPage mirrors form on documentElement and cleans up on unmount", () => {
    function Screen({ form }: { form: "columns" | "sheet" }) {
      useInboxPage(form);
      return null;
    }

    const view = render(<Screen form="columns" />);
    expect(document.documentElement.dataset.inboxPage).toBe("columns");

    view.rerender(<Screen form="sheet" />);
    expect(document.documentElement.dataset.inboxPage).toBe("sheet");

    view.unmount();
    expect(document.documentElement.dataset.inboxPage).toBeUndefined();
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

  test("ChatHeightEdge sets the root page flag while held and clears it on release or unmount", () => {
    startI18n();
    const column = createRef<HTMLDivElement>();
    const stage = createRef<HTMLDivElement>();

    function Host({ showEdge = true }: { showEdge?: boolean }) {
      const [panel, setPanel] = useState<HTMLDivElement | null>(null);
      return (
        <div data-inbox="columns">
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
    expect(document.documentElement.hasAttribute("data-page-inbox-chat-held")).toBe(true);

    fireEvent.lostPointerCapture(separator);
    expect(document.documentElement.hasAttribute("data-page-inbox-chat-held")).toBe(false);

    fireEvent.pointerDown(separator, { pointerId: 2, clientY: 200 });
    expect(document.documentElement.hasAttribute("data-page-inbox-chat-held")).toBe(true);
    view.rerender(<Host showEdge={false} />);
    expect(document.documentElement.hasAttribute("data-page-inbox-chat-held")).toBe(false);
  });
});
