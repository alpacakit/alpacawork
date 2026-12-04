import { seedPersonal } from './read-fixtures';
import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { usePersonalSettings } from "../src/data/personal-settings";
import { useApplyTheme } from "../src/state/theme";

function Theme() { useApplyTheme(); return null; }

afterEach(() => {
  cleanup();
  document.head.querySelectorAll("[data-test-pwa]").forEach(node => node.remove());
  delete document.documentElement.dataset.theme;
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

test("the desktop title bar is told only a chosen theme, so following the OS hands it back on a dark OS", async () => {
  // The desktop app forces its bar from data-theme-choice, and forcing it also flips the page's prefers-color-scheme.
  let dark = true;
  const listeners = new Set<() => void>();
  const original = window.matchMedia;
  window.matchMedia = ((media: string) => ({ get matches() { return dark; }, media,
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener) })) as unknown as typeof window.matchMedia;
  const appearance = (next: boolean) => act(() => { dark = next; listeners.forEach(listener => listener()); });
  try {
    vi.resetModules();
    const { seedPersonal: seed } = await import("./read-fixtures");
    const { useApplyTheme: apply } = await import("../src/state/theme");
    function Desktop() { apply(); return null; }
    seed({ values: { theme: "dark" } });
    render(<Desktop />);
    const root = document.documentElement.dataset;
    act(() => seed({ values: { theme: "light" }, revision: "r2" }));
    appearance(false);
    expect([root.themeChoice, root.theme]).toEqual(["light", "light"]);
    act(() => seed({ values: { theme: "system" }, revision: "r3" }));
    expect(root.themeChoice).toBe("system");
    appearance(true);
    expect([root.themeChoice, root.theme]).toEqual(["system", "dark"]);
  } finally {
    window.matchMedia = original;
    delete document.documentElement.dataset.themeChoice;
  }
});
