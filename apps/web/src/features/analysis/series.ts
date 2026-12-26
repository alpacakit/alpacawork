/** A launch filter as the screen keeps it: a model and an effort, each exact or null for all. `EFFORT_NONE`: no effort recorded. */
export type LaunchFilter = { model: string | null; effort: string | null };
export const EFFORT_NONE = "-";
/** The filter as the analysis commands take it (`model`, `effort`, `effortMissing`). */
export const filterQuery = (filter: LaunchFilter | null | undefined) => ({
  model: filter?.model ?? null,
  effort: filter?.effort && filter.effort !== EFFORT_NONE ? filter.effort : null,
  effortMissing: filter?.effort === EFFORT_NONE ? "true" : null,
});

/** The colours models are told apart by, and the grey of all the others together. */
export const MODEL_COLORS = ["bg-series-1", "bg-series-2", "bg-series-3", "bg-series-4", "bg-series-5", "bg-series-6"] as const, OTHERS_COLOR = "bg-series-other";
/**
 * The models that have a colour in these days: the costliest, then (where fewer have a cost) those that come first in
 * `also`. One rule for every chart of the same days, so a model keeps its colour from one to the next.
 */
export const modelColors = (costliest: readonly { model: string }[], also: readonly string[] = []) =>
  new Map([...new Set([...costliest.map(({ model }) => model), ...also])].slice(0, MODEL_COLORS.length).map((model, at) => [model, MODEL_COLORS[at]!]));

/** Colours for a chart that also reaches days outside the period: its own first models, each in the colour `period` gives it, the rest in the ones left over. */
export function reachingColors(first: readonly string[], period: ReadonlyMap<string, string>): Map<string, string> {
  const shown = first.slice(0, MODEL_COLORS.length), free = MODEL_COLORS.filter(color => !shown.some(model => period.get(model) === color));
  return new Map(shown.map(model => [model, period.get(model) ?? free.shift()!]));
}

/** The parts a whole is drawn in: each coloured model, in the colours' order, then all the others together. `of`: their places in `models`. */
export function modelParts(models: readonly string[], colours: ReadonlyMap<string, string>, others: string) {
  const parts = [...colours].flatMap(([name, color]) => { const at = models.indexOf(name); return at < 0 ? [] : [{ name, color, of: [at] }]; });
  const rest = models.flatMap((name, at) => colours.has(name) ? [] : [at]);
  return rest.length ? [...parts, { name: others, color: OTHERS_COLOR, of: rest }] : parts;
}
