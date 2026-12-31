import { calendarSettings, type AutomationsPlace, type AutomationView, type OpenAutomation } from "./place";

/** Where a list of the automations stands (their face, or a tab beside what is read), and what a press in it does there. */
export type AutomationsStand = {
  place: AutomationsPlace;
  query: string;
  /** The words are the app's search, which its keys open and close; in a tab they are the tab's own. */
  appSearch: boolean;
  /** Moves it, in one step with the words where they change too. */
  move: (place: AutomationsPlace, query?: string) => void;
  search: (query: string) => void;
  open: (id: string, view?: AutomationView) => void;
  /** What is open beside it, whose row is marked. */
  opened: OpenAutomation | null;
};

/** Lets go of what it is narrowed by, where it stands in its views and in time. */
export const clearFilters = ({ place, move }: AutomationsStand) => move({ tab: place.tab, ...calendarSettings(place) }, "");
