import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { CodeBlock, SourceCode } from "../src/features/reader/CodeBlock";
import { forgetPaintedColours } from "../src/features/reader/diff/diff-colours";
import type { CodeFile, DiffColours } from "../src/features/reader/diff/diff-types";

const { COLOURS, calls } = vi.hoisted(() => ({
  COLOURS: [[[0, 5, "#cf222e", "#ff7b72"]]] as unknown as DiffColours,
  calls: [] as CodeFile[],
}));
vi.mock("../src/features/reader/diff/diff-runtime", () => ({
  highlightDiff: async (file: CodeFile) => { calls.push(file); return COLOURS; },
}));

class FakeIntersectionObserver {
  private readonly callback: IntersectionObserverCallback;
  constructor(callback: IntersectionObserverCallback) { this.callback = callback; }
  observe(target: Element) {
    this.callback([{ isIntersecting: true, target } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
  }
  disconnect() {}
  unobserve() {}
  takeRecords() { return []; }
  readonly root = null;
  readonly rootMargin = "";
  readonly thresholds = [];
}

beforeEach(() => {
  forgetPaintedColours();
  calls.length = 0;
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("CodeBlock highlights code via the shared Shiki pipeline when language is given and skips it when omitted", async () => {
  const plain = render(<CodeBlock text="plain text" />);
  expect(plain.container.textContent).toContain("plain text");
  expect(calls).toHaveLength(0);
  plain.unmount();

  const coloured = render(<CodeBlock text="const x = 1;" language="ts" />);
  await waitFor(() => {
    const token = coloured.container.querySelector<HTMLElement>("span[style*='--code-light']");
    expect(token?.textContent).toBe("const");
    expect(token?.style.getPropertyValue("--code-light")).toBe("#cf222e");
    expect(token?.style.getPropertyValue("--code-dark")).toBe("#ff7b72");
  });
  expect(calls).toEqual([{ kind: "file", path: "code.ts", text: "const x = 1;" }]);
  expect(coloured.container.querySelector("pre")?.textContent).toBe("const x = 1;");
});

test("SourceCode paints lines with Shiki, renders line numbers, and toggles line wrapping", async () => {
  const { container } = render(<SourceCode text={"const a = 1;\nexport default a;\n"} path="main.ts" header={<span>main.ts</span>} />);
  await waitFor(() => {
    const token = container.querySelector<HTMLElement>("span[style*='--code-light']");
    expect(token?.textContent).toBe("const");
  });
  expect(calls).toEqual([{ kind: "file", path: "main.ts", text: "const a = 1;\nexport default a;\n" }]);
  const frame = container.querySelector("[data-code-block]")!;
  expect(frame.hasAttribute("data-source-wrap")).toBe(false);
  const wrapButton = container.querySelector<HTMLButtonElement>("[data-source-head] [data-view-mark=wrap]")!;
  fireEvent.click(wrapButton);
  expect(frame.hasAttribute("data-source-wrap")).toBe(true);
});

test("SourceCode resets the copied state when switching to another file or version", async () => {
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  const { container, rerender } = render(<SourceCode text="const a = 1;" path="main.ts" copyKey="v1" />);
  const copyButton = () => container.querySelectorAll<HTMLButtonElement>("[data-source-head] button")[1]!;
  const beforeHtml = copyButton().innerHTML;
  fireEvent.click(copyButton());
  await waitFor(() => expect(copyButton().innerHTML).not.toBe(beforeHtml));
  rerender(<SourceCode text="const a = 1;" path="main.ts" copyKey="v2" />);
  expect(copyButton().innerHTML).toBe(beforeHtml);
  fireEvent.click(copyButton());
  await waitFor(() => expect(copyButton().innerHTML).not.toBe(beforeHtml));
  rerender(<SourceCode text="export const words = {};" path="words.ts" copyKey="v2" />);
  expect(copyButton().innerHTML).toBe(beforeHtml);
});
