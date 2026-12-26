import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { i18n, startI18n } from "@alpacawork/i18n";
import { deliverableComparison, deliverableFrame } from "@alpacawork/contract";
import { queryClient } from "@/data/query-client";
import type { DeliverableViewerTarget } from "@/domain/viewer-target";
import { ANALYSIS_DESK } from "@/features/inbox/analysis-desk-address";
import { deskModel, DeskTabsContext, openDeskTab } from "@/features/inbox/desk-tabs";
import * as inbox from "@/features/inbox/state";
import { deliverableReadOptions } from "@/data/deliverables";
import { DeliverableFrame } from "@/features/reader/DeliverableFrame";
import { DeliverableStage } from "@/features/reader/DeliverableStage";
import { dto, screenData, TestWorkspace } from "./fixtures";

beforeAll(async () => { await startI18n(); await i18n.changeLanguage("en"); });
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.restoreAllMocks();
  const { store, preferences, defaults } = deskModel(ANALYSIS_DESK);
  store.setState(store.getInitialState(), true);
  preferences.set(defaults());
});

test("a history reference only links to a tab showing the same version and view", async () => {
  const owner = dto().id;
  const id = "D1";
  const created = "2026-01-01T00:00:00Z";
  const data = screenData();
  const parts = ["Summary", "Details"].map(label => ({
    label, role: "whole" as const, kind: "url" as const, ref: "https://example.test", path: null,
  }));
  const seed = () => {
    for (const number of [1, 2, 3]) {
      const frame = {
        latest: 3, deliverable: { id, name: "Receipt", note: "", task_id: owner },
        version: { number, based_on: number > 1 ? number - 1 : null, change: null, turn: null, created_at: created, source: "manual" },
        parts, following: number < 3 ? number + 1 : null, preceding: number > 1 ? number - 1 : null,
        verdicts: [], addresses: [], run: null,
      };
      const params: Record<string, string>[] = [{ id, version: String(number) }];
      if (number === 3) params.push({ id });
      for (const param of params) queryClient.setQueryData(deliverableReadOptions(data.info.root, deliverableFrame, param).queryKey, frame);
    }
    for (const [from, to] of [[1, 2], [1, 3], [2, 3]] as const) {
      queryClient.setQueryData(deliverableReadOptions(data.info.root, deliverableComparison, { id, from: String(from), to: String(to) }).queryKey, {
        id, from, to, summary: { added: 0, removed: 0, changed: 2, unchanged: 0 },
        parts: parts.map(part => ({ label: part.label, status: "changed", from: part, to: part, diff: null })),
      });
    }
  };
  seed();
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise(() => {}));
  const open = vi.spyOn(inbox, "openInboxDeliverable").mockImplementation(() => {});
  const target = { kind: "deliverable", id, version: 2, mode: "compare", against: 1, part: "Details" } as const;
  act(() => {
    deskModel(ANALYSIS_DESK).store.setState({ rightVisible: true });
    openDeskTab(ANALYSIS_DESK, { kind: "deliverable", deliverableId: id, owner,
      version: target.version, mode: target.mode, against: target.against, part: target.part });
  });
  const scene = (shown: DeliverableViewerTarget, requested: DeliverableViewerTarget = target) => (
    <TestWorkspace data={data}>
      <DeskTabsContext value={ANALYSIS_DESK}>
        <div data-reference="">
          <DeliverableFrame onFollow={() => {}} deliverable={id} version={requested.version} against={requested.against}
            show={requested.mode} part={requested.part} inHistory size="inline" />
        </div>
        <div data-tab-body=""><DeliverableStage onFollow={() => {}} target={shown} /></div>
      </DeskTabsContext>
    </TestWorkspace>
  );
  const { container, rerender } = render(scene({ ...target, version: 3 }));
  const reference = container.querySelector("[data-reference]")!;
  const tabBody = container.querySelector("[data-tab-body]")!;
  const shownLink = () => reference.querySelector("[data-deliverable-shown]");
  const openButton = () => reference.querySelector("[data-frame-open]");
  await waitFor(() => expect(openButton()).toBeTruthy());
  fireEvent.click(openButton()!);
  expect(open).toHaveBeenLastCalledWith(owner, id, { version: 2, mode: "compare", against: 1, part: "Details" });

  rerender(scene(target));
  await waitFor(() => expect(shownLink()).toBeTruthy());
  fireEvent.click(tabBody.querySelector("[data-deliverable-latest]")!);
  await waitFor(() => expect(openButton()).toBeTruthy());

  const latest = { ...target, version: 3 };
  rerender(scene(latest, latest));
  await waitFor(() => expect(shownLink()).toBeTruthy());
  for (const different of [
    { ...latest, against: 2 },
    { ...latest, mode: "whole" as const },
    { ...latest, part: "Summary" },
  ]) {
    rerender(scene(latest, different));
    await waitFor(() => expect(openButton()).toBeTruthy());
    expect(shownLink()).toBeNull();
    fireEvent.click(openButton()!);
    expect(open).toHaveBeenLastCalledWith(owner, id,
      { version: different.version, mode: different.mode, against: different.against, part: different.part });
  }
});
