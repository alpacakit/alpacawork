import { deviceValue, jsonCodec, type DeviceValue } from "@/lib/device-storage";
import { showHome, type GuideDefinition } from "./guide-definition";
import { GUIDES } from "./guides";

/**
 * How far this browser is through a guide: started (at the moment it began, so a request sent
 * afterwards is known as this guide's first one; `intro` while what the input already held then is not the person
 * writing: a guide the person just started, until its request goes in), got as far as the person's turn (with the steps read and put away
 * since: `seen`), or over (`read` to its end, or closed by hand). `finished`: the Tasks the person pressed Done on since
 * it began. `known`: what there was before the guide's request (`kind:key`), so what it makes or changes is known.
 * Nothing stored is a browser that has never seen it.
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
const stages = new Map<string, DeviceValue<GuideStage | null>>();
/** Each guide's stage on this browser, kept apart: one goes on, or is over, under its own name. */
export function guideStage({ id, store = `alpacawork.guide.${id}` }: GuideDefinition): DeviceValue<GuideStage | null> {
  let value = stages.get(store);
  if (!value) stages.set(store, value = deviceValue<GuideStage | null>(store, jsonCodec<GuideStage | null>(check), null));
  return value;
}
/** Ends a guide for good on this browser, closed by hand (read to its end, it is stored over as `read`: advanceGuide). */
export const closeGuide = (guide: GuideDefinition) => { guideStage(guide).set({ stage: "done" }); };
/** The walkthroughs going on other than `guide`. */
const otherCourses = (guide: GuideDefinition, guides: readonly GuideDefinition[]) =>
  guides.filter(other => other !== guide && other.kind === "course" && going(guideStage(other).get()));
/**
 * Starts a guide from its first step, on the screen it is about, whatever the work and with nothing it kept here read
 * (the steps put away): nothing is put in the input until its button is pressed. Walkthroughs go on one at a time, so
 * any other going ends here, not read.
 */
export function startGuide(id: string, guides = GUIDES) {
  const guide = guides.find(each => each.id === id)!;
  if (guide.kind === "course") otherCourses(guide, guides).forEach(closeGuide);
  guideStage(guide).set({ stage: "started", at: Date.now(), seen: [], intro: true });
  showHome(guide.screen);
}
/** Takes back closing a guide by hand: it goes on from `before`, unless another walkthrough was started since. */
export function resumeGuide(guide: GuideDefinition, before: GoingStage, guides = GUIDES) {
  if (guide.kind !== "course" || !otherCourses(guide, guides).length) moveGuide(guide, { stage: "done" }, before);
}
/** A guide going on, or none (never started, or over): what decides whether anything else is read for it. */
export type GoingStage = Exclude<GuideStage, { stage: "done" }>;
export const going = (stage: GuideStage | null): GoingStage | null => stage && stage.stage !== "done" ? stage : null;
/**
 * A guide moved on from `from` to `to`: stored only while `from` is still what is stored, so a stage decided
 * on what this tab saw never overwrites what another tab stored meanwhile (closed there, say).
 */
export function moveGuide(guide: GuideDefinition, from: GuideStage | null, to: GuideStage) {
  if (JSON.stringify(guideStage(guide).get()) === JSON.stringify(from)) guideStage(guide).set(to);
}
/** A step of a guide read and put away ("Got it"): the guide goes on to the next one that holds. */
export const putAway = (guide: GuideDefinition, id: string) => {
  const stage = guideStage(guide).get();
  if (stage && stage.stage !== "done" && stage.cursor === id && !stage.seen.includes(id)) guideStage(guide).set({ ...stage, seen: [...stage.seen, id] });
};
