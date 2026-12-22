import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { startI18n } from "@alpacawork/i18n";
import { ToLatest } from "../src/features/coordinator/ToLatest";
import { scrollThreadToEnd } from "../src/features/coordinator/thread-position";

vi.mock("../src/features/coordinator/thread-position", () => ({ scrollThreadToEnd: vi.fn() }));

beforeAll(() => startI18n());
afterEach(cleanup);

test("the way to the latest stays in the conversation's footer and hides at the end", async () => {
  const area = document.createElement("div");
  const scroller = document.createElement("div");
  scroller.setAttribute("data-card-scroll", "");
  area.append(scroller);
  const footer = document.createElement("footer");
  document.body.append(area, footer);
  try {
    render(<ToLatest area={{ current: area }} />, { container: footer });
    await act(() => { scroller.setAttribute("data-thread-away", ""); });
    const latest = await within(footer).findByRole("button", { name: "Go to latest" });
    expect(area.contains(latest)).toBe(false);

    latest.click();
    expect(scrollThreadToEnd).toHaveBeenCalledWith(scroller, true);

    await act(() => { scroller.removeAttribute("data-thread-away"); });
    expect(screen.queryByRole("button", { name: "Go to latest" })).toBeNull();
  } finally {
    cleanup();
    area.remove();
    footer.remove();
  }
});
