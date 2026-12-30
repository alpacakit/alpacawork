import { afterEach, beforeEach, expect, test, vi } from "vitest";

const KEY = "alpacawork.inbox.phoneTabs";
/** The module as a page loads it anew. */
const load = async () => { vi.resetModules(); return import("../src/features/inbox/phone-tabs"); };

beforeEach(() => localStorage.clear());
afterEach(() => localStorage.clear());

test("a task's open tabs are there again after the page is loaded anew", async () => {
  const { tabId } = await import("../src/features/inbox/tab-kinds");
  const first = await load();
  const turns = { kind: "turns", owner: "T1", lastUsed: 0 } as never as Parameters<typeof tabId>[0];
  const shown = { ...(turns as object), id: tabId(turns) } as never;
  first.usePhoneTabs.getState().turnTo("T1");
  first.usePhoneTabs.getState().show("T1", shown);
  const again = await load();
  const open = again.usePhoneTabs.getState().tasks.T1!;
  expect(open.tabs).toEqual([shown]);
  expect(open.active).toBe(open.tabs[0]);
  expect(again.placedTab(open)).toBe(open.tabs[0]);
  expect(again.usePhoneTabs.getState().last).toBe("T1");
});

test("what is kept but no longer a tab is left out, and a task left without any has none", async () => {
  localStorage.setItem(KEY, JSON.stringify({ last: 3, tasks: { T1: { tabs: [{ id: "gone", kind: "gone" }, null], active: "gone", seen: ["gone"] }, T2: 1 } }));
  const { usePhoneTabs } = await load();
  expect(usePhoneTabs.getState().tasks).toEqual({});
  expect(usePhoneTabs.getState().last).toBeUndefined();
});

test("only the tasks whose tabs were shown last are kept", async () => {
  const { usePhoneTabs } = await load();
  const { tabId } = await import("../src/features/inbox/tab-kinds");
  for (let at = 1; at <= 60; at++) {
    const ref = { kind: "turns", owner: `T${at}`, lastUsed: 0 } as never as Parameters<typeof tabId>[0];
    usePhoneTabs.getState().show(`T${at}`, { ...(ref as object), id: tabId(ref) } as never);
  }
  const kept = Object.keys(JSON.parse(localStorage.getItem(KEY)!).tasks);
  expect(kept).toHaveLength(50);
  expect(kept).toContain("T60");
  expect(kept).not.toContain("T1");
});
