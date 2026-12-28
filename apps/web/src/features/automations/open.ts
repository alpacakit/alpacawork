import { useMemo } from "react";
import { create } from "zustand";
import { navigate } from "@/lib/history";
import { leaveSettingsFace, useViewStore } from "@/state/view-store";
import { automationPlace, automationResults, automationsHome, type AutomationsPane, type AutomationsPlace, type AutomationView } from "./place";
import { localDay } from "./results";

/** Where the automations face was last left: coming back finds it so, and so does the calendar beside a task. */
const usePlaceLeft = create<AutomationsPlace>(() => automationsHome);
useViewStore.subscribe(state => { if (state.automations && state.automations !== usePlaceLeft.getState()) usePlaceLeft.setState(state.automations, true); });

/** The calendar as it was last left, and how a move of it beside a task is kept. The filters of the face have no buttons there. */
export function useCalendarBeside(): [AutomationsPlace, (move: CalendarMove) => void] {
  const { period, day, month, scope } = usePlaceLeft();
  return [useMemo(() => ({ tab: "calendar", period, day, month, scope }), [period, day, month, scope]), keepCalendarMove];
}
export type CalendarMove = Partial<Pick<AutomationsPlace, "period" | "day" | "month" | "scope">>;
const keepCalendarMove = (move: CalendarMove) => usePlaceLeft.setState(move);
/** Leaves the calendar at `day`, where it is opened next. What the face is narrowed by, `query` too where one applies, stays, unless it leaves out what is looked for there. */
export const leaveCalendarAt = (day: string, query: string, holds: (place: AutomationsPlace, query: string) => boolean) => {
  const left = usePlaceLeft.getState(), kept = holds(left, query);
  if (!kept && query) useViewStore.getState().clearSearch();
  usePlaceLeft.setState({ ...kept ? left : automationsHome, tab: "calendar", period: undefined, month: undefined, day: day === localDay(Date.now()) ? undefined : day }, true);
};
/** Moves the calendar of the face. */
export const moveCalendar = (move: CalendarMove) => {
  const { automations, showAutomations } = useViewStore.getState();
  if (automations) showAutomations({ ...automations, ...move });
};

type OpenedRun = { id: string; run: { number: number; at: string } };
/** The runs standing open, the last opened first: what the person is reading. */
const useOpenedRuns = create<readonly OpenedRun[]>(() => []);
/** Notes a run as open; returns how it is closed. */
export const noteOpenedRun = (id: string, number: number, at: string) => {
  const opened: OpenedRun = { id, run: { number, at } };
  useOpenedRuns.setState(runs => [opened, ...runs], true);
  return () => useOpenedRuns.setState(runs => runs.filter(each => each !== opened), true);
};
/** The run of automation `id` the person is reading, or null: what they ask of the input is about its result. */
export const useOpenedResult = (id: string | null) => useOpenedRuns(runs => runs.find(each => each.id === id)?.run ?? null);

/** Automation ID requested to open directly onto its before-enable confirmation band. */
export const useFocusBeforeOn = create<string | null>(() => null);
export const clearFocusBeforeOn = () => useFocusBeforeOn.setState(null, true);

/** Opens the automations face where it was last left. */
export const openAutomations = () => useViewStore.getState().showAutomations(usePlaceLeft.getState());

/** Opens the automations list view explicitly (e.g. from the Use tab's attention summary). */
export const openAutomationsList = () => useViewStore.getState().showAutomations(automationsHome);

/** Switches tabs on the automations face. */
export const showAutomationsTab = (tab: AutomationsPane) => useViewStore.getState().showAutomations(automationPlace({ ...usePlaceLeft.getState(), tab }));

export function clearAutomationFilters() {
  const view = useViewStore.getState();
  if (!view.automations) return;
  const { tab, period, day, month } = view.automations;
  view.showAutomations({ tab, period, day, month });
  view.clearSearch();
}

/**
 * Opens one automation in the reader's window over the face shown (the home's list stays under it, as under a task),
 * on what its runs came to unless another view is named.
 */
export const openAutomation = (id: string, view: AutomationView = automationResults) => {
  useFocusBeforeOn.setState(null, true);
  useViewStore.getState().openAutomation(id, view);
};

/** Opens an automation's About pane straight onto the before-enable setup/review band. */
export const openAutomationForEnable = (id: string) => {
  openAutomation(id, { pane: "about" });
  useFocusBeforeOn.setState(id, true);
};

/** Switches to the automations face and opens one automation there in a single move. */
export const openAutomationInFace = (id: string, view?: AutomationView) => {
  leaveSettingsFace(() => navigate(() => {
    if (!useViewStore.getState().automations) useViewStore.getState().showAutomations(usePlaceLeft.getState());
    openAutomation(id, view);
  }));
};
