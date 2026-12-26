import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { startI18n } from "@alpacawork/i18n";
import { notify } from "../src/lib/notify";
import { GuideHost } from "../src/features/guide/GuideHost";
import { stepsLeft } from "../src/features/guide/guide-definition";
import { closeGuide, guideStage } from "../src/features/guide/guide-state";
import { FIRST_GUIDE, GUIDES } from "../src/features/guide/guides";
import { Welcome } from "../src/features/tree/Welcome";
import { NARROW_QUERY } from "../src/state/view-store";
import { SERVED, setConversationState } from "./conversation-fixture";
import { TestWorkspace } from "./fixtures";

const PHONE_GUIDE = GUIDES.find(guide => guide.id === "phone")!;
beforeAll(() => startI18n());
afterEach(() => { cleanup(); vi.restoreAllMocks(); act(() => { for (const guide of GUIDES) guideStage(guide).set(null); }); });

test("at a phone's width the guide shows no balloon and keeps its stage for a computer; the welcome says where it is shown", () => {
  const original = window.matchMedia;
  vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...original(query), matches: query === NARROW_QUERY }));
  const going = { stage: "started", at: 1, seen: [] } as const;
  render(<TestWorkspace><Welcome /><GuideHost /></TestWorkspace>);
  expect(document.querySelector("[data-guide-elsewhere]")).toBeNull();
  // The guide begins (on a new person's first look) while the welcome stands.
  act(() => guideStage(FIRST_GUIDE).set(going));
  expect(document.querySelector("[data-guide-balloon]")).toBeNull();
  expect(document.querySelector("[data-guide-elsewhere]")).not.toBeNull();
  expect(guideStage(FIRST_GUIDE).get()).toEqual(going);
  // A walkthrough that made no Task leaves the welcome in the list's place: the next steps stand in it.
  act(() => { guideStage(GUIDES.find(guide => guide.id === "policy")!).set({ stage: "done", read: true }); });
  expect(document.querySelector("[data-welcome] [data-next-steps]")).not.toBeNull();
});

test("a phone's guide whose every step has been read is stored as read", { timeout: 20_000 }, async () => {
  const original = window.matchMedia;
  vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...original(query), matches: query === NARROW_QUERY || query.includes("coarse") }));
  // The balloon is loaded on first use.
  await import("../src/features/guide/Guide");
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const said = vi.spyOn(notify, "info");
  // As Next on the last step leaves it.
  guideStage(PHONE_GUIDE).set({ stage: "started", at: 1, seen: stepsLeft(PHONE_GUIDE, []).map(step => step.id) });
  render(<TestWorkspace><GuideHost /></TestWorkspace>);
  act(() => setConversationState({ conversation: { id: "c1", nextLaunch: { agent: "claude", values: {} }, ...SERVED, busy: false, turns: [] } }));
  await waitFor(() => expect(guideStage(PHONE_GUIDE).get()).toEqual({ stage: "done", read: true }), { timeout: 3000 });
  // How to use cannot start a phone's guide again, so its end does not send the person there.
  await waitFor(() => expect(said).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: "guide-closed", detail: undefined })));
});

test("a word said in passing does not follow a walkthrough on the same load of the page", { timeout: 20_000 }, async () => {
  const original = window.matchMedia;
  vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...original(query), matches: query === NARROW_QUERY || query.includes("coarse") }));
  await import("../src/features/guide/Guide");
  const policy = GUIDES.find(guide => guide.id === "policy")!;
  guideStage(policy).set({ stage: "started", at: 1, seen: [] });
  // Were its balloon mounted, its first pass would store it as read, as in the test above.
  const phone = { stage: "started", at: 1, seen: stepsLeft(PHONE_GUIDE, []).map(step => step.id) } as const;
  guideStage(PHONE_GUIDE).set(phone);
  render(<TestWorkspace><GuideHost /></TestWorkspace>);
  act(() => setConversationState({ conversation: { id: "c1", nextLaunch: { agent: "claude", values: {} }, ...SERVED, busy: false, turns: [] } }));
  act(() => closeGuide(policy));
  await act(() => new Promise(resolve => setTimeout(resolve, 500)));
  expect(guideStage(PHONE_GUIDE).get()).toEqual(phone);
});

