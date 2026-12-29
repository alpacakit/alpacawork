import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { act, cleanup, render, renderHook, waitFor } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { notify } from "../src/lib/notify";
import { GuideHost } from "../src/features/guide/GuideHost";
import { stepsLeft } from "../src/features/guide/guide-definition";
import { askApartFromGuides, pauseGuide, guideStage, startGuide } from "../src/features/guide/guide-state";
import { draftDocument, emptyDocument, serialize, textDocument } from "../src/features/coordinator/editor/document";
import { inputSetAside } from "../src/features/coordinator/editor/draft";
import { draftKey, useDraftStore } from "../src/features/forms/draft-store";
import { useGuideRows } from "../src/features/guide/learn";
import { FIRST_GUIDE, firstRequest, GUIDES } from "../src/features/guide/guides";
import { Welcome } from "../src/features/tree/Welcome";
import { useSitting } from "../src/features/reader/next-question";
import { NARROW_QUERY, useViewStore } from "../src/state/view-store";
import { SERVED, setConversationState } from "./conversation-fixture";
import { SAMPLE_PROJECT_NAME } from "@alpacawork/contract";
import { dto, homeFixture, project, screenData, TestWorkspace, tree } from "./fixtures";

const PHONE_GUIDE = GUIDES.find(guide => guide.id === "phone")!;
beforeAll(() => startI18n());
afterEach(() => { cleanup(); vi.restoreAllMocks(); act(() => { for (const guide of GUIDES) guideStage(guide).set(null); }); });

test("at a phone's width the guide shows no balloon and keeps its stage for a computer; the welcome offers its request", () => {
  const original = window.matchMedia;
  vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...original(query), matches: query === NARROW_QUERY }));
  const going = { stage: "started", at: 1, seen: [] } as const;
  render(<TestWorkspace><Welcome /><GuideHost /></TestWorkspace>);
  expect(document.querySelector("[data-welcome-try]")).toBeNull();
  // The guide begins (on a new person's first look) while the welcome stands.
  act(() => guideStage(FIRST_GUIDE).set(going));
  expect(document.querySelector("[data-guide-balloon]")).toBeNull();
  expect(document.querySelector("[data-welcome-try]")).not.toBeNull();
  expect(guideStage(FIRST_GUIDE).get()).toEqual(going);
  // A walkthrough that made no Task leaves the welcome in the list's place: the next steps stand in it.
  act(() => { guideStage(FIRST_GUIDE).set({ stage: "done" }); guideStage(GUIDES.find(guide => guide.id === "policy")!).set({ stage: "done", read: true }); });
  expect(document.querySelector("[data-welcome] [data-next-steps]")).not.toBeNull();
});

test("on a phone, where the first request's guide is not shown, a Task finished since it began clears it, and leads to the next step", async () => {
  const original = window.matchMedia;
  vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...original(query), matches: query === NARROW_QUERY || query.includes("coarse") }));
  const value = tree({ tasks: [dto({ state: "done" })], home: homeFixture([{ taskId: "T1", section: "done" }]) });
  const offered = async (at: number | null) => {
    act(() => guideStage(FIRST_GUIDE).set(at === null ? null : { stage: "started", at, seen: [] }));
    const data = screenData(value);
    data.info.counts.closed = { root: { finished: 1, shelved: 0 } };
    const { unmount } = render(<TestWorkspace data={data}><Welcome /><GuideHost /></TestWorkspace>);
    await act(() => new Promise(resolve => setTimeout(resolve, 50)));
    const row = document.querySelector("[data-next-steps] [data-how-to-row]")?.getAttribute("data-how-to-row");
    unmount();
    return row;
  };
  // Finished before it began, or never begun here: not what this guide asked for.
  expect([await offered(Date.now()), await offered(null)]).toEqual([undefined, undefined]);
  expect(await offered(1)).toBe("snippet");
  expect(guideStage(FIRST_GUIDE).get()).toEqual({ stage: "done", read: true });
});

test("on a phone, the first request goes on under another walkthrough begun meanwhile, so what comes of it still clears it", () => {
  const original = window.matchMedia;
  vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...original(query), matches: query === NARROW_QUERY || query.includes("coarse") }));
  const going = { stage: "started", at: 1, seen: [], sent: true } as const;
  act(() => { guideStage(FIRST_GUIDE).set(going); startGuide("snippet"); askApartFromGuides("Find checks"); });
  expect(guideStage(FIRST_GUIDE).get()).toEqual(going);
  expect(guideStage(GUIDES.find(guide => guide.id === "snippet")!).get()).toMatchObject({ paused: true });
});

test("on a phone, writing the welcome's request took the place of comes back once that is sent, and it was said that it would", async () => {
  const original = window.matchMedia;
  vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...original(query), matches: query === NARROW_QUERY || query.includes("coarse") }));
  const said = vi.spyOn(notify, "info");
  guideStage(FIRST_GUIDE).set({ stage: "started", at: 1, seen: [] });
  render(<TestWorkspace><Welcome /><GuideHost /></TestWorkspace>);
  const input = openInput({ doc: JSON.stringify(textDocument("Agenda")), phase: "composing" });
  act(() => document.querySelector<HTMLElement>("[data-welcome-try]")!.click());
  expect(serialize(draftDocument(input()))).toBe(firstRequest(i18n.t as never));
  expect(said).toHaveBeenCalledOnce();
  // Sent: the input is empty again.
  openInput({ doc: JSON.stringify(emptyDocument()), phase: "composing" });
  await waitFor(() => expect(serialize(draftDocument(input()))).toBe("Agenda"));
});

test("How to use on a phone lists the first request too, which its button puts in the input", async () => {
  const original = window.matchMedia;
  vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...original(query), matches: query === NARROW_QUERY || query.includes("coarse") }));
  const { result } = renderHook(() => useGuideRows(), { wrapper: ({ children }) => <TestWorkspace data={screenData()}>{children}</TestWorkspace> });
  expect(result.current[0]).toMatchObject({ key: "computer", level: "first", done: false });
  expect(result.current[0]!.restart).toBeUndefined();
  const input = openInput({ doc: JSON.stringify(emptyDocument()), phase: "composing" });
  act(() => result.current[0]!.action.run());
  await waitFor(() => expect(serialize(draftDocument(input()))).toBe(firstRequest(i18n.t as never)));
  // It goes on from here, so that what comes of it clears it.
  expect(guideStage(FIRST_GUIDE).get()).toMatchObject({ stage: "started" });
});

const openInput = (values: Record<string, string>) => {
  const key = draftKey("/fixture", "coordinator", "c1");
  act(() => setConversationState({ conversation: { id: "c1", nextLaunch: { agent: "claude", values: {} }, ...SERVED, busy: false, turns: [] } }));
  act(() => useDraftStore.setState({ entries: { [key]: { status: "editing", values: { requestId: "r0", ...values } } } }));
  return () => useDraftStore.getState().entries[key]!.values;
};

test("a walkthrough's request waits while a file is being sent: nothing is put in and the step stays", { timeout: 20_000 }, async () => {
  await import("../src/features/guide/Guide");
  const said = vi.spyOn(notify, "info");
  const policy = guideStage(GUIDES.find(guide => guide.id === "policy")!);
  policy.set({ stage: "started", at: 1, seen: ["policy-intro"], cursor: "policy-ask" });
  act(() => useViewStore.getState().setProject("P100"));
  render(<TestWorkspace data={screenData(tree({ tasks: [project({ id: "P100", title: SAMPLE_PROJECT_NAME })] }))}><GuideHost /></TestWorkspace>);
  const input = openInput({ doc: JSON.stringify(emptyDocument()), phase: "prepared", uploadOps: "[]" });
  await waitFor(() => expect(document.querySelector("[data-guide-action]")).not.toBeNull());
  const fill = document.querySelector<HTMLElement>("[data-guide-action]")!;
  act(() => fill.click());
  expect(policy.get()).toMatchObject({ cursor: "policy-ask", seen: ["policy-intro"] });
  expect(serialize(draftDocument(input()))).toBe("");
  expect(said).toHaveBeenCalledOnce();
  act(() => useViewStore.getState().setProject(null));
});

test("asking from past conversations puts the walkthrough going on aside, and says the writing it sets aside comes back", async () => {
  const said = vi.spyOn(notify, "info");
  const policy = GUIDES.find(guide => guide.id === "policy")!;
  guideStage(policy).set({ stage: "started", at: 1, seen: [] });
  const input = openInput({ doc: JSON.stringify(textDocument("Agenda")), phase: "composing" });
  act(() => askApartFromGuides("Find checks"));
  expect(guideStage(policy).get()).toMatchObject({ stage: "started", paused: true });
  await waitFor(() => expect(serialize(draftDocument(input()))).toBe("Find checks"));
  expect(said).toHaveBeenCalledOnce();
  inputSetAside.remove();
});

test("a phone's guide whose every step has been read is stored as read, and nothing is said over what the person is on", { timeout: 20_000 }, async () => {
  const original = window.matchMedia;
  vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...original(query), matches: query === NARROW_QUERY || query.includes("coarse") }));
  // The balloon is loaded on first use.
  await import("../src/features/guide/Guide");
  const said = vi.spyOn(notify, "info");
  // As Next on the last step leaves it.
  guideStage(PHONE_GUIDE).set({ stage: "started", at: 1, seen: stepsLeft(PHONE_GUIDE, []).map(step => step.id) });
  render(<TestWorkspace><GuideHost /></TestWorkspace>);
  act(() => setConversationState({ conversation: { id: "c1", nextLaunch: { agent: "claude", values: {} }, ...SERVED, busy: false, turns: [] } }));
  await waitFor(() => expect(guideStage(PHONE_GUIDE).get()).toEqual({ stage: "done", read: true }), { timeout: 3000 });
  expect(said).not.toHaveBeenCalled();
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
  act(() => pauseGuide(policy));
  await act(() => new Promise(resolve => setTimeout(resolve, 500)));
  expect(guideStage(PHONE_GUIDE).get()).toEqual(phone);
});


test("a snippet's mark with nothing chosen yet is not something to send: the step that says what to choose stays", { timeout: 20_000 }, async () => {
  await import("../src/features/guide/Guide");
  const snippet = guideStage(GUIDES.find(guide => guide.id === "snippet")!);
  const at = async (words: string) => {
    act(() => snippet.set({ stage: "started", at: Date.now(), cursor: "snippet-2-ask", seen: ["snippet-intro", "snippet-ask", "snippet-send", "snippet-wait"], known: [], made: { snippet: { key: "S1", id: "S1" } } }));
    const { unmount } = render(<TestWorkspace data={screenData(tree({ tasks: [project({ id: "P100", title: SAMPLE_PROJECT_NAME })] }))}><GuideHost /></TestWorkspace>);
    openInput({ doc: JSON.stringify(textDocument(words)), phase: "composing" });
    await act(() => new Promise(resolve => setTimeout(resolve, 400)));
    const { cursor } = snippet.get() as { cursor?: string };
    unmount();
    return cursor;
  };
  expect([await at(";"), await at("Show the status")]).toEqual(["snippet-2-ask", "snippet-2-send"]);
});

test("a walkthrough's end closes the report Done was pressed on here, and nothing the person has open otherwise", { timeout: 20_000 }, async () => {
  await import("../src/features/guide/Guide");
  const snippet = guideStage(GUIDES.find(guide => guide.id === "snippet")!);
  const tasks = [project({ id: "P100", title: SAMPLE_PROJECT_NAME }), dto({ id: "T1", state: "done", parentId: "P100" }), dto({ id: "T2", state: "todo", parentId: "P100" })];
  act(() => snippet.set({ stage: "started", at: 1, cursor: "snippet-finish", sent: true, known: [],
    seen: ["snippet-intro", "snippet-ask", "snippet-send", "snippet-wait", "snippet-2-ask", "snippet-2-send", "snippet-2-wait", "snippet-2-open", "snippet-report"],
    made: { snippet: { key: "S1", id: "S1" }, task: { key: "T1", id: "T1" } } }));
  render(<TestWorkspace data={screenData(tree({ tasks }))}><GuideHost /></TestWorkspace>);
  openInput({ doc: JSON.stringify(emptyDocument()), phase: "composing" });
  act(() => useViewStore.getState().openReader("T2"));
  const open = () => useViewStore.getState().reader.open;
  // As on another tab, or on a later load of the page: the end is reached with no Done pressed here.
  await waitFor(() => expect(snippet.get()).toMatchObject({ cursor: "snippet-end" }), { timeout: 3000 });
  await act(() => new Promise(resolve => setTimeout(resolve, 300)));
  expect(open()).toBe(true);
  act(() => useSitting.setState({ departures: { T1: { answer: "done", id: "press-1", status: () => "confirmed" } } } as never));
  await waitFor(() => expect(open()).toBe(false));
  // Once only: what is opened from then on stays.
  act(() => useViewStore.getState().openReader("T2"));
  await act(() => new Promise(resolve => setTimeout(resolve, 300)));
  expect(open()).toBe(true);
  act(() => { useSitting.setState({ departures: {} }); useViewStore.getState().closeReader(); });
});
