/** A place opened from a page of How to use is come back from to that page, by its × or the browser's Back. */
import { afterEach, beforeAll, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { startI18n } from "@alpacawork/i18n";
import { courseState, openCourse, openFromPage } from "../src/features/course/course-state";
import { openAutomationsList } from "../src/features/automations/open";
import { showHome } from "../src/features/guide/guide-definition";
import { queryClient } from "../src/data/query-client";
import { useUrlBootstrap } from "../src/state/bootstrap";
import { guardSettingsLeave, openSettings, useDialogStore } from "../src/state/dialog-store";
import { useViewStore } from "../src/state/view-store";
import { narrowScreen, screenData, TestWorkspace, tree } from "./fixtures";
import { fakeNavigation } from "./navigation-fake";

function Bootstrap() { useUrlBootstrap(); return null; }
const wait = (ms: number) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });
const from = async (open: () => void, page = "checks") => { act(() => { openCourse(page); openFromPage(open); }); await wait(5); };
const shown = () => { const now = courseState.get(); return now && [now.page, now.reading]; };
/** The settings in front, by their kind. */
const settings = () => { const now = useDialogStore.getState(); return now.settingsShown ? now.settings!.kind : null; };
const go = async (by: number) => { act(() => history.go(by)); await wait(20); };
const back = async () => { act(() => history.back()); await wait(20); };

beforeAll(() => startI18n());
beforeEach(async () => {
  queryClient.clear(); history.replaceState(null, "", "/"); useViewStore.setState(useViewStore.getInitialState());
  fakeNavigation();
  render(<TestWorkspace data={screenData(tree({}))}><Bootstrap /></TestWorkspace>);
  await wait(5);
});
afterEach(() => { cleanup(); courseState.set(null); useDialogStore.setState(useDialogStore.getInitialState()); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

test("the settings, closed or gone back from, and the automations gone back from, show the page again", async () => {
  await from(() => openSettings("checks"));
  expect(shown()).toEqual(["checks", false]);
  act(() => useDialogStore.getState().closeSettings()); await wait(20);
  expect([shown(), settings()]).toEqual([["checks", true], null]);
  await from(() => openSettings("checks"));
  await back();
  expect([shown(), settings()]).toEqual([["checks", true], null]);
  await from(openAutomationsList);
  expect(shown()).toEqual(["checks", false]);
  await back();
  expect([shown(), useViewStore.getState().automations]).toEqual([["checks", true], null]);
});

test("the settings left for something in the app, or a place already in view, do not bring the page over it", async () => {
  await from(() => openSettings("checks"));
  act(() => showHome()); await wait(20);
  expect([shown(), settings()]).toEqual([["checks", false], null]);
  await from(() => {});
  expect(shown()).toEqual(["checks", false]);
  // Nothing was read as it was opened.
  act(() => openFromPage(() => openSettings("apps"))); await wait(5);
  await back();
  expect(shown()).toEqual(["checks", false]);
});

test("each time it is gone back to, after going forward again too, it shows the page", async () => {
  await from(() => openSettings("checks"));
  act(() => useDialogStore.getState().closeSettings()); await wait(20);
  await go(1);
  expect([shown(), settings()]).toEqual([["checks", false], "settings"]);
  await back();
  expect([shown(), settings()]).toEqual([["checks", true], null]);
});

test("a page picked over the settings is the one come back to, on the same tab of them and on another", async () => {
  for (const tab of ["policy", "checks"] as const) for (const leave of [() => useDialogStore.getState().closeSettings(), () => history.back()]) {
    await from(() => openSettings("policy"), "policy");
    await from(() => openSettings(tab), "review");
    act(leave); await wait(20);
    expect([shown(), settings()]).toEqual([["review", true], null]);
  }
});

test("on a phone, a move a draft holds back changes nothing; let go later, it is come back from to its own page", async () => {
  onTestFinished(narrowScreen(true).restore);
  let held: (() => void) | null = null;
  await from(() => openSettings("policy"), "policy");
  const off = guardSettingsLeave("settings", leave => { held = leave; });
  await from(openAutomationsList, "review");
  off();
  act(() => useDialogStore.getState().closeSettings()); await wait(20);
  expect(shown()).toEqual(["policy", true]);
  await from(() => openSettings("policy"), "policy");
  const again = guardSettingsLeave("settings", leave => { held = leave; });
  await from(openAutomationsList, "review");
  again();
  act(() => held!()); await wait(5);
  expect([shown(), !!useViewStore.getState().automations]).toEqual([["review", false], true]);
  await back();
  expect([shown(), settings()]).toEqual([["review", true], "settings"]);
});

test("another browser tab's page neither covers this one nor changes where it goes back to", async () => {
  await from(() => openSettings("policy"), "policy");
  const other = JSON.stringify({ page: "checks", reading: true, folded: false });
  act(() => { localStorage.setItem("alpacawork.course", other); dispatchEvent(new StorageEvent("storage", { key: "alpacawork.course", newValue: other, storageArea: localStorage })); });
  expect(shown()).toEqual(["policy", false]);
  await back();
  expect(shown()).toEqual(["policy", true]);
});

test("How to use closed meanwhile stays closed", async () => {
  await from(() => openSettings("checks"));
  act(() => courseState.set(null));
  await back();
  expect(shown()).toBeNull();
});

test("loaded again, a browser tab keeps its own page, or its being closed, whatever another tab left; a new one begins with that", async () => {
  const again = async () => { vi.resetModules(); return (await import("../src/features/course/course-state")).courseState.get(); };
  const other = { page: "policy", reading: true, folded: false };
  const mine = { page: "checks", reading: false, folded: false };
  courseState.set(mine);
  localStorage.removeItem("alpacawork.course");
  expect(await again()).toEqual(mine);
  localStorage.setItem("alpacawork.course", JSON.stringify(other));
  expect(await again()).toEqual(mine);
  courseState.set(null);
  localStorage.setItem("alpacawork.course", JSON.stringify(other));
  expect(await again()).toBeNull();
  sessionStorage.clear();
  expect(await again()).toEqual(other);
  // Only opened, nothing done in it: what it began with is its own already.
  sessionStorage.clear(); localStorage.removeItem("alpacawork.course");
  expect(await again()).toBeNull();
  localStorage.setItem("alpacawork.course", JSON.stringify(other));
  expect(await again()).toBeNull();
});

test("a page the browser tab could not keep does not come back as the one kept before", () => {
  courseState.set({ page: "checks", reading: true, folded: false });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
  courseState.set(null);
  expect([courseState.get(), sessionStorage.getItem("alpacawork.course.tab")]).toEqual([null, null]);
});
