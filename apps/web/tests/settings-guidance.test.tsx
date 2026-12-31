import { act, renderHook } from "@testing-library/react";
import { activateLocale, i18n, startI18n } from "@alpacawork/i18n";
import { uiLocales } from "@alpacawork/core/ui-language";
import type { TFunction } from "i18next";
import { beforeAll, expect, test } from "vitest";
import { settingsGuidance } from "../src/features/panels/settings-guidance";
import { SETTINGS_TABS, useDialogStore, type ProjectDialogTarget } from "../src/state/dialog-store";
import { useCurrentReader, useViewStore } from "../src/state/view-store";
import { narrowScreen } from "./fixtures";

beforeAll(async () => { await startI18n(); await activateLocale("en"); });

test.each([["a phone's sheet covers the task from the screen controls", true], ["a tab of the desk leaves the task to the screen controls", false]])("the settings: %s until they are closed", (_, narrow) => {
  const window = narrowScreen(narrow);
  const view = useViewStore.getState(), dialogs = useDialogStore.getState();
  useViewStore.setState({ selected: "T2", reader: { ...view.reader, open: true } });
  const { result, unmount } = renderHook(() => useCurrentReader(reader => reader.task));
  try {
    expect(result.current).toBe("T2");
    act(() => dialogs.open("settings"));
    expect(result.current).toBe(narrow ? null : "T2");
    act(() => dialogs.closeSettings());
    expect(result.current).toBe("T2");
  } finally {
    unmount();
    window.restore();
    useViewStore.setState(view);
    useDialogStore.setState(dialogs);
  }
});

test("project guidance names the project the settings are of", () => {
  const projects = [{ id: "P1", title: "Studio" }, { id: "P2", title: "Workshop" }];
  const opening: ProjectDialogTarget = { kind: "project", project: "P2", request: 1 };
  const t = ((_key: string, values?: { project?: string }) => values?.project ?? "") as unknown as TFunction<"panels">;

  expect(settingsGuidance(t, opening, projects)?.placeholder).toBe(projects[1]!.title);
  expect(settingsGuidance(t, opening, projects.slice(0, 1))).toBeNull();
});

test("a project's requests say this project on the press and its name and ID in the words sent", () => {
  const title = "👩🏽‍🎨".repeat(24);
  const guidance = settingsGuidance(i18n.getFixedT("en", "panels"), { kind: "project", project: "P1", request: 1 }, [{ id: "P1", title }]);

  expect(guidance?.placeholder).toContain("…");
  expect(guidance?.examples).toHaveLength(3);
  for (const { label, words } of guidance!.examples) {
    expect(label).toContain("this project");
    expect(words).toBe(label.replace("this project", `${title} (P1)`));
  }
});

test("every settings tab but the skills offers two or three requests, sent as they read, in every language", async () => {
  for (const locale of uiLocales) {
    await activateLocale(locale);
    for (const tab of SETTINGS_TABS) {
      const examples = settingsGuidance(i18n.getFixedT(locale, "panels"), { kind: "settings", tab, request: 1 }, [])!.examples;
      expect(tab === "skills" ? [0] : [2, 3], `${locale} ${tab}`).toContain(examples.length);
      for (const { label, words } of examples) {
        expect(words).toBe(label);
        expect(words).not.toContain("settings.ask");
      }
    }
  }
});
