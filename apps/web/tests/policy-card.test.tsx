import { afterEach, beforeAll, expect, test } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { startI18n } from "@alpacawork/i18n";
import { PolicyCardBody, PolicyCardGear } from "@/features/inbox/PolicyCard";
import { useDialogStore } from "@/state/dialog-store";

beforeAll(async () => { document.documentElement.dataset.language = "en"; await startI18n(); });
afterEach(cleanup);

test("the policy card shows the nearest policy written until another is chosen, and its gear opens the one shown", () => {
  const policies = [
    { project: null, text: "Global rule" },
    { project: { id: "P1", title: "Above" }, text: "Rule from above" },
    { project: { id: "P2", title: "Own" }, text: "" },
  ];
  const { container } = render(<><PolicyCardBody policies={policies} error={null} /><PolicyCardGear policies={policies} /></>);
  const choices = [...container.querySelectorAll<HTMLButtonElement>("[data-seg]")];
  const glance = () => container.querySelector("[data-policy-glance]")!.textContent;
  const opened = () => { fireEvent.click(container.querySelector("[data-policy-settings]")!); return useDialogStore.getState().dialog; };

  expect(choices.map((each) => each.textContent)).toEqual(["Global", "Above", "Own"]);
  expect(glance()).toBe("Rule from above");
  expect(opened()).toMatchObject({ kind: "project", project: "P1", focus: "policy" });
  fireEvent.click(choices[0]!);
  expect(glance()).toBe("Global rule");
  expect(opened()).toMatchObject({ kind: "settings", tab: "policy" });
});
