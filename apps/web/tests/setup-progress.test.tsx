import { expect, test } from "vitest";
import { initialFirstRun } from "@alpacawork/contract";
import { initialSetupAppearance, setupProgress } from "../src/features/setup/progress";

test("desktop setup resumes on the first available step and browser setup keeps Display", () => {
  expect(setupProgress(true, "display")).toEqual({ steps: ["agents", "skills"], resume: "agents" });
  expect(setupProgress(true, "skills").resume).toBe("skills");
  expect(setupProgress(false, "display")).toEqual({
    steps: ["display", "agents", "skills"], resume: "display",
  });
});

test("desktop appearance is only imported while the recorded Display step is pending", () => {
  const state = initialFirstRun("P1");
  const appearance = { language: "ja", theme: "dark" } as const;
  expect(initialSetupAppearance(state, appearance)).toEqual(appearance);
  expect(initialSetupAppearance({ version: 1, project: "P1", step: "agents", finishedAt: null }, appearance)).toBeUndefined();
  expect(initialSetupAppearance({ version: 1, project: "P1", finishedAt: "2026-12-17T09:00:00Z" }, appearance)).toBeUndefined();
  expect(initialSetupAppearance(null, appearance)).toBeUndefined();
});
