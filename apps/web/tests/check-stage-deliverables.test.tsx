import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { z } from "zod";
import type { checkItemHistory } from "@alpacawork/contract";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  requestBytes: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${Object.entries(params).map(([k, v]) => `${k}=${v}`).join(",")}` : key,
    i18n: { language: "en" },
  }),
}));

vi.mock("@/data/queries", () => ({
  useWorkspaceInfo: (selector: (info: { root: string }) => unknown) => selector({ root: "/workspace" }),
}));

vi.mock("@/data/resources", () => ({
  FILE_READ_BYTES: 1024 * 1024,
  api: {
    request: mocks.request,
    requestBytes: mocks.requestBytes,
  },
}));

import { CheckStage } from "@/features/reader/CheckStage";
import { useInboxStore } from "@/features/inbox/state";
import { useViewStore } from "@/state/view-store";

type CheckHistory = z.infer<typeof checkItemHistory>;

const encode = (text: string) => new TextEncoder().encode(text);

function renderStage(seq?: number) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <CheckStage target={{ kind: "checklist", task: "T2", item: "C1", seq }} checklistItem={null} />
    </QueryClientProvider>,
  );
}

const HISTORY: CheckHistory = {
  task: "T2",
  item: "C1",
  text: "Every field has a visible label",
  verdicts: [
    {
      seq: 3,
      kind: "ng",
      at: "2026-12-07T06:10:00Z",
      run_id: "R1",
      note: "A label is missing.",
      subjects: [
        {
          deliverable: "D1",
          name: "Registration form",
          version: 1,
          preview: { label: "Text", kind: "file", path: "draft.txt", ref: null },
        },
      ],
      evidence: [
        {
          deliverable: "D2",
          version: 1,
          name: "Field inspection",
          preview: { label: "Text", kind: "file", path: "review.txt", ref: null },
          parts: [
            {
              label: "Text",
              role: "whole",
              kind: "file",
              path: "review.txt",
              ref: null,
              source_version: null,
              source_label: null,
              area_x: null,
              area_y: null,
              area_w: null,
              area_h: null,
            },
          ],
        },
      ],
      addressedBy: [],
    },
    {
      seq: 7,
      kind: "ok",
      at: "2026-12-10T15:00:00Z",
      run_id: "R9",
      note: "Verified.",
      subjects: [
        {
          deliverable: "D1",
          name: "Registration form",
          version: 2,
          preview: { label: "Text", kind: "file", path: "form.txt", ref: null },
        },
        {
          deliverable: "D1",
          name: "Registration form",
          version: 3,
          preview: { label: "Text", kind: "file", path: "form.txt", ref: null },
        },
        {
          deliverable: "D3",
          name: "Release notes",
          version: 1,
          preview: { label: "Text", kind: "file", path: "notes.txt", ref: null },
        },
      ],
      evidence: [],
      addressedBy: [],
    },
  ],
};

const FILE_BODIES: Record<string, string> = {
  "/api/deliverables/D1/versions/1/parts/Text": "Name",
  "/api/deliverables/D1/versions/2/parts/Text": "Name",
  "/api/deliverables/D1/versions/3/parts/Text": "Name, email",
  "/api/deliverables/D3/versions/1/parts/Text": "Form labels updated",
  "/api/deliverables/D2/versions/1/parts/Text": "Missing email label",
};

function stubApi() {
  mocks.request.mockResolvedValue(HISTORY);
  mocks.requestBytes.mockImplementation(async (url: string) => encode(FILE_BODIES[url] ?? ""));
}

afterEach(() => {
  cleanup();
  useViewStore.setState({ view: null });
  mocks.request.mockReset();
  mocks.requestBytes.mockReset();
});

describe("CheckStage verdict deliverables", () => {
  test("lists all inspected versions on a multi-version verdict, switches the preview frame, and opens the chosen version", async () => {
    stubApi();
    const { container } = renderStage(7);

    await waitFor(() => expect(container.querySelectorAll("[data-verdict-subject]").length).toBe(3));
    expect(container.querySelector("[data-verdict-evidence]")).toBeNull();

    const buttons = [...container.querySelectorAll<HTMLButtonElement>("[data-verdict-subject]")];
    expect(buttons.map(btn => btn.dataset.verdictSubject)).toEqual(["D1@2", "D1@3", "D3@1"]);
    expect(buttons[0]!.getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(container.querySelector("[data-annotated-document]")?.textContent).toContain("Name"));

    fireEvent.click(buttons[1]!);
    expect(buttons[1]!.getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(container.querySelector("[data-annotated-document]")?.textContent).toContain("Name, email"));

    fireEvent.click(buttons[2]!);
    expect(buttons[2]!.getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(container.querySelector("[data-annotated-document]")?.textContent).toContain("Form labels updated"));

    const openBtn = container.querySelector<HTMLButtonElement>("[data-open-inspected-deliverable]")!;
    fireEvent.click(openBtn);
    expect(useViewStore.getState().view).toBe("deliverable:D3@1");
    expect(useInboxStore.getState().sourceCheckByTask["T2"]).toEqual({ itemId: "C1", deliverableId: "D3" });
  });

  test("keeps single-subject layout unchanged while showing an entry to open evidence deliverables from the verdict", async () => {
    stubApi();
    const { container } = renderStage(3);

    await waitFor(() => expect(container.querySelector("[data-verdict-evidence]")).toBeTruthy());
    expect(container.querySelector("[data-verdict-subjects]")).toBeNull();

    const openSubjectBtn = container.querySelector<HTMLButtonElement>("[data-open-inspected-deliverable]")!;
    expect(openSubjectBtn.textContent).toContain("Registration form");

    const evidenceBtn = container.querySelector<HTMLButtonElement>('[data-open-evidence-deliverable="D2@1"]')!;
    expect(evidenceBtn.textContent).toContain("Field inspection");
    expect(evidenceBtn.textContent).toContain("TXT");
    fireEvent.click(evidenceBtn);

    expect(useViewStore.getState().view).toBe("deliverable:D2@1");
    expect(useInboxStore.getState().sourceCheckByTask["T2"]).toEqual({ itemId: "C1", deliverableId: "D2" });
  });

  test("does not turn a change-only crop into an evidence thumbnail when the preview is absent", async () => {
    stubApi();
    const history = structuredClone(HISTORY);
    const evidence = history.verdicts[0]!.evidence[0]!;
    evidence.preview = null;
    evidence.parts[0] = { ...evidence.parts[0]!, role: "change", path: "crop.png" };
    mocks.request.mockResolvedValue(history);
    const { container } = renderStage(3);

    await waitFor(() => expect(container.querySelector("[data-open-evidence-deliverable]")).toBeTruthy());
    expect(container.querySelector("[data-verdict-evidence] img")).toBeNull();
  });
});
