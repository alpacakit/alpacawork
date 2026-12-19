import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { i18n, startI18n } from "@alpacawork/i18n";

beforeAll(async () => {
  startI18n();
  await i18n.changeLanguage("ja");
});

const mockRequest = vi.hoisted(() => vi.fn());

vi.mock("@/data/queries", async original => ({
  ...(await original<object>()),
  useWorkspaceInfo: () => "root",
  useReaderTask: () => undefined,
  useWriteDisabled: () => true,
}));

vi.mock("@/data/resources", async original => ({
  ...(await original<object>()),
  api: { request: mockRequest },
  readDeliverable: (_client: unknown, _key: unknown, _signal: unknown, load: () => Promise<unknown>) => load(),
}));

import { DeliverableStage } from "@/features/reader/DeliverableStage";

const part = (label: string) => ({
  label,
  role: "whole" as const,
  kind: "url" as const,
  path: null,
  ref: `https://example.org/${label}`,
});

const PARTS = ["first", "second", "third", "fourth"].map(part);

const FRAME = {
  latest: 2,
  deliverable: { id: "D1", name: "Stage", note: "", task_id: "T1" },
  version: { turn: null, number: 2, based_on: 1, change: null, source: "agent", created_at: "2026-12-13T12:00:00Z" },
  parts: PARTS,
  preceding: 1,
  following: null,
  verdicts: [],
  addresses: [],
  run: null,
};

const COMPARE = {
  id: "D1",
  from: 1,
  to: 2,
  summary: { changed: 1, added: 1, removed: 0, unchanged: 2 },
  parts: [
    { label: "first", status: "changed", from: part("first"), to: part("first"), diff: null },
    { label: "second", status: "added", from: null, to: part("second"), diff: null },
    { label: "third", status: "unchanged", from: part("third"), to: part("third"), diff: null },
    { label: "fourth", status: "unchanged", from: part("fourth"), to: part("fourth"), diff: null },
  ],
};

describe("DeliverableStage part strip keyboard", () => {
  afterEach(() => {
    cleanup();
    mockRequest.mockReset();
  });

  it("steps parts with arrow keys so selection, content, focus, and reveal stay aligned, skipping fold controls at the ends", async () => {
    mockRequest.mockImplementation(async (url: string) => {
      if (url.includes("checks=true")) return { deliverable: "D1", items: [] };
      if (url.includes("from=1") && url.includes("to=2")) return COMPARE;
      return FRAME;
    });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={client}>
        <DeliverableStage target={{ kind: "deliverable", id: "D1" }} />
      </QueryClientProvider>,
    );

    const strip = await waitFor(() => {
      const el = container.querySelector<HTMLElement>("[data-stage-parts]");
      expect(el).toBeTruthy();
      expect(stripButtons(el!).length).toBe(4);
      return el!;
    });

    // Lay out the row so moving past its right edge has to scroll the chosen part into view.
    const buttonAt = (index: number) => strip.querySelectorAll<HTMLButtonElement>("[data-stage-toggle]")[index]!;
    strip.scrollLeft = 0;
    strip.getBoundingClientRect = () => new DOMRect(0, 0, 200, 40);
    strip.querySelectorAll<HTMLButtonElement>("[data-stage-toggle]").forEach((button, index) => {
      button.getBoundingClientRect = () => new DOMRect(index * 90 - strip.scrollLeft, 0, 80, 36);
    });

    const selected = () => strip.querySelector<HTMLButtonElement>('[data-stage-toggle][aria-pressed="true"]');
    const contentHref = () => container.querySelector<HTMLAnchorElement>("[data-deliverable-stage] a[href^='https://example.org/']")?.getAttribute("href");

    expect(selected()?.textContent).toBe("first");
    expect(contentHref()).toBe("https://example.org/first");
    buttonAt(0).focus();

    // At the first item, previous movement stops without changing selection or focus.
    expect(fireEvent.keyDown(buttonAt(0), { key: "ArrowLeft" })).toBe(false);
    expect(fireEvent.keyDown(buttonAt(0), { key: "ArrowUp" })).toBe(false);
    expect(selected()?.textContent).toBe("first");
    expect(document.activeElement).toBe(buttonAt(0));

    // Right and down advance; left and up retreat; content and focus move with the chosen part.
    expect(fireEvent.keyDown(buttonAt(0), { key: "ArrowRight" })).toBe(false);
    expect(selected()?.textContent).toBe("second");
    expect(contentHref()).toBe("https://example.org/second");
    expect(document.activeElement).toBe(buttonAt(1));

    expect(fireEvent.keyDown(buttonAt(1), { key: "ArrowDown" })).toBe(false);
    expect(selected()?.textContent).toBe("third");
    expect(contentHref()).toBe("https://example.org/third");
    expect(document.activeElement).toBe(buttonAt(2));
    expect(strip.scrollLeft).toBeGreaterThan(0);
    expect(buttonAt(2).getBoundingClientRect().right).toBeLessThanOrEqual(200);

    expect(fireEvent.keyDown(buttonAt(2), { key: "ArrowUp" })).toBe(false);
    expect(selected()?.textContent).toBe("second");
    expect(document.activeElement).toBe(buttonAt(1));

    expect(fireEvent.keyDown(buttonAt(1), { key: "ArrowRight" })).toBe(false);
    expect(fireEvent.keyDown(buttonAt(2), { key: "ArrowDown" })).toBe(false);
    expect(selected()?.textContent).toBe("fourth");
    expect(contentHref()).toBe("https://example.org/fourth");
    expect(document.activeElement).toBe(buttonAt(3));

    // At the last item, next movement stops; Tab keeps its normal behavior.
    expect(fireEvent.keyDown(buttonAt(3), { key: "ArrowRight" })).toBe(false);
    expect(fireEvent.keyDown(buttonAt(3), { key: "ArrowDown" })).toBe(false);
    expect(selected()?.textContent).toBe("fourth");
    expect(document.activeElement).toBe(buttonAt(3));
    expect(fireEvent.keyDown(buttonAt(3), { key: "Tab" })).toBe(true);
    expect(selected()?.textContent).toBe("fourth");

    // Compare mode: keep the changed part chosen and fold the unchanged parts away so only they remain in the row.
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-deliverable-modes] [data-seg="compare"]')!);
    const fold = await waitFor(() => {
      const control = strip.querySelector<HTMLButtonElement>("[data-part-fold]");
      expect(control).toBeTruthy();
      expect(control!.getAttribute("aria-expanded")).toBe("true");
      return control!;
    });
    fireEvent.click(buttonAt(0));
    fireEvent.click(fold);
    await waitFor(() => {
      expect(stripButtons(strip).map(button => button.textContent?.trim())).toEqual(["first", "second"]);
      expect(fold.getAttribute("aria-expanded")).toBe("false");
    });
    expect(selected()?.textContent).toBe("first");

    // Next movement from the last changed part stops before the fold control; the fold control ignores arrows.
    fireEvent.click(buttonAt(1));
    expect(selected()?.textContent).toBe("second");
    buttonAt(1).focus();
    expect(fireEvent.keyDown(buttonAt(1), { key: "ArrowRight" })).toBe(false);
    expect(selected()?.textContent).toBe("second");
    expect(document.activeElement).toBe(buttonAt(1));

    fold.focus();
    expect(fireEvent.keyDown(fold, { key: "ArrowDown" })).toBe(true);
    expect(selected()?.textContent).toBe("second");
    expect(document.activeElement).toBe(fold);

    // Once the unchanged pieces are unfolded, they join the same row of choices.
    fireEvent.click(fold);
    await waitFor(() => expect(stripButtons(strip).length).toBe(4));
    expect(fireEvent.keyDown(fold, { key: "ArrowRight" })).toBe(true);
    buttonAt(1).focus();
    expect(fireEvent.keyDown(buttonAt(1), { key: "ArrowRight" })).toBe(false);
    expect(buttonAt(2).textContent).toBe("third");
    expect(selected()?.textContent).toBe("third");
    expect(document.activeElement).toBe(buttonAt(2));
    expect(fireEvent.keyDown(buttonAt(2), { key: "ArrowDown" })).toBe(false);
    expect(buttonAt(3).textContent).toBe("fourth");
    expect(selected()?.textContent).toBe("fourth");
    expect(document.activeElement).toBe(buttonAt(3));
    expect(fireEvent.keyDown(buttonAt(3), { key: "ArrowRight" })).toBe(false);
    expect(selected()?.textContent).toBe("fourth");
    expect(document.activeElement).toBe(buttonAt(3));
  });
});

function stripButtons(strip: HTMLElement) {
  return [...strip.querySelectorAll<HTMLButtonElement>("[data-stage-toggle]")];
}
