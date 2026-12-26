import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { AppGuideTab } from "../src/features/panels/AppGuideTab";

type Answer = { status: "serving" | "unverified"; publicUrl: string | null; localUrl: string | null };
const query = vi.hoisted(() => ({ data: undefined as undefined | Answer, last: undefined as undefined | Answer,
  isPending: false, isError: false, refetch: vi.fn() }));
vi.mock("../src/data/mobile-access", () => ({ useMobileAccess: () => query }));
vi.mock("../src/data/push", () => ({ isPhone: () => false, usePushDevices: () => ({ data: undefined }) }));
const clip = vi.hoisted(() => ({ texts: [] as string[] }));
vi.mock("../src/lib/clipboard", () => ({
  textClip: (text: string) => ({ text }),
  writeClip: (value: { text: string }) => { clip.texts.push(value.text); return Promise.resolve(true); },
}));
beforeAll(() => startI18n());
beforeEach(async () => { await i18n.changeLanguage("en"); clip.texts = []; Object.assign(query, {
  data: { status: "serving", publicUrl: null, localUrl: "http://127.0.0.1:5682/" }, last: undefined, isPending: false, isError: false }); query.refetch.mockClear(); });
afterEach(cleanup);

const part = (name: string) => screen.getByRole("region", { name });
const prompt = () => document.querySelector("[data-ask-prompt]");

test("without a published URL, the instruction for an AI copies as shown and no QR is drawn", async () => {
  render(<AppGuideTab />);
  const phone = part("Use from your phone");
  expect(within(phone).getAllByRole("listitem")).toHaveLength(5);
  fireEvent.click(within(phone).getByRole("button", { name: "Copy the instruction" }));
  await screen.findByRole("button", { name: "Copied" });
  expect(clip.texts).toEqual([prompt()!.textContent]);
  expect(within(phone).queryByRole("img")).toBeNull();
});

test("the configured URL and its QR replace the instruction, and disappear when the read fails or becomes unverified", () => {
  const url = "https://pc.example.ts.net:8443/";
  query.data = { status: "serving", publicUrl: url, localUrl: "http://127.0.0.1:5682/" };
  const view = render(<AppGuideTab />);
  const phone = part("Use from your phone");
  expect(within(phone).getByRole("link", { name: url }).getAttribute("href")).toBe(url);
  expect(within(phone).getByRole("img")).toBeTruthy();
  expect(within(phone).getByRole("button", { name: "Copy URL" })).toBeTruthy();
  expect(prompt()).toBeNull();
  query.isError = true; view.rerender(<AppGuideTab />);
  expect(within(phone).queryByRole("img")).toBeNull();
  expect(within(phone).queryByRole("link", { name: url })).toBeNull();
  // The URL may still be there, so the way back is to check again, not to make another.
  expect(prompt()).toBeNull();
  fireEvent.click(within(phone).getByRole("button", { name: "Retry" }));
  expect(query.refetch).toHaveBeenCalledOnce();
  query.isError = false; query.data.status = "unverified"; view.rerender(<AppGuideTab />);
  expect(within(phone).queryByRole("img")).toBeNull();
  expect(within(phone).getByRole("alert")).toBeTruthy();
});

test("while the URL is being checked, the steps stay and no QR is drawn", () => {
  query.data = undefined; query.isPending = true;
  render(<AppGuideTab />);
  const phone = part("Use from your phone");
  expect(within(phone).getByRole("status")).toBeTruthy();
  expect(within(phone).getAllByRole("listitem")).toHaveLength(5);
  expect(within(phone).queryByRole("img")).toBeNull();
});

test("while the URL is read again, the steps keep their shape and the last code cannot be used", () => {
  query.data = undefined; query.last = { status: "serving", publicUrl: "https://pc.example.ts.net:8443/", localUrl: null };
  render(<AppGuideTab />);
  const phone = part("Use from your phone");
  expect(within(phone).queryByRole("status")).toBeNull();
  expect(prompt()).toBeNull();
  expect(document.querySelector("[data-mobile-url]")!.classList.contains("invisible")).toBe(true);
});
