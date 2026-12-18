import { act, renderHook } from "@testing-library/react";
import type { TFunction } from "i18next";
import { expect, test } from "vitest";
import { settingsGuidance } from "../src/features/panels/settings-guidance";
import { useDialogStore, type ProjectDialogTarget } from "../src/state/dialog-store";
import { useCurrentReader, useViewStore } from "../src/state/view-store";

test("closing the settings face reveals the same task to the screen controls", () => {
  const view = useViewStore.getState(), dialogs = useDialogStore.getState();
  useViewStore.setState({ selected: "T2", reader: { ...view.reader, open: true } });
  const { result, unmount } = renderHook(() => useCurrentReader(reader => reader.task));
  try {
    expect(result.current).toBe("T2");
    act(() => dialogs.open("settings"));
    expect(result.current).toBeNull();
    act(() => dialogs.close());
    expect(result.current).toBe("T2");
  } finally {
    unmount();
    useViewStore.setState(view);
    useDialogStore.setState(dialogs);
  }
});

test("desktop project guidance follows the project picked by its name", () => {
  const projects = [{ id: "P1", title: "Studio" }, { id: "P2", title: "Workshop" }];
  const opening: ProjectDialogTarget = { kind: "project", project: null, choice: "P2", request: 1 };
  const t = ((_key: string, values: { project?: string }) => values?.project ?? "") as unknown as TFunction<"panels">;

  expect(settingsGuidance(t, opening, false, projects)?.placeholder).toBe(projects[1]!.title);
  expect(settingsGuidance(t, opening, false, projects.slice(0, 1))).toBeNull();
  expect(settingsGuidance(t, opening, true, projects)).toBeNull();
});

test("project guidance keeps long names readable and inserts the full name", () => {
  const title = "👩🏽‍🎨".repeat(24);
  const t = ((_key: string, values: { project: string }) => values.project) as unknown as TFunction<"panels">;
  const opening: ProjectDialogTarget = { kind: "project", project: "P1", request: 1 };
  const guidance = settingsGuidance(t, opening, false, [{ id: "P1", title }]);

  expect(guidance?.placeholder.endsWith("…")).toBe(true);
  expect(guidance?.examples.map(example => example.words)).toEqual([title, title]);
  expect(guidance?.examples.every(example => title.startsWith(example.label.slice(0, -1)))).toBe(true);
});
