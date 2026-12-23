import { seedPersonal } from './read-fixtures';
import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { usePersonalSettings } from "../src/data/personal-settings";
import { useApplyTheme } from "../src/state/theme";
import { checkpointFixture } from "./checkpoint-fixture";
import { indexOf, tree } from "./fixtures";

function Theme() { useApplyTheme(); return null; }

afterEach(() => {
  cleanup();
  document.head.querySelectorAll("[data-test-pwa]").forEach(node => node.remove());
  delete document.documentElement.dataset.theme;
  vi.unstubAllGlobals();
  usePersonalSettings.setState(usePersonalSettings.getInitialState(), true);
});

test("switching the screen theme updates browser chrome, while the install manifest stays put", () => {
  document.head.insertAdjacentHTML("beforeend", `<style data-test-pwa>
    :root { --bg: #f4f6f9; } :root[data-theme="dark"] { --bg: #0e0f12; }
  </style><meta data-test-pwa name="theme-color" content="#f4f6f9">
  <meta data-test-pwa name="apple-mobile-web-app-status-bar-style" content="default">
  <link data-test-pwa rel="manifest" href="/manifest.webmanifest">`);
  seedPersonal({ values: { theme: "light" } });
  render(<Theme />);
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')!;
  const status = document.querySelector<HTMLMetaElement>('meta[name="apple-mobile-web-app-status-bar-style"]')!;
  const manifest = document.querySelector<HTMLLinkElement>('link[rel="manifest"]')!;
  expect(meta.content).toBe("#f4f6f9");
  expect(manifest.getAttribute("href")).toBe("/manifest.webmanifest");
  act(() => seedPersonal({ values: { theme: "dark" } }));
  expect(document.documentElement.dataset.theme).toBe("dark");
  expect(meta.content).toBe("#0e0f12");
  expect(status.content).toBe("black");
  // The server answers the manifest with the saved theme; one stable address keeps the installed app from churning.
  expect(manifest.getAttribute("href")).toBe("/manifest.webmanifest");
});

test("before the settings are read, the saved theme the server started the page in stands", async () => {
  document.documentElement.dataset.theme = "dark";
  document.head.insertAdjacentHTML("beforeend", `<style data-test-pwa>
    :root { --bg: #f4f6f9; } :root[data-theme="dark"] { --bg: #0e0f12; }
  </style><meta data-test-pwa name="theme-color" content="#0e0f12">`);
  vi.resetModules();
  const { useApplyTheme: apply } = await import("../src/state/theme");
  function Served() { apply(); return null; }
  render(<Served />);
  expect(document.documentElement.dataset.theme).toBe("dark");
  expect(document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')!.content).toBe("#0e0f12");
});

test("a copy kept on this device from before the theme changed does not repaint a reloaded page", async () => {
  const storage = checkpointFixture();
  vi.stubGlobal("indexedDB", storage.factory);
  const source = indexOf(tree());
  const index = { ...source, person: { ...source.person, settings: "r0", notices: "n0" } };
  vi.stubGlobal("fetch", async (path: string) => Response.json(path.startsWith("/api/person/notices")
    ? { state: null, revision: "n0" } : { values: { theme: "light" }, revision: "r0" }));
  const session = async () => {
    vi.resetModules();
    return {
      ...await import("../src/data/query-client"), ...await import("../src/data/resources"),
      ...await import("../src/data/read-persistence"), ...await import("../src/data/personal-settings"),
      ...await import("../src/state/theme"), ...await import("../src/data/connection"),
    };
  };
  const first = await session();
  await first.restoreReadPersistence(first.queryClient);
  first.receiveFullIndex(first.queryClient, index);
  // The person's own reads come first, as at every start.
  await first.queryClient.fetchQuery(first.resources.personalSettings(index.root));
  await first.queryClient.fetchQuery(first.resources.notices(index.root));
  const stop = first.startReadPersistence(first.queryClient, changed => first.onReadEvent(first.queryClient, changed));
  await waitFor(() => expect(storage.read().slots.map((slot: any) => slot.key[0])).toContain("person-settings"));
  stop();

  // The theme was then made dark elsewhere: the server starts the next page in it, and the copy still says light.
  document.documentElement.dataset.theme = "dark";
  const next = await session();
  await next.restoreReadPersistence(next.queryClient);
  function Reloaded() { next.useApplyTheme(); return null; }
  render(<Reloaded />);
  await act(async () => next.usePersonalSettings.setState({ root: index.root, status: "ready" }));
  expect(next.usePersonalSettings.getState().values.theme).toBe("light");
  expect(document.documentElement.dataset.theme).toBe("dark");
  // With the server out of reach the copy is all there is.
  act(() => next.useConnection.setState({ state: "reconnecting", failures: 1 }));
  expect(document.documentElement.dataset.theme).toBe("light");
});
