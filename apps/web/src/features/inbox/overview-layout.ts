import { useSyncExternalStore } from "react";
import { deviceValue, jsonCodec } from "@/lib/device-storage";

/** The Overview's cards, in the order they stand until the reader moves one: the order a task is judged in. */
const OVERVIEW_CARDS = ["checklist", "artifacts", "changes", "automations", "family", "dependencies", "stats", "context"] as const;
export type InboxSectionKey = typeof OVERVIEW_CARDS[number];

/** How the reader arranged the Overview on this device, the same for every task. */
export type OverviewLayout = {
  /** Every card, those a task has nothing for included. */
  order: readonly InboxSectionKey[];
  /** Cards folded to their heading's line. */
  folded: readonly InboxSectionKey[];
  /** Cards taken off the Overview. */
  hidden: readonly InboxSectionKey[];
};

const cardsIn = (value: unknown): InboxSectionKey[] =>
  Array.isArray(value) ? [...new Set(value)].filter((key) => OVERVIEW_CARDS.includes(key)) : [];

export const overviewLayout = deviceValue<OverviewLayout>("alpacawork.inbox.overviewLayout", jsonCodec<OverviewLayout>((value) => {
  if (!value || typeof value !== "object") return null;
  const { order, folded, hidden } = value as Record<keyof OverviewLayout, unknown>;
  // A card added since the order was saved stands after the ones it names.
  return { order: cardsIn([...cardsIn(order), ...OVERVIEW_CARDS]), folded: cardsIn(folded), hidden: cardsIn(hidden) };
}), { order: OVERVIEW_CARDS, folded: [], hidden: [] });

export const inOrder = <T extends { key: InboxSectionKey }>(cards: readonly T[], order: OverviewLayout["order"]): T[] =>
  [...cards].sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));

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

export const toggleCard = (layout: OverviewLayout, list: "folded" | "hidden", card: InboxSectionKey): OverviewLayout =>
  ({ ...layout, [list]: layout[list].includes(card) ? layout[list].filter((key) => key !== card) : [...layout[list], card] });

/** Only the card that folds is drawn again: the others read the same answer. */
export const useCardFolded = (card: InboxSectionKey): boolean =>
  useSyncExternalStore(overviewLayout.subscribe, () => overviewLayout.get().folded.includes(card));
