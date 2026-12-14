import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { defineLazySurface, preloadOnIntent } from "@/lib/lazy-surface";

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

  it("clears failed load state so a subsequent open can recover", async () => {
    let attempt = 0;
    const load = vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) throw new Error("offline");
      return { SamplePanel };
    });
    const surface = defineLazySurface(load, (mod) => mod.SamplePanel, <div data-fallback>Loading</div>);

    await expect(surface.preload()).rejects.toThrow("offline");
    expect(surface.loaded()).toBe(false);

    const Panel = surface.Surface;
    render(<Panel label="Recovered" />);
    expect(await screen.findByText("Recovered")).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);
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
      renderFailure: (error, retry) => (
        <div role="alert">
          <span>{error instanceof Error ? error.message : String(error)}</span>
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
