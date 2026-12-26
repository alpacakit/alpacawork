import type { CostTasksView, CostUsageView } from "./contract";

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
type SpentModel = Pick<CostUsageView["models"][number], "model" | "total" | "weeks">;
/**
 * The models that have a colour: those with the largest share in any total, week or month that the days' cost or the trend
 * per task shows, then (where fewer have a cost) those that come first in `also`; the costliest of the days come first. One
 * answer for every chart beside one another, so a colour never means two models.
 */
export function modelColors(spent: readonly SpentModel[], trend: Pick<CostTasksView["perTask"], "models" | "week" | "month">, also: readonly string[] = []): Map<string, string> {
  const largest = new Map<string, number>();
  const count = (names: readonly string[], amounts: readonly number[]) => {
    const whole = amounts.reduce((sum, amount) => sum + amount, 0);
    if (whole) names.forEach((name, at) => largest.set(name, Math.max(largest.get(name) ?? 0, amounts[at]! / whole)));
  };
  const names = spent.map(({ model }) => model);
  count(names, spent.map(({ total }) => total));
  (spent[0]?.weeks ?? []).forEach((_, week) => count(names, spent.map(({ weeks }) => weeks[week]!)));
  for (const { models } of [...trend.week, ...trend.month]) if (models) count(trend.models, models);
  const first = [...largest].filter(([, share]) => share > 0).sort((a, b) => b[1] - a[1]).map(([name]) => name);
  const chosen = new Set([...new Set([...first, ...also])].slice(0, MODEL_COLORS.length));
  return new Map([...new Set([...names, ...chosen])].filter(name => chosen.has(name)).map((name, at) => [name, MODEL_COLORS[at]!]));
}

/** The parts a whole is drawn in: each coloured model, in the colours' order, then all the others together. `of`: their places in `models`. */
export function modelParts(models: readonly string[], colours: ReadonlyMap<string, string>, others: string) {
  const parts = [...colours].flatMap(([name, color]) => { const at = models.indexOf(name); return at < 0 ? [] : [{ name, color, of: [at] }]; });
  const rest = models.flatMap((name, at) => colours.has(name) ? [] : [at]);
  return rest.length ? [...parts, { name: others, color: OTHERS_COLOR, of: rest }] : parts;
}
