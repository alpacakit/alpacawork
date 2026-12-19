/** A launch filter as the screen keeps it: a model and an effort, each exact or null for all. `EFFORT_NONE`: no effort recorded. */
export type LaunchFilter = { model: string | null; effort: string | null };
export const EFFORT_NONE = "-";
/** The filter as the analysis commands take it (`model`, `effort`, `effortMissing`). */
export const filterQuery = (filter: LaunchFilter | null | undefined) => ({
  model: filter?.model ?? null,
  effort: filter?.effort && filter.effort !== EFFORT_NONE ? filter.effort : null,
  effortMissing: filter?.effort === EFFORT_NONE ? "true" : null,
});
