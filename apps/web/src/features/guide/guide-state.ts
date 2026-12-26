import { deviceValue, jsonCodec, type DeviceValue } from "@/lib/device-storage";
import { exampleInDraft } from "@/features/coordinator/editor/draft";
import { openAutomationsList } from "@/features/automations/open";
import { TOURS, TOUR_REQUESTS, showHome, type GuideId, type GuideTour } from "./guide-definition";
import type { TFunction } from "i18next";

/**
 * How far this browser is through a screen's getting-started guide: started (at the moment it began, so a request sent
 * afterwards is known as this guide's first one; `intro` while its first step is shown again whatever the work, until
 * another step holds), got as far as the person's turn (with the steps read and put away
 * since: `seen`), or over (`read` to its end, or closed by hand). `finished`: the Tasks the person pressed Done on since
 * it began. `known`: what there was before a tour's request, so what it makes or changes is known. Nothing stored is
 * a browser that has never seen it.
 */
type Progress = { seen: readonly string[]; cursor?: string; active?: string; finished?: readonly string[] };
export type GuideStage = ({ stage: "started"; at: number; intro?: true; known?: readonly string[] } & Progress)
  | ({ stage: "turn" } & Progress) | { stage: "done"; read?: true };

const check = (value: unknown): GuideStage | null => {
  if (typeof value !== "object" || value === null) return null;
  const { stage, at, seen, intro, known, finished, read: readToEnd } = value as { stage?: unknown; at?: unknown; seen?: unknown; intro?: unknown; known?: unknown; finished?: unknown; read?: unknown };
  const ids = (list: unknown) => Array.isArray(list) ? list.filter((id): id is string => typeof id === "string") : [];
  const read = ids(seen), done = ids(finished);
  const { cursor, active } = value as Partial<Progress>;
  const kept = { ...typeof cursor === "string" ? { cursor } : {}, ...typeof active === "string" ? { active } : {}, ...done.length ? { finished: done } : {} };
  if (stage === "started" && typeof at === "number") return { stage, at, seen: read, ...intro === true ? { intro } : {},
    ...Array.isArray(known) ? { known: ids(known) } : {}, ...kept };
  if (stage === "turn") return { stage, seen: read, ...kept };
  return stage === "done" ? { stage, ...readToEnd === true ? { read: readToEnd } : {} } : null;
};
/** Each guide's stage on this browser, kept apart: one goes on, or is over, whatever the others do. */
const stored = (key: `alpacawork.${string}`) => deviceValue<GuideStage | null>(key, jsonCodec<GuideStage | null>(check), null);
export const guideStages: Record<GuideId, DeviceValue<GuideStage | null>> = {
  computer: stored("alpacawork.guide"),
  phone: stored("alpacawork.guide.phone"),
  ...Object.fromEntries(TOURS.map(tour => [tour, stored(`alpacawork.guide.${tour}`)])) as Record<GuideTour, DeviceValue<GuideStage | null>>,
};
/** Ends a guide for good on this browser, closed by hand (read to its end, it is stored over as `read`: advanceGuide). */
export const closeGuide = (guide: GuideId) => { guideStages[guide].set({ stage: "done" }); };
/**
 * How to use's Try for the first request: the computer's guide starts over from its first step, whatever the work, with
 * nothing it keeps on this browser read (the steps put away).
 */
export const restartGuide = () => {
  for (const tour of TOURS) if (going(guideStages[tour].get())) closeGuide(tour);
  guideStages.computer.set({ stage: "started", at: Date.now(), seen: [], intro: true });
  // So its first step is seen beside the input.
  showHome();
};
/** Shows the page's own screen with `request` put in its input. */
export function askOnHome(request: string) {
  showHome();
  requestAnimationFrame(() => exampleInDraft(request));
}

/**
 * Starts a feature's tour from its first step, on the screen it is about, with its request put in the input. One tour
 * goes on at a time, and stands before the screen's own guide, which keeps its place.
 */
export function startTour(tour: GuideTour, t: TFunction) {
  for (const other of TOURS) if (other !== tour && going(guideStages[other].get())) closeGuide(other);
  guideStages[tour].set({ stage: "started", at: Date.now(), seen: [] });
  askOnHome(TOUR_REQUESTS[tour](t));
  if (tour === "automation") openAutomationsList();
}
/** A guide going on, or none (never started, or over): what decides whether anything else is read for it. */
export type GoingStage = Exclude<GuideStage, { stage: "done" }>;
export const going = (stage: GuideStage | null): GoingStage | null => stage && stage.stage !== "done" ? stage : null;
/**
 * A screen's guide moved on from `from` to `to`: stored only while `from` is still what is stored, so a stage decided
 * on what this tab saw never overwrites what another tab stored meanwhile (closed there, say).
 */
export function moveGuide(guide: GuideId, from: GuideStage | null, to: GuideStage) {
  if (JSON.stringify(guideStages[guide].get()) === JSON.stringify(from)) guideStages[guide].set(to);
}
/** A step of a guide read and put away ("Got it"): the guide goes on to the next one that holds. */
export const putAway = (guide: GuideId, id: string) => {
  const stage = guideStages[guide].get();
  if (stage && stage.stage !== "done" && stage.cursor === id && !stage.seen.includes(id)) guideStages[guide].set({ ...stage, seen: [...stage.seen, id] });
};
