import { deviceValue, jsonCodec, type DeviceValue } from "@/lib/device-storage";
import { hasCoarsePointer } from "@/lib/input-capabilities";
import { isNarrow } from "@/state/view-store";
import type { TFunction } from "i18next";
import { i18n } from "@alpacawork/i18n";
import { requestFits } from "@/features/coordinator/editor/draft";
import { advanceGuide, askingAgain, askOnHome, guideScreen, newRound, putRequest, saidOn, showHome, type GuideDefinition, type GuideFacts, type GuideStep } from "./guide-definition";
import { inAnotherPractice, inPractice, isPractised } from "./practice";
import { GUIDES } from "./guides";
import type { GuideRecord, RecordKind } from "./records";

/**
 * How far this browser is through a guide: started (at the moment it began, so a request sent
 * afterwards is known as this guide's first one; `intro` while what the input already held then is not the person
 * writing: a guide the person just started, until its request goes in), got as far as the person's turn (with the steps read and put away
 * since: `seen`), or over (read to its end). `paused`: put aside partway, by hand or for another walkthrough, to go on
 * from there later. `sent`: its request went out, so a request sent for something else while it is paused is not taken
 * for its own. `read`: it was cleared once (read to its end, with what it was for come of it), which stays however it is started again. `finished`: the Tasks the person pressed Done on since it began. `known`: what
 * there was before the guide's request (`kind:key`), so what it makes or changes is known; `made`: the first of each
 * kind it did, kept so that one gone since is not taken for one never made.
 * Nothing stored is a browser that has never seen it.
 */
type Progress = { seen: readonly string[]; cursor?: string; active?: string; finished?: readonly string[]; read?: true; sent?: true; paused?: true };
export type Made = Partial<Record<RecordKind, GuideRecord>>;
export type GuideStage = ({ stage: "started"; at: number; intro?: true; known?: readonly string[]; made?: Made } & Progress)
  | ({ stage: "turn"; at: number } & Progress) | { stage: "done"; read?: true };

const check = (value: unknown): GuideStage | null => {
  if (typeof value !== "object" || value === null) return null;
  const { stage, at, seen, intro, known, made, finished, read, sent, paused } = value as
    { stage?: unknown; at?: unknown; seen?: unknown; intro?: unknown; known?: unknown; made?: unknown; finished?: unknown; read?: unknown; sent?: unknown; paused?: unknown };
  const ids = (list: unknown) => Array.isArray(list) ? list.filter((id): id is string => typeof id === "string") : [];
  const put = ids(seen), done = ids(finished);
  const { cursor, active } = value as Partial<Progress>;
  const once = read === true ? { read: true as const } : {};
  const kept = { ...typeof cursor === "string" ? { cursor } : {}, ...typeof active === "string" ? { active } : {}, ...done.length ? { finished: done } : {}, ...once,
    ...sent === true ? { sent: true as const } : {}, ...paused === true ? { paused: true as const } : {} };
  if (stage === "started" && typeof at === "number") return { stage, at, seen: put, ...intro === true ? { intro } : {},
    ...Array.isArray(known) ? { known: ids(known) } : {}, ...typeof made === "object" && made ? { made: madeOf(made) } : {}, ...kept };
  if (stage === "turn" && typeof at === "number") return { stage, at, seen: put, ...kept };
  return stage === "done" ? { stage, ...once } : null;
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
/** The guide put aside last on this browser, by ID: where How to use, opened anew, goes on. */
export const lastPutAside = deviceValue<string>("alpacawork.guideAside", { read: raw => raw, write: id => id }, "");
/** What a guide going on is put aside as: partway, or over where only its last words were left. */
const asPutAside = (guide: GuideDefinition, stage: GoingStage): GuideStage =>
  atLastWords(guide, stage) ? { stage: "done", read: true } : { ...stage, paused: true };
/** Puts a guide aside where it is, to go on from there when it is started again. */
export const pauseGuide = (guide: GuideDefinition) => {
  const stored = guideStage(guide), stage = going(stored.get());
  if (!stage) return;
  const aside = asPutAside(guide, stage);
  stored.set(aside);
  if (aside.stage !== "done") lastPutAside.set(guide.id);
};
/** Whether the guide put aside last is still partway. */
export const leftPartway = (guides = GUIDES) => {
  const guide = guides.find(({ id }) => id === lastPutAside.get()), stage = guide && guideStage(guide).get();
  return !!stage && stage.stage !== "done" && !!stage.paused;
};
/**
 * Puts aside the walkthroughs going on, other than `but`. One whose steps are not said on this kind of screen takes no
 * one's place, and is still cleared by what comes of it (useClearElsewhere).
 */
const pauseOthers = (guides: readonly GuideDefinition[], but?: GuideDefinition) => {
  const screen = guideScreen(isNarrow(), hasCoarsePointer());
  for (const other of guides) if (other !== but && other.kind === "course" && saidOn(other, screen)) pauseGuide(other);
};
const fromStart = (stage: GuideStage | null): GoingStage =>
  ({ stage: "started", at: Date.now(), seen: [], intro: true, ...stage?.read && { read: stage.read } });
/** Where a guide begun goes on: from its step, in a new round where that one's request has not gone out. */
const goingOn = (guide: GuideDefinition, stage: GuideStage | null): GoingStage => {
  if (!stage || stage.stage === "done") return fromStart(stage);
  const { paused: _, ...rest } = stage;
  return rest.stage === "started" && !rest.sent ? newRound(askingAgain(guide, rest)) : rest;
};
/** The walkthroughs begun in a practice project and not over, those put aside included. */
const partway = () => GUIDES.filter(guide => { const stage = guideStage(guide).get(); return !!guide.practice && !!stage && stage.stage !== "done"; });
/** Whether any was begun in the practice project `id`. */
export const isPartwayIn = (id: string) => isPractised(id) && partway().length > 0;
inAnotherPractice(() => {
  for (const guide of partway()) {
    const stored = guideStage(guide), stage = stored.get();
    stored.set(going(stage) ? fromStart(stage) : { stage: "done", ...stage?.read && { read: true } });
  }
});
/**
 * Starts a guide, on the screen it is about: one put aside goes on where it was left, unless asked for `afresh`; any
 * other starts from its first step, whatever the work and with nothing it kept here read (that it was once read
 * stays). Only what it `opens` with is put in the input. Walkthroughs go on one at a time, so any other going
 * is put aside here.
 */
export function startGuide(id: string, guides = GUIDES, afresh = false) {
  const guide = guides.find(each => each.id === id)!;
  if (guide.kind === "course") pauseOthers(guides, guide);
  const stored = guideStage(guide);
  const next = afresh ? fromStart(stored.get()) : goingOn(guide, stored.get());
  stored.set(next);
  const { opens, steps } = guide, first = !next.cursor || next.cursor === steps.find(step => step.fresh)?.id;
  const begin = () => { guide.screen?.(); if (opens && first) requestAnimationFrame(() => putRequest(i18n.t as TFunction, opens, id, !!next.read)); };
  showHome(() => { if (guide.practice) inPractice(begin); else begin(); });
}
/** Takes back putting a guide aside by hand: it goes on from `before`, and any other walkthrough begun since is put aside. */
export function resumeGuide(guide: GuideDefinition, before: GoingStage, guides = GUIDES) {
  if (guide.kind === "course") pauseOthers(guides, guide);
  moveGuide(guide, asPutAside(guide, before), before);
}
/** Puts aside the walkthrough going on, and returns what takes that back, unless another was begun since; null where none was. */
export function putWalkthroughAside(guides = GUIDES) {
  const now = () => guides.flatMap(guide => { const stage = going(guideStage(guide).get()); return stage && guide.kind === "course" ? [{ guide, stage }] : []; });
  const before = now();
  if (!before.length) return null;
  pauseOthers(guides);
  return () => { if (!now().length) for (const { guide, stage } of before) resumeGuide(guide, stage, guides); };
}
/**
 * Asks what a screen offers apart from any walkthrough: one going on is put aside first. `of`: the guide whose request
 * it is, where its steps are not said on this kind of screen; it goes on from here, so that what comes of it clears it.
 */
export function askApartFromGuides(request: string, of?: GuideDefinition, guides = GUIDES) {
  if (!requestFits()) return;
  pauseOthers(guides, of);
  if (of && !going(guideStage(of).get())) guideStage(of).set(fromStart(guideStage(of).get()));
  if (of?.practice) inPractice(() => askOnHome(request)); else askOnHome(request);
}
/** A guide going on, or none (never started, put aside, or over): what decides whether anything else is read for it. */
export type GoingStage = Exclude<GuideStage, { stage: "done" }>;
export const going = (stage: GuideStage | null): GoingStage | null => stage && stage.stage !== "done" && !stage.paused ? stage : null;
/** Cleared and at its last words: over but for putting them away. */
export const atLastWords = ({ steps }: GuideDefinition, stage: GuideStage | null) =>
  !!stage && stage.stage !== "done" && !!stage.read && stage.cursor === steps.at(-1)!.id;
/**
 * A guide moved on from `from` to `to`: stored only while `from` is still what is stored, so a stage decided
 * on what this tab saw never overwrites what another tab stored meanwhile (put aside there, say).
 */
export function moveGuide(guide: GuideDefinition, from: GuideStage | null, to: GuideStage) {
  if (JSON.stringify(guideStage(guide).get()) === JSON.stringify(from)) guideStage(guide).set(to);
}
/** A step of a guide read and put away ("Got it"): the guide goes on to the next one that holds. */
export const putAway = (guide: GuideDefinition, id: string) => {
  const stage = going(guideStage(guide).get());
  if (stage && stage.cursor === id && !stage.seen.includes(id)) guideStage(guide).set({ ...stage, seen: [...stage.seen, id] });
};
/** The last step of a guide put away: it is over at once, on what the step was said by, so another can start in the same press. */
export const endGuide = (guide: GuideDefinition, { id }: GuideStep, facts: GuideFacts) =>
  guideStage(guide).set(advanceGuide(guide, { ...facts, stage: { ...facts.stage, seen: [...facts.stage.seen, id] } }).next);
