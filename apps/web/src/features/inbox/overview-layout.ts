import { useSyncExternalStore } from "react";
import { deviceValue, jsonCodec } from "@/lib/device-storage";

/** The Overview's cards, in the order they stand until the reader moves one: what a task is most often opened for first. */
const OVERVIEW_CARDS = ["artifacts", "checklist", "automations", "family", "context", "changes", "stats", "dependencies"] as const;
export type InboxSectionKey = typeof OVERVIEW_CARDS[number];

/** How the reader arranged the Overview on this device, the same for every task. */
export type OverviewLayout = {
  /** Every card, those a task has nothing for included. */
  order: readonly InboxSectionKey[];
  /** Cards folded to their heading's line. */
  folded: readonly InboxSectionKey[];
  /** Cards the reader added (true) or removed (false). The others stand where the task has something for them. */
  shown: Readonly<Partial<Record<InboxSectionKey, boolean>>>;
};

const cardsIn = (value: unknown): InboxSectionKey[] =>
  Array.isArray(value) ? [...new Set(value)].filter((key) => OVERVIEW_CARDS.includes(key)) : [];

const choicesIn = (value: unknown): OverviewLayout["shown"] =>
  Object.fromEntries(Object.entries(value ?? {}).filter(([key, on]) => cardsIn([key]).length && typeof on === "boolean"));

export const overviewLayout = deviceValue<OverviewLayout>("alpacawork.inbox.overviewLayout", jsonCodec<OverviewLayout>((value) => {
  if (!value || typeof value !== "object") return null;
  const { order, folded, shown } = value as Record<keyof OverviewLayout, unknown>;
  // A card added since the order was saved stands after the ones it names.
  return { order: cardsIn([...cardsIn(order), ...OVERVIEW_CARDS]), folded: cardsIn(folded), shown: choicesIn(shown) };
}), { order: OVERVIEW_CARDS, folded: [], shown: {} });

/**
 * Moves a card to the place `to` among the cards in view. Those take the places they had in the whole order between
 * them, so a card this task does not show keeps its own.
 */
export function moveCard(layout: OverviewLayout, inView: readonly InboxSectionKey[], card: InboxSectionKey, to: number): OverviewLayout {
  const moved = inView.filter((key) => key !== card);
  moved.splice(to, 0, card);
  let next = 0;
  return { ...layout, order: layout.order.map((key) => inView.includes(key) ? moved[next++]! : key) };
}

export const foldCard = (layout: OverviewLayout, card: InboxSectionKey): OverviewLayout =>
  ({ ...layout, folded: layout.folded.includes(card) ? layout.folded.filter((key) => key !== card) : [...layout.folded, card] });

export const showCard = (layout: OverviewLayout, card: InboxSectionKey, on: boolean): OverviewLayout =>
  ({ ...layout, shown: { ...layout.shown, [card]: on } });

/** Only the card that folds is drawn again: the others read the same answer. */
export const useCardFolded = (card: InboxSectionKey): boolean =>
  useSyncExternalStore(overviewLayout.subscribe, () => overviewLayout.get().folded.includes(card));
