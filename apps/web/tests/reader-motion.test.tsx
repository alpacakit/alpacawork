import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { startI18n } from "@alpacawork/i18n";
import { RegionSkeleton } from "../src/components/ui/skeleton";
import { stillCopy } from "../src/lib/motion";
import { Reader } from "../src/features/reader/Reader";
import { queryClient } from "../src/data/query-client";
import { indexKey } from "../src/data/resources";
import { useViewStore } from "../src/state/view-store";
import { dto, indexOf, screenData, TestWorkspace, tree } from "./fixtures";

beforeAll(() => startI18n());
afterEach(() => {
  cleanup();
  queryClient.clear();
  useViewStore.setState(useViewStore.getInitialState());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.documentElement.style.removeProperty("--motion-base");
  document.documentElement.style.removeProperty("--motion-fast");
  document.documentElement.style.removeProperty("--motion-shift-far");
  document.body.replaceChildren();
});

test("RegionSkeleton applies animate-placeholder once on its container rather than per Bar", () => {
  const { container } = render(<RegionSkeleton shape="reader" waitFrom={performance.now()} />);
  const root = container.querySelector<HTMLElement>('[data-skeleton="reader"]');
  expect(root).not.toBeNull();
  expect(root!.classList.contains("animate-placeholder")).toBe(true);
  expect(root!.hasAttribute("data-placeholder-at")).toBe(true);
  expect(root!.style.getPropertyValue("--placeholder-at")).toMatch(/^-?\d+ms$/);
  expect(root!.querySelectorAll(".animate-placeholder")).toHaveLength(0);
});

test("stillCopy preserves scroll through display:contents, skips hidden subtrees, and strips non-styled ids/data-*", () => {
  const root = document.createElement("div");
  root.id = "live-root";
  root.setAttribute("data-live-only", "1");

  const contents = document.createElement("div");
  contents.style.display = "contents";
  contents.checkVisibility = () => false;

  const scroller = document.createElement("div");
  scroller.id = "inner-scroll";
  scroller.setAttribute("data-temp", "x");
  scroller.checkVisibility = () => true;
  scroller.append(document.createElement("p"));
  scroller.scrollTop = 120;
  contents.append(scroller);

  const hidden = document.createElement("div");
  hidden.style.display = "none";
  hidden.checkVisibility = () => false;
  const hiddenInner = document.createElement("div");
  hiddenInner.checkVisibility = () => false;
  hiddenInner.scrollTop = 90;
  hiddenInner.append(document.createElement("span"));
  hidden.append(hiddenInner);

  root.append(contents, hidden);
  document.body.append(root);

  const { copy, place } = stillCopy(root);
  expect(copy.hasAttribute("data-still-copy")).toBe(true);
  expect(copy.id).toBe("");
  expect(copy.hasAttribute("data-live-only")).toBe(false);

  document.body.append(copy);
  place();

  const copiedScroller = copy.children[0]!.children[0] as HTMLElement;
  const copiedHiddenInner = copy.children[1]!.children[0] as HTMLElement;
  expect(copiedScroller.id).toBe("");
  expect(copiedScroller.hasAttribute("data-temp")).toBe(false);
  expect(copiedScroller.scrollTop).toBe(120);
  expect(copiedHiddenInner.scrollTop).toBe(0);
});

test("stillCopy leaves rows skipped by content-visibility alone without reading their computed style", () => {
  const root = document.createElement("div");
  const row = document.createElement("div");
  // An offscreen content-visibility: auto row: skipped when its content visibility is considered, drawn otherwise.
  row.checkVisibility = (options?: CheckVisibilityOptions) => !options?.contentVisibilityAuto;
  const scroller = document.createElement("div");
  scroller.checkVisibility = (options?: CheckVisibilityOptions) => !options?.contentVisibilityAuto;
  scroller.scrollTop = 90;
  scroller.append(document.createElement("span"));
  row.append(scroller);
  root.append(row);
  document.body.append(root);
  const computed = vi.spyOn(window, "getComputedStyle");
  const { copy, place } = stillCopy(root);
  expect(computed).not.toHaveBeenCalledWith(row);
  expect(computed).not.toHaveBeenCalledWith(scroller);
  document.body.append(copy);
  place();
  expect(copy.querySelector("span")).not.toBeNull();
  expect((copy.firstElementChild!.firstElementChild as HTMLElement).scrollTop).toBe(0);
  root.remove();
});

test("switching tasks in an open Reader does not create a data-still-copy overlay", () => {
  const value = tree({ tasks: [dto({ id: "T1", title: "First" }), dto({ id: "T2", title: "Second" })] });
  const data = screenData(value);
  queryClient.setQueryData(indexKey, indexOf(value));

  act(() => useViewStore.getState().openTask("T1", { reader: true, pane: "task" }));
  render(<TestWorkspace data={data}><Reader mode="embedded" /></TestWorkspace>);
  expect(document.querySelectorAll("[data-still-copy]")).toHaveLength(0);

  act(() => useViewStore.getState().openTask("T2", { reader: true, pane: "task" }));
  expect(document.querySelectorAll("[data-still-copy]")).toHaveLength(0);
});
