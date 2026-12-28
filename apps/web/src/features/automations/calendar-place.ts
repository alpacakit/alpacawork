import { create } from "zustand";

/** The day read, and whose: one calendar, found as it was left wherever it is opened. No day is today, also tomorrow. */
export const useCalendarPlace = create<{ day: string | null; automation: string | null }>(() => ({ day: null, automation: null }));
export const showCalendarPlace = (patch: Partial<ReturnType<typeof useCalendarPlace.getState>>) => useCalendarPlace.setState(patch);
