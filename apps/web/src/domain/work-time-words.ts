import type { TFunction } from "i18next";

/** Work time in words: whole minutes, hours and minutes past the first hour, the minutes in two digits so figures line up under each other. One wording wherever a Task's work time is said. */
export function workTimeWords(ms: number, t: TFunction<"tree">) {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  return minutes < 60 ? t("tree:status.work.minutes", { count: Math.max(1, minutes) })
    : t("tree:status.work.hours", { hours: Math.floor(minutes / 60), minutes: String(minutes % 60).padStart(2, "0") });
}
