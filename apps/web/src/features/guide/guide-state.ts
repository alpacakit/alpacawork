import { deviceValue, jsonCodec, type DeviceValue } from "@/lib/device-storage";
import { requestFits } from "@/features/coordinator/editor/draft";
import { askOnHome, showHome, type GuideDefinition } from "./guide-definition";
import { GUIDES } from "./guides";
import type { GuideRecord, RecordKind } from "./records";

/**
 * How far this browser is through a guide: started (at the moment it began, so a request sent
 * afterwards is known as this guide's first one; `intro` while what the input already held then is not the person
 * writing: a guide the person just started, until its request goes in), got as far as the person's turn (with the steps read and put away
 * since: `seen`), or over (read to its end, or `closed` by hand). `read`: it was read to its end once, which stays
 * however it is closed or started again. `finished`: the Tasks the person pressed Done on since it began. `known`: what
 * there was before the guide's request (`kind:key`), so what it makes or changes is known; `made`: the first of each
 * kind it did, kept so that one gone since is not taken for one never made.
 * Nothing stored is a browser that has never seen it.
 */
type Progress = { seen: readonly string[]; cursor?: string; active?: string; finished?: readonly string[]; read?: true };
export type Made = Partial<Record<RecordKind, GuideRecord>>;
export type GuideStage = ({ stage: "started"; at: number; intro?: true; known?: readonly string[]; made?: Made } & Progress)
  | ({ stage: "turn" } & Progress) | { stage: "done"; read?: true; closed?: true };

const check = (value: unknown): GuideStage | null => {
  if (typeof value !== "object" || value === null) return null;
  const { stage, at, seen, intro, known, made, finished, read, closed } = value as
    { stage?: unknown; at?: unknown; seen?: unknown; intro?: unknown; known?: unknown; made?: unknown; finished?: unknown; read?: unknown; closed?: unknown };
  const ids = (list: unknown) => Array.isArray(list) ? list.filter((id): id is string => typeof id === "string") : [];
  const put = ids(seen), done = ids(finished);
  const { cursor, active } = value as Partial<Progress>;
  const once = read === true ? { read: true as const } : {};
  const kept = { ...typeof cursor === "string" ? { cursor } : {}, ...typeof active === "string" ? { active } : {}, ...done.length ? { finished: done } : {}, ...once };
  if (stage === "started" && typeof at === "number") return { stage, at, seen: put, ...intro === true ? { intro } : {},
    ...Array.isArray(known) ? { known: ids(known) } : {}, ...typeof made === "object" && made ? { made: madeOf(made) } : {}, ...kept };
  if (stage === "turn") return { stage, seen: put, ...kept };
  return stage === "done" ? { stage, ...once, ...closed === true ? { closed: true as const } : {} } : null;
};
const madeOf = (stored: object): Made => Object.fromEntries(Object.entries(stored).filter(([, record]) => {
  const { key, id } = (record ?? {}) as Partial<GuideRecord>;
  return typeof key === "string" && typeof id === "string";
}));
const stages = new Map<string, DeviceValue<GuideStage | null>>();
/** Each guide's stage on this browser, kept apart: one goes on, or is over, under its own name. */
export function guideStage({ id }: GuideDefinition): DeviceValue<GuideStage | null> {
  const store = `alpacawork.guide.${id}` as const;
  let value = stages.get(store);
  if (!value) stages.set(store, value = deviceValue<GuideStage | null>(store, jsonCodec<GuideStage | null>(check), null));
  return value;
}
/** What a guide keeps however it is closed or started again. */
const readOnce = (stage: GuideStage | null) => stage?.read ? { read: stage.read } : {};
const closedFrom = (stage: GuideStage | null): GuideStage => ({ stage: "done", ...readOnce(stage), closed: true });
/** Ends a guide on this browser, closed by hand. */
export const closeGuide = (guide: GuideDefinition) => { const stored = guideStage(guide); stored.set(closedFrom(stored.get())); };
/** The walkthroughs going on, other than `but`. */
const goingCourses = (guides: readonly GuideDefinition[], but?: GuideDefinition) =>
  guides.filter(other => other !== but && other.kind === "course" && going(guideStage(other).get()));
/**
 * Starts a guide from its first step, on the screen it is about, whatever the work and with nothing it kept here read
 * (the steps put away; that it was once read stays): nothing is put in the input until its button is pressed. Walkthroughs go on one at a time, so
 * any other going ends here, not read.
 */
export function startGuide(id: string, guides = GUIDES) {
  const guide = guides.find(each => each.id === id)!;
  if (guide.kind === "course") goingCourses(guides, guide).forEach(closeGuide);
  guideStage(guide).set({ stage: "started", at: Date.now(), seen: [], intro: true, ...readOnce(guideStage(guide).get()) });
  showHome(guide.screen);
}
/** Takes back closing a guide by hand: it goes on from `before`, unless another walkthrough was started since. */
export function resumeGuide(guide: GuideDefinition, before: GoingStage, guides = GUIDES) {
  if (guide.kind !== "course" || !goingCourses(guides, guide).length) moveGuide(guide, closedFrom(before), before);
}
/** Asks what a screen offers apart from any walkthrough: one going on ends first. */
export function askApartFromGuides(request: string, guides = GUIDES) {
  if (!requestFits()) return;
  goingCourses(guides).forEach(closeGuide);
  askOnHome(request);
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
/** The person pressed a step's own button: what the input holds from here on is theirs to send, whatever it held before. */
export const acted = (guide: GuideDefinition) => {
  const stage = guideStage(guide).get();
  if (stage?.stage !== "started" || !stage.intro) return;
  const { intro: _, ...rest } = stage;
  guideStage(guide).set(rest);
};
/** A step of a guide read and put away ("Got it"): the guide goes on to the next one that holds. */
export const putAway = (guide: GuideDefinition, id: string) => {
  const stage = guideStage(guide).get();
  if (stage && stage.stage !== "done" && stage.cursor === id && !stage.seen.includes(id)) guideStage(guide).set({ ...stage, seen: [...stage.seen, id] });
};
