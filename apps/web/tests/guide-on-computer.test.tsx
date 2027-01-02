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
import { useClearAsk } from "../src/features/guide/clear-practice";
import { useGuideRows } from "../src/features/guide/learn";
import { FIRST_GUIDE, firstRequest, GUIDES } from "../src/features/guide/guides";
import { courseState, openCourse, type CourseState } from "../src/features/course/course-state";
import { Welcome } from "../src/features/tree/Welcome";
import { useSitting } from "../src/features/reader/next-question";
import { NARROW_QUERY, useViewStore } from "../src/state/view-store";
import { SERVED, setConversationState } from "./conversation-fixture";
import { SAMPLE_PROJECT_NAME } from "@alpacawork/contract";
import { dto, homeFixture, project, screenData, taskFixture, type TaskFixture, TestWorkspace, tree } from "./fixtures";

/** The practice project alone, and with a finished Task in it or in another project. */
const practice = (tasks: TaskFixture[] = [], home?: ReturnType<typeof homeFixture>) =>
  screenData(tree({ tasks: [project({ id: "P100", title: SAMPLE_PROJECT_NAME }), ...tasks], ...home && { home } }));
const PHONE_GUIDE = GUIDES.find(guide => guide.id === "phone")!;
beforeAll(() => startI18n());
afterEach(() => { cleanup(); vi.restoreAllMocks(); act(() => { useClearAsk.setState({ open: false }); useViewStore.getState().setProject(null); for (const guide of GUIDES) guideStage(guide).set(null); }); });

test("at a phone's width the guide shows no balloon and keeps its stage for a computer; the welcome offers its request", () => {
  const original = window.matchMedia;
  vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...original(query), matches: query === NARROW_QUERY }));
  const going = { stage: "started", at: 1, seen: [] } as const;
  render(<TestWorkspace data={practice()}><Welcome /><GuideHost /></TestWorkspace>);
  expect(document.querySelector("[data-welcome-try]")).not.toBeNull();
  expect(guideStage(FIRST_GUIDE).get()).toBeNull();
  act(() => guideStage(FIRST_GUIDE).set(going));
  expect(document.querySelector("[data-guide-balloon]")).toBeNull();
  expect(document.querySelector("[data-welcome-try]")).not.toBeNull();
  expect(guideStage(FIRST_GUIDE).get()).toEqual(going);
  // What to try next opens a lesson, which a phone's width has no room for: nothing is offered there.
  act(() => { guideStage(FIRST_GUIDE).set({ stage: "done" }); guideStage(GUIDES.find(guide => guide.id === "policy")!).set({ stage: "done", read: true }); });
  expect(document.querySelector("[data-next-steps]")).toBeNull();
});

test("on a computer nothing starts by itself: the welcome offers the walkthrough, and their own project until there is one", () => {
  const { rerender } = render(<TestWorkspace data={practice()}><Welcome /><GuideHost /></TestWorkspace>);
  expect([...GUIDES].filter(guide => guideStage(guide).get())).toEqual([]);
  expect(document.querySelector("[data-welcome-own]")).not.toBeNull();
  act(() => document.querySelector<HTMLElement>("[data-welcome-learn]")!.click());
  expect(guideStage(FIRST_GUIDE).get()).toMatchObject({ stage: "started" });
  expect(useViewStore.getState().project).toBe("P100");
  // While it goes on its own balloon says what to press.
  expect(document.querySelector("[data-welcome-learn], [data-welcome-own], [data-welcome-note]")).toBeNull();
  act(() => { guideStage(FIRST_GUIDE).set(null); useViewStore.getState().setProject(null); });
  // With a project of their own, only where to ask; in the practice project the walkthrough still.
  rerender(<TestWorkspace data={screenData(tree({ tasks: [project({ id: "P100", title: SAMPLE_PROJECT_NAME }), project({ id: "P2", title: "Mine" })] }))}><Welcome /><GuideHost /></TestWorkspace>);
  expect(document.querySelector("[data-welcome-learn], [data-welcome-own]")).toBeNull();
  expect(document.querySelector("[data-welcome-note]")).not.toBeNull();
  act(() => useViewStore.getState().setProject("P100"));
  expect(document.querySelector("[data-welcome-learn]")).not.toBeNull();
  expect(document.querySelector("[data-welcome-own]")).toBeNull();
});

test("on a phone, where the first request's guide is not shown, a Task finished in the practice project since it began clears it", async () => {
  const original = window.matchMedia;
  vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...original(query), matches: query === NARROW_QUERY || query.includes("coarse") }));
  const stageAfter = async (at: number | null, projectId = "P100") => {
    act(() => guideStage(FIRST_GUIDE).set(at === null ? null : { stage: "started", at, seen: [] }));
    const data = practice([taskFixture({ state: "done", projectId })], homeFixture([{ taskId: "T1", section: "done" }]));
    data.info.counts.closed = { root: { finished: 1, shelved: 0 } };
    const { unmount } = render(<TestWorkspace data={data}><Welcome /><GuideHost /></TestWorkspace>);
    await act(() => new Promise(resolve => setTimeout(resolve, 50)));
    unmount();
    return guideStage(FIRST_GUIDE).get()?.stage;
  };
  // Finished before it began, or never begun here: not what this guide asked for.
  expect([await stageAfter(Date.now()), await stageAfter(null)]).toEqual(["started", undefined]);
  // Nor is the person's own work, finished in another project meanwhile.
  expect(await stageAfter(1, "P1")).toBe("started");
  expect(useClearAsk.getState().open).toBe(false);
  expect(await stageAfter(1)).toBe("done");
  expect(guideStage(FIRST_GUIDE).get()).toEqual({ stage: "done", read: true });
});

test("on a phone, the first request goes on under another walkthrough begun meanwhile, so what comes of it still clears it", async () => {
  const original = window.matchMedia;
  vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...original(query), matches: query === NARROW_QUERY || query.includes("coarse") }));
  const going = { stage: "started", at: 1, seen: [], sent: true } as const;
  act(() => { guideStage(FIRST_GUIDE).set(going); startGuide("snippet"); askApartFromGuides("Find checks"); });
  expect(guideStage(FIRST_GUIDE).get()).toEqual(going);
  expect(guideStage(GUIDES.find(guide => guide.id === "snippet")!).get()).toMatchObject({ paused: true });
  // The request goes in a frame later: not into the next test.
  await act(() => new Promise(resolve => requestAnimationFrame(resolve)));
});

test("on a phone, writing the welcome's request took the place of comes back once that is sent, and it was said that it would", async () => {
  const original = window.matchMedia;
  vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...original(query), matches: query === NARROW_QUERY || query.includes("coarse") }));
  const said = vi.spyOn(notify, "info");
  guideStage(FIRST_GUIDE).set({ stage: "started", at: 1, seen: [] });
  render(<TestWorkspace data={practice()}><Welcome /><GuideHost /></TestWorkspace>);
  const input = openInput({ doc: JSON.stringify(textDocument("Agenda")), phase: "composing" });
  act(() => document.querySelector<HTMLElement>("[data-welcome-try]")!.click());
  await waitFor(() => expect(serialize(draftDocument(input()))).toBe(`P100（${SAMPLE_PROJECT_NAME}）  ${firstRequest(i18n.t as never)}`));
  expect(useViewStore.getState().project).toBe("P100");
  expect(said).toHaveBeenCalledOnce();
  // Sent: the input is empty again.
  openInput({ doc: JSON.stringify(emptyDocument()), phase: "composing" });
  await waitFor(() => expect(serialize(draftDocument(input()))).toBe("Agenda"));
});

test("How to use on a phone lists the first request too, which its button puts in the input", async () => {
  const original = window.matchMedia;
  vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...original(query), matches: query === NARROW_QUERY || query.includes("coarse") }));
  const { result } = renderHook(() => useGuideRows(), { wrapper: ({ children }) => <TestWorkspace data={practice()}>{children}</TestWorkspace> });
  expect(result.current[0]).toMatchObject({ key: "computer", level: "first", done: false });
  expect(result.current[0]!.restart).toBeUndefined();
  const input = openInput({ doc: JSON.stringify(emptyDocument()), phase: "composing" });
  act(() => result.current[0]!.action.run());
  await waitFor(() => expect(serialize(draftDocument(input()))).toBe(`P100（${SAMPLE_PROJECT_NAME}）  ${firstRequest(i18n.t as never)}`));
  expect(useViewStore.getState().project).toBe("P100");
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
  policy.set({ stage: "started", at: 1, seen: [], cursor: "policy-ask" });
  act(() => useViewStore.getState().setProject("P100"));
  render(<TestWorkspace data={screenData(tree({ tasks: [project({ id: "P100", title: SAMPLE_PROJECT_NAME })] }))}><GuideHost /></TestWorkspace>);
  const input = openInput({ doc: JSON.stringify(emptyDocument()), phase: "prepared", uploadOps: "[]" });
  await waitFor(() => expect(document.querySelector("[data-guide-action]")).not.toBeNull());
  const fill = document.querySelector<HTMLElement>("[data-guide-action]")!;
  act(() => fill.click());
  expect(policy.get()).toMatchObject({ cursor: "policy-ask", seen: [] });
  expect(serialize(draftDocument(input()))).toBe("");
  expect(said).toHaveBeenCalledOnce();
  act(() => useViewStore.getState().setProject(null));
});

test("a walkthrough tried again says so in its request, which alone would be taken for the one sent before", { timeout: 20_000 }, async () => {
  await import("../src/features/guide/Guide");
  const request = i18n.t("tree:guide.policyRequest"), policy = guideStage(GUIDES.find(guide => guide.id === "policy")!);
  const put = async (read: object) => {
    policy.set({ stage: "started", at: 1, seen: [], cursor: "policy-ask", ...read });
    act(() => useViewStore.getState().setProject("P100"));
    const { unmount } = render(<TestWorkspace data={screenData(tree({ tasks: [project({ id: "P100", title: SAMPLE_PROJECT_NAME })] }))}><GuideHost /></TestWorkspace>);
    const input = openInput({ doc: JSON.stringify(emptyDocument()), phase: "composing" });
    await waitFor(() => expect(document.querySelector("[data-guide-action]")).not.toBeNull());
    act(() => document.querySelector<HTMLElement>("[data-guide-action]")!.click());
    const words = serialize(draftDocument(input()));
    unmount();
    return words;
  };
  const again = `${i18n.t("tree:guide.againRequest")}\n${request}`, first = await put({});
  expect([first.endsWith(request), first.endsWith(again)]).toEqual([true, false]);
  expect((await put({ read: true })).endsWith(again)).toBe(true);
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
  act(() => useViewStore.getState().setProject("P100"));
  const at = async (words: string) => {
    act(() => snippet.set({ stage: "started", at: Date.now(), cursor: "snippet-use", sent: true, seen: ["snippet-ask", "snippet-send", "snippet-wait"], known: [], made: { snippet: { key: "S1", id: "S1" } } }));
    const { unmount } = render(<TestWorkspace data={screenData(tree({ tasks: [project({ id: "P100", title: SAMPLE_PROJECT_NAME })] }))}><GuideHost /></TestWorkspace>);
    openInput({ doc: JSON.stringify(textDocument(`P100（${SAMPLE_PROJECT_NAME}） ${words}`)), phase: "composing" });
    await act(() => new Promise(resolve => setTimeout(resolve, 400)));
    const { cursor } = snippet.get() as { cursor?: string };
    unmount();
    return cursor;
  };
  expect([await at(";"), await at("Show the status")]).toEqual(["snippet-use", "snippet-place"]);
  act(() => useViewStore.getState().setProject(null));
});

test("a walkthrough past Done closes the report it was pressed on here, and nothing the person has open otherwise", { timeout: 20_000 }, async () => {
  await import("../src/features/guide/Guide");
  const policy = guideStage(GUIDES.find(guide => guide.id === "policy")!);
  const tasks = [project({ id: "P100", title: SAMPLE_PROJECT_NAME }), dto({ id: "T1", state: "done", parentId: "P100" }), dto({ id: "T2", state: "todo", parentId: "P100" })];
  act(() => policy.set({ stage: "started", at: 1, cursor: "policy-finish", sent: true, known: [],
    seen: ["policy-ask", "policy-send", "policy-wait", "policy-open"], made: { policy: { key: "P100@1", id: "P100" }, task: { key: "T1", id: "T1" } } }));
  render(<TestWorkspace data={screenData(tree({ tasks }))}><GuideHost /></TestWorkspace>);
  openInput({ doc: JSON.stringify(emptyDocument()), phase: "composing" });
  act(() => useViewStore.getState().openReader("T2"));
  const open = () => useViewStore.getState().reader.open;
  // As on another tab, or on a later load of the page: what follows is reached with no Done pressed here.
  await waitFor(() => expect(policy.get()).toMatchObject({ cursor: "policy-place" }), { timeout: 3000 });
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

test("at the last words How to use stays as it was: the button names it while closed, and a page of it opened ends the guide", { timeout: 20_000 }, async () => {
  await import("../src/features/guide/Guide");
  const guide = GUIDES.find(each => each.id === "snippet")!, stage = guideStage(guide), over = { stage: "done", read: true } as const;
  const reach = async (course: CourseState | null) => {
    act(() => { courseState.set(course); stage.set({ stage: "started", at: 1, cursor: "snippet-end", sent: true, read: true, known: [],
      seen: guide.steps.slice(0, -1).map(step => step.id), made: { snippet: { key: "S1", id: "S1" } } }); });
    render(<TestWorkspace data={practice([taskFixture({ state: "done", projectId: "P100" })])}><p data-snippet="S1" /><GuideHost /></TestWorkspace>);
    openInput({ doc: JSON.stringify(emptyDocument()), phase: "composing" });
    await waitFor(() => expect(document.querySelector("[data-guide-end]")).not.toBeNull(), { timeout: 3000 });
    expect(courseState.get()).toEqual(course);
    return document.querySelector("[data-guide-on]")!.textContent;
  };
  const t = i18n.getFixedT("en"), beside = { page: "snippet", reading: false, folded: false };
  const folded = { ...beside, folded: true };
  for (const [course, name] of [[null, t("chrome:course.unfold")], [beside, t("tree:guide.goOn")], [folded, t("chrome:course.unfold")]] as const) {
    expect(await reach(course)).toBe(name);
    act(() => document.querySelector<HTMLElement>("[data-guide-end]")!.click());
    expect([stage.get(), courseState.get()]).toEqual([over, course]);
    cleanup();
  }
  // A window too narrow for the contents shows them as a strip too.
  const wide = window.matchMedia;
  vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...wide(query), matches: query === "(width < 1000px)" }));
  expect(await reach(beside)).toBe(t("chrome:course.unfold"));
  vi.mocked(window.matchMedia).mockRestore();
  cleanup();
  await reach(null);
  act(() => openCourse("checks"));
  await waitFor(() => expect(stage.get()).toEqual(over));
  expect(courseState.get()).toMatchObject({ page: "checks", reading: true });
  act(() => courseState.set(null));
});

test("only a message about the practice project counts as a guide's request: one about the person's own work does not", { timeout: 20_000 }, async () => {
  await import("../src/features/guide/Guide");
  const model = guideStage(GUIDES.find(guide => guide.id === "model")!), at = Date.now();
  act(() => useViewStore.getState().setProject("P100"));
  const after = async (ask: string) => {
    act(() => model.set({ stage: "started", at, seen: [], cursor: "model-ask", known: [] }));
    const turn = { id: "m1", at: new Date(at + 1000).toISOString(), ask, attachments: [], status: "running" as const, waiting: false, answer: null, seen: true, answeredAt: null, error: null, result: null };
    const { unmount } = render(<TestWorkspace data={practice()}><GuideHost /></TestWorkspace>);
    act(() => setConversationState({ conversation: { id: "c1", nextLaunch: { agent: "claude", values: {} }, ...SERVED, busy: false, turns: [turn] } }));
    await act(() => new Promise(resolve => setTimeout(resolve, 400)));
    unmount();
    return !!(model.get() as { sent?: true }).sent;
  };
  expect([await after("P2（Mine） Fix the menu"), await after("Fix the menu"), await after(`P100（${SAMPLE_PROJECT_NAME}） Give research a fast model`)]).toEqual([false, false, true]);
  act(() => useViewStore.getState().setProject(null));
});

test("a message that names no project counts by the project it was sent from, also once the conversation holds it", { timeout: 20_000 }, async () => {
  await import("../src/features/guide/Guide");
  const model = guideStage(GUIDES.find(guide => guide.id === "model")!), at = Date.now(), words = "Give research a fast model";
  const talk = (turns: object[]) => act(() => setConversationState({ conversation: { id: "c1", nextLaunch: { agent: "claude", values: {} }, ...SERVED, busy: false, turns: turns as never } }));
  const settle = () => act(() => new Promise(resolve => setTimeout(resolve, 400)));
  const sentFrom = async (project: string) => {
    act(() => useViewStore.getState().setProject("P100"));
    act(() => model.set({ stage: "started", at, seen: [], cursor: "model-ask", known: [] }));
    const { unmount } = render(<TestWorkspace data={practice()}><GuideHost /></TestWorkspace>);
    talk([]);
    act(() => useDraftStore.setState({ entries: { [draftKey("/fixture", "coordinator", "send:m2")]: { status: "editing", values: {
      requestId: "m2", stage: "posted", last: "ask", at: new Date(at + 1000).toISOString(), seenProject: project,
      doc: JSON.stringify(textDocument(words)), submitted: JSON.stringify({ conversationId: "c1", text: words, attachments: [] }) } } } }));
    await settle();
    // Taken in: the device's own record of it goes, and the conversation does not say where it was sent from.
    act(() => useDraftStore.setState({ entries: {} }));
    talk([{ id: "m2", at: new Date(at + 1000).toISOString(), ask: words, attachments: [], status: "running", waiting: false, answer: null, seen: true, answeredAt: null, error: null, result: null }]);
    await settle();
    unmount();
    return !!(model.get() as { sent?: true }).sent;
  };
  expect([await sentFrom("P2"), await sentFrom("P100")]).toEqual([false, true]);
  act(() => useViewStore.getState().setProject(null));
});
