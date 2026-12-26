import type { UpdateStatus } from "@alpacawork/contract";
import { WEB_BUILD_META } from "@alpacawork/contract/control";
import { startI18n } from "@alpacawork/i18n";
import { cleanup, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeAll, expect, test } from "vitest";
import { useUpdateCompletion } from "../src/features/update/update-state";
import { notify, useToasts } from "../src/lib/notify";

type Completion = NonNullable<Extract<UpdateStatus, { kind: "managed" }>["completion"]>;

const opId = "b68c3dd3-1653-4f2e-826d-e2803d59cf49";
const status = (completion: Completion): UpdateStatus =>
  ({ kind: "managed", automatic: true, checkOverdue: false, checkedAt: null, completion, phase: { kind: "available",
    candidateId: "next", version: "0.2.2", requiresNoRuns: false, runs: 0 } });

beforeAll(() => startI18n());
afterEach(() => {
  cleanup();
  for (const { id } of useToasts.getState().toasts) notify.dismiss(id);
  document.querySelector(`meta[name="${WEB_BUILD_META}"]`)?.remove();
  localStorage.clear();
});

function openPage(build: string, root: string, completion: Completion) {
  document.querySelector(`meta[name="${WEB_BUILD_META}"]`)?.remove();
  const page = document.createElement("meta");
  page.name = WEB_BUILD_META;
  page.content = build;
  document.head.append(page);
  return renderHook(() => useUpdateCompletion(root, status(completion)));
}

test("completion waits for the matching document and is announced once per workspace across page loads", () => {
  const completion = { opId, version: "0.2.1", requiresNoRuns: false, webBuild: "new" };
  openPage("old", "/test-one", completion).unmount();
  expect(useToasts.getState().toasts).toHaveLength(0);
  openPage("new", "/test-one", completion).unmount();
  const [toast] = useToasts.getState().toasts;
  expect(toast?.text).toBe("Updated to alpacawork 0.2.1");
  render(<>{toast?.detail}</>);
  expect(screen.getByRole("link", { name: "Release notes" }).getAttribute("href")).toMatch(/v0\.2\.1$/);
  expect(screen.queryByText(/paused agents/)).toBeNull();
  notify.dismiss(toast!.id);

  openPage("new", "/test-one", completion).unmount();
  expect(useToasts.getState().toasts).toHaveLength(0);
  openPage("new", "/test-two", completion).unmount();
  expect(useToasts.getState().toasts).toHaveLength(1);
});

test("completion of a stop-required update includes the resume hint", () => {
  openPage("new", "/test", { opId, version: "0.2.1", requiresNoRuns: true, webBuild: "new" });
  render(<>{useToasts.getState().toasts[0]?.detail}</>);
  expect(screen.getByText(/ask the coordinator to resume them/)).toBeTruthy();
});
