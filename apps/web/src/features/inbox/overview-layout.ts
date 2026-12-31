import { useSyncExternalStore } from "react";
import { deviceValue, jsonCodec } from "@/lib/device-storage";

/**
 * The Overview's cards, in the order they stand until the reader moves one: what the task made and whether it passes its
 * checks, the tasks it stands among, what it is about and took, then what the whole app shares.
 */
const OVERVIEW_CARDS = ["artifacts", "checklist", "family", "dependencies", "context", "stats", "changes", "automations", "policy"] as const;
export type TaskCardKey = typeof OVERVIEW_CARDS[number];
/** A task's own card, or the card of one group of the change history. */
export type InboxSectionKey = TaskCardKey | `group-${number}`;

export const groupCard = (group: number) => `group-${group}` as const;
/** The group a card is of. */
export function groupOfCard(key: string): number | undefined {
  const match = /^group-([1-9]\d*)$/.exec(key);
  return match ? Number(match[1]) : undefined;
}

/** How the reader arranged the Overview on this device, the same for every task. */
export type OverviewLayout = {
  /** The order the reader gave the cards, those a task has nothing for included. Empty until one is moved. */
  placed: readonly InboxSectionKey[];
  /** Cards folded to their heading's line. */
  folded: readonly InboxSectionKey[];
  /** Cards the reader added (true) or removed (false). The others stand where the task has something for them. */
  shown: Readonly<Partial<Record<InboxSectionKey, boolean>>>;
};

const cardsIn = (value: unknown): InboxSectionKey[] =>
  Array.isArray(value) ? [...new Set(value)].filter((key) => OVERVIEW_CARDS.includes(key) || typeof key === "string" && groupOfCard(key) !== undefined) : [];

const choicesIn = (value: unknown): OverviewLayout["shown"] =>
  Object.fromEntries(Object.entries(value ?? {}).filter(([key, on]) => cardsIn([key]).length && typeof on === "boolean"));

export const overviewLayout = deviceValue<OverviewLayout>("alpacawork.inbox.overviewLayout", jsonCodec<OverviewLayout>((value) => {
  if (!value || typeof value !== "object") return null;
  const { placed, folded, shown } = value as Record<keyof OverviewLayout, unknown>;
  return { placed: cardsIn(placed), folded: cardsIn(folded), shown: choicesIn(shown) };
}), { placed: [], folded: [], shown: {} });

/** Every card in its order. One the reader's order does not name stands after those it does, and a group's after the changes it is a part of. */
export function orderWith(layout: OverviewLayout, cards: readonly InboxSectionKey[]): readonly InboxSectionKey[] {
  const named = cardsIn([...layout.placed, ...OVERVIEW_CARDS]), at = named.indexOf("changes") + 1;
  return [...named.slice(0, at), ...cards.filter((key) => !named.includes(key)), ...named.slice(at)];
}

/**
 * Moves a card to the place `to` among the cards in view. Those take the places they had in the whole order between
 * them, so a card this task does not show keeps its own.
 */
export function moveCard(layout: OverviewLayout, inView: readonly InboxSectionKey[], card: InboxSectionKey, to: number): OverviewLayout {
  const moved = inView.filter((key) => key !== card);
  moved.splice(to, 0, card);
  let next = 0;
  return { ...layout, placed: orderWith(layout, inView).map((key) => inView.includes(key) ? moved[next++]! : key) };
}

export const foldCard = (layout: OverviewLayout, card: InboxSectionKey): OverviewLayout =>
  ({ ...layout, folded: layout.folded.includes(card) ? layout.folded.filter((key) => key !== card) : [...layout.folded, card] });

export const showCard = (layout: OverviewLayout, card: InboxSectionKey, on: boolean): OverviewLayout =>
  ({ ...layout, shown: { ...layout.shown, [card]: on } });

/** Only the card that folds is drawn again: the others read the same answer. */
export const useCardFolded = (card: InboxSectionKey): boolean =>
  useSyncExternalStore(overviewLayout.subscribe, () => overviewLayout.get().folded.includes(card));
