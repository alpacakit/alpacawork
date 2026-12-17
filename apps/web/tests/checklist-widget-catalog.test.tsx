import { afterEach, beforeAll, expect, test } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { startI18n } from "@alpacawork/i18n";
import type { TaskChecklistView } from "@alpacawork/contract";
import { Widgets } from "@/features/inbox/RightPanel";
import { TurnWordsScope } from "@/features/reader/turns/task-facts";
import { closeCheckCatalog, useCheckCatalog } from "@/state/check-catalog";

beforeAll(async () => { document.documentElement.dataset.language = "ja"; await startI18n(); });
afterEach(() => { cleanup(); closeCheckCatalog(false); });

const summary = { unchecked: 1, ok: 0, ng: 0, excluded: 0 };
const checklist = { summary, senders: {}, groups: [{ path: null, summary, items: [{
  id: "C1", text: "The checklist check", pass: "pass", how: "self", path: null, source: { kind: "none" },
  version: 1, generation: 1, status: "unchecked", ngs: 0, events: [],
}] }] } as unknown as TaskChecklistView;
const card = { key: "checklist", icon: "checks", rows: [], rest: [], folded: [], brief: { value: "0/1" },
  gist: { tally: { ok: "0/1", ng: 0 }, lines: [] } };

function renderWidgets(phone = false) {
  return render(<QueryClientProvider client={new QueryClient()}>
    <TurnWordsScope>
      <Widgets task={{ id: "T9", projectId: "P1" } as never} detail={undefined} shelves={undefined} index={{} as never} lists={null}
        widgets={[card as never]} checklist={checklist} turns={[]} hasOlderTurns={false} loadOlderTurns={() => {}} loadingOlderTurns={false}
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
    expect(actions[0]!.textContent).toBeTruthy();
    expect(actions[0]!.getAttribute("aria-label")).toBe(actions[0]!.textContent);
    fireEvent.click(actions[0]!);
    expect(useCheckCatalog.getState().place).toEqual({ task: "T9", project: "P1" });
    cleanup();
  }
});
