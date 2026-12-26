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
 * The models that have a colour: those with the largest share in the days' total or in a week that their cost or the trend
 * per task shows, then, while a colour is left, those of its months, then those first in `also` (which have no cost). The
 * costliest of the days come first, and `also` never moves a colour. One answer for every chart beside one another, so a
 * colour never means two models.
 */
export function modelColors(spent: readonly SpentModel[], trend: Pick<CostTasksView["perTask"], "models" | "week" | "month">, also: readonly string[] = []): Map<string, string> {
  const names = spent.map(({ model }) => model);
  const ofTrend = (points: typeof trend.week) => points.map(({ models }) => ({ names: trend.models, amounts: models ?? [] }));
  const first = byLargestShare([{ names, amounts: spent.map(({ total }) => total.cost) },
    ...(spent[0]?.weeks ?? []).map((_, week) => ({ names, amounts: spent.map(({ weeks }) => weeks[week]!) })), ...ofTrend(trend.week)]);
  const costly = [...new Set([...first, ...byLargestShare(ofTrend(trend.month))])].slice(0, MODEL_COLORS.length);
  const ordered = [...names.filter(name => costly.includes(name)), ...costly.filter(name => !names.includes(name)), ...also];
  return new Map([...new Set(ordered)].slice(0, MODEL_COLORS.length).map((name, at) => [name, MODEL_COLORS[at]!]));
}

/** The models of these wholes, each by the largest share it takes of any one; those that take none are left out. */
function byLargestShare(wholes: readonly { names: readonly string[]; amounts: readonly number[] }[]): string[] {
  const largest = new Map<string, number>();
  for (const { names, amounts } of wholes) {
    const whole = amounts.reduce((sum, amount) => sum + amount, 0);
    amounts.forEach((amount, at) => { if (amount) largest.set(names[at]!, Math.max(largest.get(names[at]!) ?? 0, amount / whole)); });
  }
  return [...largest].sort((a, b) => b[1] - a[1]).map(([name]) => name);
}

/** The parts a whole is drawn in: each coloured model, in the colours' order, then all the others together. `of`: their places in `models`. */
export function modelParts(models: readonly string[], colours: ReadonlyMap<string, string>, others: string) {
  const parts = [...colours].flatMap(([name, color]) => { const at = models.indexOf(name); return at < 0 ? [] : [{ name, color, of: [at] }]; });
  const rest = models.flatMap((name, at) => colours.has(name) ? [] : [at]);
  return rest.length ? [...parts, { name: others, color: OTHERS_COLOR, of: rest }] : parts;
}
