import { afterEach, beforeAll, expect, test } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { startI18n } from "@alpacawork/i18n";
import type { TaskChecklistView } from "@alpacawork/contract";
import { Widgets } from "@/features/inbox/RightPanel";
import { TurnWordsScope } from "@/features/reader/turns/task-facts";
import { useViewStore } from "@/state/view-store";

beforeAll(async () => { document.documentElement.dataset.language = "ja"; await startI18n(); });
afterEach(() => { cleanup(); useViewStore.setState({ view: null }); });

const summary = { unchecked: 1, ok: 0, ng: 0, excluded: 0 };
const checklist = { summary, senders: {}, groups: [{ path: null, summary, items: [{
  id: "C1", text: "The checklist check", pass: "pass", how: "self", path: null, source: { kind: "none" },
  version: 1, generation: 1, status: "unchecked", ngs: 0, events: [],
}] }] } as unknown as TaskChecklistView;
const card = { key: "checklist", icon: "checks", rows: [], rest: [], folded: [], brief: { value: "0/1" },
  gist: { tally: { ok: "0/1", ng: 0 }, lines: [] }, summary: { lines: [], rest: [] } };

function renderWidgets(phone = false, one: object = card, failures = {}) {
  return render(<QueryClientProvider client={new QueryClient()}>
    <TurnWordsScope>
      <Widgets task={{ id: "T9", projectId: "P1" } as never} detail={undefined} shelves={undefined} index={{} as never} lists={null}
        widgets={[one as never]} offered={[one as never]} failures={failures} checklist={checklist} policies={{}} turns={[]} hasOlderTurns={false} loadOlderTurns={() => {}} loadingOlderTurns={false}
        arrived={() => false} phone={phone} />
    </TurnWordsScope>
  </QueryClientProvider>);
}

test("the standard checklist section shows one catalog action near its heading on desktop and phone and opens the list", () => {
  for (const phone of [false, true]) {
    const { container } = renderWidgets(phone);
    const section = container.querySelector<HTMLElement>('[data-inbox-widget="checklist"]')!;
    const actions = section.querySelectorAll<HTMLButtonElement>("[data-check-catalog-open]");
    expect(actions).toHaveLength(1);
    expect(actions[0]!.getAttribute("aria-label")).toBeTruthy();
    fireEvent.click(actions[0]!);
    expect(useViewStore.getState().view).toBe("check-catalog:T9");
    cleanup();
  }
});

test("a card added to the Overview says nothing is there only when its records were read", () => {
  const added = { key: "artifacts", icon: "file", rows: [], rest: [], folded: [], empty: true };
  const failed = () => !!renderWidgets(false, added, { artifacts: new Error("no answer") }).container.querySelector("[data-read-failure]");
  expect(failed()).toBe(true);
  cleanup();
  expect(renderWidgets(false, added).container.querySelector("[data-read-failure]")).toBeNull();
});
