import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { i18n, startI18n } from "@alpacawork/i18n";
import { NARROW_QUERY } from "@/state/view-store";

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

function setNarrowMatchMedia(narrow: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: query === NARROW_QUERY ? narrow : false,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
}

const FRAME = (number: number) => ({
  deliverable: {
    id: "D1",
    task: "T1",
    name: "Top screen",
    kind: "deliverable",
    note: null,
    created_at: "2026-12-13T10:00:00Z",
    dropped_at: null,
  },
  latest: 60,
  version: {
    number,
    turn: null,
    source: "agent",
    run: null,
    based_on: number > 1 ? number - 1 : null,
    change: `Change ${number}`,
    created_at: "2026-12-13T12:00:00Z",
  },
  parts: [
    { label: "screen", role: "whole", kind: "file", path: "screen.png", ref: null, repo: null, bound_version: number },
  ],
  run: null,
});

const HISTORY = [
  {
    number: 60,
    turn: { number: 3, from: "2026-12-13T14:45:00Z", live: false },
    source: "agent",
    change: "Latest adjustment",
    created_at: "2026-12-13T14:50:00Z",
    thumbnail: "screen",
    verdict_counts: { ok: 0, ng: 0 },
  },
  {
    number: 54,
    turn: null,
    source: "agent",
    change: "Checked version",
    created_at: "2026-12-13T14:10:00Z",
    thumbnail: "screen",
    verdict_counts: { ok: 2, ng: 0 },
  },
  {
    number: 52,
    turn: null,
    source: "agent",
    change: "Needs spacing fix",
    created_at: "2026-12-13T13:40:00Z",
    thumbnail: "screen",
    verdict_counts: { ok: 0, ng: 1 },
  },
];

describe("DeliverableStage mobile version history filter", () => {
  afterEach(() => {
    cleanup();
    mockRequest.mockReset();
    setNarrowMatchMedia(false);
  });

  it("keeps the verdict-only filter active after picking a version closes and reopens the drawer on mobile", async () => {
    setNarrowMatchMedia(true);
    mockRequest.mockImplementation(async (url: string) => {
      if (url.includes("versions=true")) {
        return url.includes("only=verdict") ? HISTORY.filter(r => r.verdict_counts.ok + r.verdict_counts.ng > 0) : HISTORY;
      }
      if (url.includes("checks=true")) return { deliverable: "D1", items: [] };
      const versionMatch = url.match(/[?&]version=(\d+)/);
      return FRAME(versionMatch ? Number(versionMatch[1]) : 60);
    });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={client}>
        <DeliverableStage onFollow={() => {}} target={{ kind: "deliverable", id: "D1" }} />
      </QueryClientProvider>,
    );

    const historyButton = await waitFor(() => {
      const btn = container.querySelector("[data-history-toggle]") as HTMLButtonElement | null;
      expect(btn).toBeTruthy();
      return btn!;
    });

    fireEvent.click(historyButton);
    const verdictFilter = await waitFor(() => {
      const btn = container.querySelector('[data-version-journal-filter] [data-seg="verdict"]') as HTMLButtonElement | null;
      expect(btn).toBeTruthy();
      expect(container.querySelector('[data-version-turn="3"] [data-version-row="60"]')).toBeTruthy();
      return btn!;
    });

    fireEvent.click(verdictFilter);
    expect(verdictFilter.getAttribute("aria-current")).toBe("true");
    const row52 = await waitFor(() => {
      expect(container.querySelector('[data-version-row="60"]')).toBeNull();
      const btn = container.querySelector('[data-version-row="52"]') as HTMLButtonElement | null;
      expect(btn).toBeTruthy();
      return btn!;
    });

    // Selecting a version on narrow screens closes the inline history drawer.
    fireEvent.click(row52);
    expect(container.querySelector('[data-version-journal-filter] [data-seg="verdict"]')).toBeNull();

    // Reopening the history drawer preserves the verdict-only filter.
    fireEvent.click(historyButton);
    const reopenedFilter = await waitFor(() => {
      const btn = container.querySelector('[data-version-journal-filter] [data-seg="verdict"]') as HTMLButtonElement | null;
      expect(btn).toBeTruthy();
      expect(container.querySelector('[data-version-row="52"]')).toBeTruthy();
      return btn!;
    });
    expect(reopenedFilter.getAttribute("aria-current")).toBe("true");
    expect(container.querySelector('[data-version-row="60"]')).toBeNull();
    expect(container.querySelector('[data-version-row="54"]')).toBeTruthy();
  });
});
