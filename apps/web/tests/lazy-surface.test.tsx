import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi, onTestFinished } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { i18n, startI18n } from "@alpacawork/i18n";
import { ReadFailure } from "@/components/ui/loadable";
import { queryClient as appQueryClient } from "@/data/query-client";
import { defineLazyModule, lazyModuleFailure } from "@/lib/lazy-module";
import { defineLazySurface, LazyFailureView, preloadOnIntent } from "@/lib/lazy-surface";

import { settingsDialogSurface } from "@/features/panels/lazy";
import { SettingsHost } from "@/features/shell/DialogHost";
import { useDialogStore } from "@/state/dialog-store";
import { screenData, TestWorkspace, tree, narrowScreen } from "./fixtures";

beforeAll(async () => {
  startI18n();
  await i18n.changeLanguage("en");
});
afterEach(cleanup);

function SamplePanel({ label }: { label: string }) {
  const [draft, setDraft] = useState("");
  return (
    <section data-sample-panel>
      <span>{label}</span>
      <input aria-label="Draft" value={draft} onChange={(event) => setDraft(event.target.value)} />
    </section>
  );
}

describe("defineLazySurface", () => {
  it("loads on intent and then renders synchronously without flashing fallback", async () => {
    const load = vi.fn(async () => ({ SamplePanel }));
    const surface = defineLazySurface(load, (mod) => mod.SamplePanel, <div data-fallback>Loading</div>);

    const { rerender } = render(
      <button type="button" {...preloadOnIntent(surface)}>
        Open
      </button>,
    );
    expect(load).not.toHaveBeenCalled();

    fireEvent.pointerEnter(screen.getByRole("button", { name: "Open" }));
    fireEvent.focus(screen.getByRole("button", { name: "Open" }));
    expect(load).toHaveBeenCalledTimes(1);

    await surface.preload();
    expect(surface.loaded()).toBe(true);

    // Once preloaded, mounting the surface must show the panel immediately without fallback.
    const Panel = surface.Surface;
    rerender(<Panel label="Ready" />);
    expect(screen.queryByText("Loading")).toBeNull();
    expect(screen.getByText("Ready")).toBeTruthy();
  });

  it("does not count a failed surface preload as a user-visible failure so a subsequent open still offers Retry and recovers", async () => {
    let attempt = 0;
    const load = vi.fn(async () => {
      attempt += 1;
      if (attempt <= 2) throw new Error(`offline ${attempt}`);
      return { SamplePanel };
    });
    const surface = defineLazySurface(load, (mod) => mod.SamplePanel, <div data-fallback>Loading</div>);

    // Speculative preload fails silently without counting toward Retry -> Reload escalation.
    await expect(surface.preload()).resolves.toBeUndefined();
    expect(surface.loaded()).toBe(false);
    expect(load).toHaveBeenCalledTimes(1);

    // First real open fails and shows Retry (not Reload page), then Retry recovers.
    const Panel = surface.Surface;
    render(<Panel label="Recovered" />);
    const alert = await screen.findByRole("alert");
    expect(alert.getAttribute("data-lazy-recovery")).toBe("retry");
    expect(load).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Recovered")).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("isolates a cold open failure inside the surface and recovers on reopen without blanking the shell", async () => {
    let attempt = 0;
    const load = vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) throw new Error("network dropped");
      return { SamplePanel };
    });
    const surface = defineLazySurface(load, (mod) => mod.SamplePanel, <div data-fallback>Loading</div>);
    const Panel = surface.Surface;

    function Host() {
      const [open, setOpen] = useState(true);
      return (
        <div>
          <main data-shell>App shell</main>
          <button type="button" onClick={() => setOpen((value) => !value)}>Toggle</button>
          {open && <Panel label="Reopened" />}
        </div>
      );
    }

    render(<Host />);
    // Failure stays inside the surface and the surrounding shell stays mounted.
    const alert = await screen.findByRole("alert");
    expect(alert.hasAttribute("data-read-failure")).toBe(true);
    expect(screen.getByText("App shell")).toBeTruthy();

    // Closing and reopening the failed surface recovers cleanly.
    fireEvent.click(screen.getByRole("button", { name: "Toggle" }));
    fireEvent.click(screen.getByRole("button", { name: "Toggle" }));
    expect(await screen.findByText("Reopened")).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("recovers in place when retrying from the inline failure UI", async () => {
    let attempt = 0;
    const load = vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) throw new Error("chunk fetch failed");
      return { SamplePanel };
    });
    const surface = defineLazySurface(load, (mod) => mod.SamplePanel, {
      fallback: <div data-fallback>Loading</div>,
      renderFailure: (failure, { retry }) => (
        <div role="alert">
          <span>{failure.error instanceof Error ? failure.error.message : String(failure.error)}</span>
          <button type="button" onClick={retry}>Retry now</button>
        </div>
      ),
    });
    const Panel = surface.Surface;

    render(<Panel label="Retried" />);
    expect(await screen.findByText("chunk fetch failed")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry now" }));
    expect(await screen.findByText("Retried")).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("escalates from Retry to Reload page after a failed retry and keeps reload required across reopen", async () => {
    const load = vi.fn(async () => {
      throw new TypeError("Failed to fetch dynamically imported module");
    });
    const reloadSpy = vi.fn();
    const surface = defineLazySurface(load, (mod: { SamplePanel: typeof SamplePanel }) => mod.SamplePanel, {
      fallback: <div data-fallback>Loading</div>,
      renderFailure: (failure, { retry }) => (
        <LazyFailureView failure={failure} retry={retry} reload={reloadSpy} />
      ),
    });
    const Panel = surface.Surface;

    function Host() {
      const [open, setOpen] = useState(true);
      return (
        <div>
          <button type="button" onClick={() => setOpen((value) => !value)}>Toggle</button>
          {open && <Panel label="Never" />}
        </div>
      );
    }

    render(<Host />);

    // First failure offers Retry with matching copy.
    const alert = await screen.findByRole("alert");
    expect(alert.getAttribute("data-lazy-recovery")).toBe("retry");
    const retryButton = screen.getByRole("button", { name: "Retry" });
    expect(alert.textContent).not.toMatch(/reload/i);

    // When the retry fails too (as with a cached failed shared chunk), offer Reload page instead.
    fireEvent.click(retryButton);
    await screen.findByRole("button", { name: "Reload page" });
    expect(screen.getByRole("alert").getAttribute("data-lazy-recovery")).toBe("reload");
    expect(load).toHaveBeenCalledTimes(2);

    // Closing and reopening stays in Reload page mode without issuing another doomed fetch.
    fireEvent.click(screen.getByRole("button", { name: "Toggle" }));
    fireEvent.click(screen.getByRole("button", { name: "Toggle" }));
    const reopenReload = await screen.findByRole("button", { name: "Reload page" });
    expect(load).toHaveBeenCalledTimes(2);

    fireEvent.click(reopenReload);
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it("records retry then reload recovery on lazy-module errors and escalates ReadFailure through the same path", async () => {
    const firstError = new TypeError("first chunk error");
    const secondError = new TypeError("second chunk error");
    let attempt = 0;
    const mod = defineLazyModule(async () => {
      attempt += 1;
      throw attempt === 1 ? firstError : secondError;
    });

    const queryDefaults = appQueryClient.getDefaultOptions().queries;
    const testClient = new QueryClient({ defaultOptions: { queries: queryDefaults } });

    // First failure stops at "retry" instead of auto-retrying silently in the background.
    await expect(
      testClient.fetchQuery({ queryKey: ["lazy-read-failure"], queryFn: () => mod.load() }),
    ).rejects.toBe(firstError);
    expect(attempt).toBe(1);
    expect(lazyModuleFailure(firstError)).toEqual({ error: firstError, recovery: "retry" });

    const { rerender } = render(<ReadFailure size="line" error={firstError} retry={() => mod.load().catch(() => undefined)} />);
    expect(screen.getByRole("alert").getAttribute("data-lazy-recovery")).toBe("retry");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();

    // Second failure escalates to "reload" and subsequent calls fail fast without re-running the importer.
    await expect(mod.load()).rejects.toBe(secondError);
    expect(attempt).toBe(2);
    expect(lazyModuleFailure(secondError)).toEqual({ error: secondError, recovery: "reload" });
    await expect(mod.load()).rejects.toBe(secondError);
    expect(attempt).toBe(2);

    rerender(<ReadFailure size="line" error={secondError} retry={() => mod.load().catch(() => undefined)} />);
    expect(screen.getByRole("alert").getAttribute("data-lazy-recovery")).toBe("reload");
    expect(screen.getByRole("button", { name: "Reload page" })).toBeTruthy();
    testClient.clear();
  });

  it("does not count preload failures toward user-visible retry/reload recovery and notifies subscribers on load", async () => {
    let attempt = 0;
    const preloadError = new TypeError("preload offline");
    const firstOpenError = new TypeError("first open offline");
    const mod = defineLazyModule(async () => {
      attempt += 1;
      if (attempt === 1) throw preloadError;
      if (attempt === 2) throw firstOpenError;
      return { value: 42 };
    });

    const seen: number[] = [];
    const skipped: number[] = [];
    const unsubscribe = mod.subscribe((loaded) => seen.push(loaded.value));
    const unsubscribeSkipped = mod.subscribe((loaded) => skipped.push(loaded.value));
    unsubscribeSkipped();

    // Speculative preload fails silently and does NOT record a user-visible failure.
    await expect(mod.preload()).resolves.toBeUndefined();
    expect(mod.failure()).toBeUndefined();
    expect(lazyModuleFailure(preloadError)).toBeUndefined();
    expect(attempt).toBe(1);

    // Repeated speculative preload calls do not spam failing background fetches.
    await expect(mod.preload()).resolves.toBeUndefined();
    expect(attempt).toBe(1);
    expect(mod.failure()).toBeUndefined();

    // First real load counts as the first user-visible failure ("retry", not "reload").
    await expect(mod.load()).rejects.toBe(firstOpenError);
    expect(attempt).toBe(2);
    expect(mod.failure()?.recovery).toBe("retry");
    expect(lazyModuleFailure(firstOpenError)).toEqual({ error: firstOpenError, recovery: "retry" });

    // Speculative preload after a user-visible failure still does not consume the retry budget.
    await expect(mod.preload()).resolves.toBeUndefined();
    expect(attempt).toBe(2);
    expect(mod.failure()?.recovery).toBe("retry");

    // Explicit retry load succeeds, clears failure, and notifies active subscribers only.
    await expect(mod.load()).resolves.toEqual({ value: 42 });
    expect(attempt).toBe(3);
    expect(mod.failure()).toBeUndefined();
    expect(seen).toEqual([42]);
    expect(skipped).toEqual([]);
    unsubscribe();
  });

  it("counts an in-flight preload joined by a real load as the first user-visible Retry failure", async () => {
    let rejectPending!: (error: unknown) => void;
    const mod = defineLazyModule(() => new Promise<{ ok: true }>((_, reject) => {
      rejectPending = reject;
    }));

    const preloadPromise = mod.preload();
    const loadPromise = mod.load();
    const error = new TypeError("joined failure");
    rejectPending(error);

    await expect(preloadPromise).resolves.toBeUndefined();
    await expect(loadPromise).rejects.toBe(error);
    expect(mod.failure()).toEqual({ error, recovery: "retry" });
    expect(lazyModuleFailure(error)).toEqual({ error, recovery: "retry" });
  });

  it("keeps loaded surface state intact across parent rerenders after a cold open", async () => {
    const surface = defineLazySurface(async () => ({ SamplePanel }), (mod) => mod.SamplePanel, <div data-fallback>Loading</div>);
    const Panel = surface.Surface;

    const { rerender } = render(<Panel label="Initial" />);
    const input = await screen.findByLabelText<HTMLInputElement>("Draft");
    fireEvent.change(input, { target: { value: "unsaved text" } });
    expect(input.value).toBe("unsaved text");

    rerender(<Panel label="Updated" />);
    expect(screen.getByText("Updated")).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>("Draft")).toBe(input);
    expect(input.value).toBe("unsaved text");
  });
});

it("names the settings on a phone and lets them be closed while their code is still loading", async () => {
  onTestFinished(narrowScreen(true).restore);
  render(<TestWorkspace data={screenData(tree())}><SettingsHost /></TestWorkspace>);
  act(() => useDialogStore.getState().open("settings"));
  expect(settingsDialogSurface.loaded()).toBe(false);
  expect(screen.getByRole("heading", { name: "Settings" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(useDialogStore.getState().settings).toBeNull();
  await act(async () => { await settingsDialogSurface.preload(); });
});
