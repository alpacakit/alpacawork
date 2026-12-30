import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { SetupScreen } from "../src/features/setup/SetupScreen";

// The setup at its last step, whose own form is stood in for by its Finish button.
// Finishing saves the state as finished, which the read then answers, as the server's answer does.
const run = vi.hoisted(() => ({ left: [] as string[], data: null as unknown }));
const unfinished = { state: { step: "project", project: "P1", finishedAt: null } };
vi.mock("../src/data/first-run", () => ({
  useFirstRun: () => ({ data: run.data, isError: false }),
  useFirstRunChange: () => ({ mutate: () => {}, mutateAsync: async () => {
    run.data = { state: { step: "project", project: "P1", finishedAt: "2026-11-22T00:00:00Z" } }; } }),
}));
vi.mock("../src/data/workspace-store", () => ({ useFrameSelector: () => true }));
vi.mock("../src/features/setup/SkillsStep", () => ({ SkillsStep: () => null }));
vi.mock("../src/features/setup/entrance", () => ({ leaveSetup: (url: URL) => run.left.push(url.pathname + url.search) }));
vi.mock("../src/features/setup/ProjectStep", () => ({
  ProjectStep: ({ onFinish }: { onFinish: () => Promise<void> }) => <button onClick={() => void onFinish()}>Finish setup</button>,
}));

beforeAll(() => startI18n());
beforeEach(async () => { await i18n.changeLanguage("en"); run.left = []; run.data = unfinished; });
afterEach(cleanup);

test("finishing setup opens the project at once", async () => {
  render(<SetupScreen />);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Finish setup" })); });
  expect(run.left).toEqual(["/?project=P1"]);
});

test("the setup follows the keyboard, so a focused press shows its ring", () => {
  render(<SetupScreen />);
  fireEvent.keyDown(document.body, { key: "Tab" });
  expect(document.documentElement.dataset.input).toBe("keyboard");
});

test("each step opens at its heading, wherever the last one was left", () => {
  const to = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  render(<SetupScreen />);
  to.mockClear();
  fireEvent.click(document.querySelector<HTMLElement>('[data-setup-step="skills"] button')!);
  expect(to).toHaveBeenCalledWith(0, 0);
  to.mockRestore();
});
