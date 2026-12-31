import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { startI18n } from "@alpacawork/i18n";
import { PolicyCardBody, PolicyCardGear } from "@/features/inbox/PolicyCard";
import { useDialogStore } from "@/state/dialog-store";
import { TestWorkspace, project, screenData, tree } from "./fixtures";
import { policyServer } from "./policy-fixture";

beforeAll(async () => { document.documentElement.dataset.language = "en"; await startI18n(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

test("the policy card says a failed read, then shows the nearest policy written until another is chosen, and its gear opens the one shown", async () => {
  const server = policyServer({ global: "Global rule", P1: "Rule from above", P2: "" });
  let down = true;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => (down ? undefined : server.reply(url, init)) ?? new Response("{}", { status: 500 }));
  const data = screenData(tree({ tasks: [project({ id: "P1", title: "Above" }), project({ id: "P2", title: "Own", parentId: "P1" })] }));
  const task = data.tasks.find(({ id }) => id === "P2")!;
  const { container } = render(<TestWorkspace data={data}><PolicyCardBody task={task} /><PolicyCardGear task={task} /></TestWorkspace>);
  const glance = () => container.querySelector("[data-policy-glance]")?.textContent;
  const choices = () => [...container.querySelectorAll<HTMLButtonElement>("[data-seg]")];
  const opened = () => { fireEvent.click(container.querySelector("[data-policy-settings]")!); return useDialogStore.getState().settings; };

  const again = await screen.findByRole("button", { name: "Retry" }, { timeout: 4000 });
  down = false;
  fireEvent.click(again);
  await waitFor(() => expect(glance()).toBe("Rule from above"));
  expect(choices().map((each) => each.textContent)).toEqual(["Global", "Above", "Own"]);
  expect(opened()).toMatchObject({ kind: "project", project: "P1", focus: "policy" });
  fireEvent.click(choices()[2]!);
  expect(glance()).toBeUndefined();
  fireEvent.click(screen.getByRole("button", { name: "Set up" }));
  expect(useDialogStore.getState().settings).toMatchObject({ kind: "project", project: "P2", focus: "policy" });
  fireEvent.click(choices()[0]!);
  expect(glance()).toBe("Global rule");
  expect(opened()).toMatchObject({ kind: "settings", tab: "policy" });
});
