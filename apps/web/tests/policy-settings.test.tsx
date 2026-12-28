import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { SettingsHost } from "../src/features/shell/DialogHost";
import { useDialogStore } from "../src/state/dialog-store";
import { TestWorkspace, dto, project, screenData, tree } from "./fixtures";
import { refusal, setupForms, successToasts } from "./forms-fixture";
import { policyServer } from "./policy-fixture";

setupForms();

test("the Policy tab shows every policy whole and saves each changed one against its own revision; one changed elsewhere stays as typed", async () => {
  const policies = policyServer({ global: "Report first", P100: "Shop rules", P200: "" });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => policies.reply(url, init) ?? refusal(404));
  render(<TestWorkspace data={screenData(tree({ tasks: [dto(), project({ id: "P100", title: "Shop" }), project({ id: "P200", title: "App", parentId: "P100" })] }))}>
    <SettingsHost /></TestWorkspace>);
  act(() => useDialogStore.getState().open("settings", { tab: "policy" }));
  const box = (name: string | RegExp) => screen.getByRole<HTMLTextAreaElement>("textbox", { name });
  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  await waitFor(() => expect(box("Global policy").value).toBe("Report first"));
  for (const name of ["Expand Shop", "Expand App"]) press(name);
  expect([box(/^Shop/).value, box(/^App/).value]).toEqual(["Shop rules", ""]);

  fireEvent.change(box("Global policy"), { target: { value: "Report last" } });
  fireEvent.change(box(/^Shop/), { target: { value: "My rules" } });
  // Closed with a draft in it, the row opens by itself to say why its save was refused.
  press("Collapse Shop");
  fireEvent.change(document.getElementById("policy-reason")!, { target: { value: "Tidy up" } });
  policies.write("P100", "Their rules");
  press("Save");
  await screen.findByText(/changed elsewhere/);
  expect(policies.sets).toEqual([{ text: "Report last", expectedRevision: 1, reason: "Tidy up" },
    { project: "P100", text: "My rules", expectedRevision: 1, reason: "Tidy up" }]);
  expect(box(/^Shop/).value).toBe("My rules");
  expect(screen.getByRole("group", { name: "The policy as saved now" }).textContent).toBe("Their rules");
  // The global one was saved and the other not: nothing says the save succeeded.
  expect(successToasts()).toEqual([]);
  // Saving again goes over the policy as it now is.
  press("Save");
  await screen.findByText("Saved");
  expect(successToasts()).toEqual(["Policy saved"]);
  expect(policies.sets.at(-1)).toEqual({ project: "P100", text: "My rules", expectedRevision: 2, reason: "Tidy up" });
  expect(within(document.querySelector<HTMLElement>("[data-settings-policy]")!).queryByRole("group", { name: "The policy as saved now" })).toBeNull();
});

test("every row whose save was refused opens to say so, not only the first", async () => {
  const policies = policyServer({ global: "", P100: "Shop rules", P200: "App rules" });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => policies.reply(url, init) ?? refusal(404));
  render(<TestWorkspace data={screenData(tree({ tasks: [dto(), project({ id: "P100", title: "Shop" }), project({ id: "P200", title: "App" })] }))}>
    <SettingsHost /></TestWorkspace>);
  act(() => useDialogStore.getState().open("settings", { tab: "policy" }));
  for (const name of ["Shop", "App"]) {
    fireEvent.click(await screen.findByRole("button", { name: `Expand ${name}` }));
    fireEvent.change(screen.getByRole("textbox", { name: new RegExp(`^${name}`) }), { target: { value: `My ${name}` } });
    fireEvent.click(screen.getByRole("button", { name: `Collapse ${name}` }));
  }
  for (const id of ["P100", "P200"]) policies.write(id, `Their ${id}`);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.getAllByRole("group", { name: "The policy as saved now" }).map(each => each.textContent)).toEqual(["Their P100", "Their P200"]));
});

test("a box written back to what it was is no draft, and a project made while the tab is open gets its box", async () => {
  const policies = policyServer({ global: "", P100: "Shop rules" });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => policies.reply(url, init) ?? refusal(404));
  const shop = project({ id: "P100", title: "Shop" });
  const view = (tasks: ReturnType<typeof dto>[], policyRevisions = {}) => {
    const data = screenData(tree({ tasks }));
    return <TestWorkspace data={{ ...data, info: { ...data.info, policyRevisions } }}><SettingsHost /></TestWorkspace>;
  };
  const { rerender } = render(view([dto(), shop]));
  act(() => useDialogStore.getState().open("settings", { tab: "policy" }));
  const box = (name: string | RegExp) => screen.findByRole<HTMLTextAreaElement>("textbox", { name });
  fireEvent.change(await box("Global policy"), { target: { value: "x" } });
  fireEvent.change(await box("Global policy"), { target: { value: "" } });
  // Space around the words is none of the policy either.
  fireEvent.change(await box("Global policy"), { target: { value: "\n" } });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
  policies.write(null, "Theirs");
  policies.add("P200");
  rerender(view([dto(), shop, project({ id: "P200", title: "App" })], { global: 1 }));
  fireEvent.click(await screen.findByRole("button", { name: "Expand App" }));
  await box(/^App/);
  expect((await box("Global policy")).value).toBe("Theirs");
});
