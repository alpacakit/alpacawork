import { useSyncExternalStore } from "react";
import { deviceValue, jsonCodec } from "@/lib/device-storage";
import type { AutomationPart } from "@/domain/viewer-target";

/** The Overview's cards, in the order they stand until the reader moves one: what a task has made, then what runs for it, then the rest. */
const OVERVIEW_CARDS = ["artifacts", "automations", "family", "checklist", "context", "changes", "stats", "dependencies", "policy"] as const;
export type TaskCardKey = typeof OVERVIEW_CARDS[number];
/** A task's own card, or the card of one group of the change history. */
export type InboxSectionKey = TaskCardKey | `group-${number}`;
/** What an automation has besides its results, a card of its Overview each. They stand in one order. */
export const AUTOMATION_PARTS = ["about", "changes", "files", "code"] as const satisfies readonly AutomationPart[];
/** Every card an Overview can draw: a task's, or an automation's. */
export type OverviewCardKey = InboxSectionKey | `automation-${AutomationPart}`;

export const groupCard = (group: number) => `group-${group}` as const;
/** The group a card is of. */
export function groupOfCard(key: string): number | undefined {
  const match = /^group-([1-9]\d*)$/.exec(key);
  return match ? Number(match[1]) : undefined;
}

/** How the reader arranged the Overview on this device, the same for every task and every automation. */
export type OverviewLayout = {
  /** Every card, those a task has nothing for included. */
  order: readonly InboxSectionKey[];
  /** Cards folded to their heading's line. */
  folded: readonly OverviewCardKey[];
  /** Cards the reader added (true) or removed (false). The others stand where the task has something for them. */
  shown: Readonly<Partial<Record<InboxSectionKey, boolean>>>;
};

const cardsIn = (value: unknown): InboxSectionKey[] =>
  Array.isArray(value) ? [...new Set(value)].filter((key) => OVERVIEW_CARDS.includes(key) || typeof key === "string" && groupOfCard(key) !== undefined) : [];

const foldedIn = (value: unknown): OverviewCardKey[] =>
  [...cardsIn(value), ...AUTOMATION_PARTS.map((part) => `automation-${part}` as const).filter((key) => Array.isArray(value) && value.includes(key))];

const choicesIn = (value: unknown): OverviewLayout["shown"] =>
  Object.fromEntries(Object.entries(value ?? {}).filter(([key, on]) => cardsIn([key]).length && typeof on === "boolean"));

export const overviewLayout = deviceValue<OverviewLayout>("alpacawork.inbox.overviewLayout", jsonCodec<OverviewLayout>((value) => {
  if (!value || typeof value !== "object") return null;
  const { order, folded, shown } = value as Record<keyof OverviewLayout, unknown>;
  // A card added since the order was saved stands after the ones it names.
  return { order: cardsIn([...cardsIn(order), ...OVERVIEW_CARDS]), folded: foldedIn(folded), shown: choicesIn(shown) };
}), { order: OVERVIEW_CARDS, folded: [], shown: {} });

/** The saved order with the cards it does not name in front: a group's card stands first until it is moved. */
export const orderWith = (layout: OverviewLayout, cards: readonly InboxSectionKey[]): readonly InboxSectionKey[] =>
  [...cards.filter((key) => !layout.order.includes(key)), ...layout.order];

/**
 * Moves a card to the place `to` among the cards in view. Those take the places they had in the whole order between
 * them, so a card this task does not show keeps its own.
 */
export function moveCard(layout: OverviewLayout, inView: readonly InboxSectionKey[], card: InboxSectionKey, to: number): OverviewLayout {
  const moved = inView.filter((key) => key !== card);
  moved.splice(to, 0, card);
  let next = 0;
  return { ...layout, order: orderWith(layout, inView).map((key) => inView.includes(key) ? moved[next++]! : key) };
}

export const foldCard = (layout: OverviewLayout, card: OverviewCardKey): OverviewLayout =>
  ({ ...layout, folded: layout.folded.includes(card) ? layout.folded.filter((key) => key !== card) : [...layout.folded, card] });

export const showCard = (layout: OverviewLayout, card: InboxSectionKey, on: boolean): OverviewLayout =>
  ({ ...layout, shown: { ...layout.shown, [card]: on } });

/** Only the card that folds is drawn again: the others read the same answer. */
export const useCardFolded = (card: OverviewCardKey): boolean =>
  useSyncExternalStore(overviewLayout.subscribe, () => overviewLayout.get().folded.includes(card));
