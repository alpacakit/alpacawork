import { createContext } from "react";
import type { DeliverableFrameOverride } from "./deliverable-view";
import type { SliderImage } from "./ImageSlider";

/**
 * Single authoritative Owner for inline deliverable frame mode/compare overrides within a gallery scope
 * (ReportFeed for History, or standalone MarkdownBody). Frames subscribe only to their own key so toggling
 * one card never re-renders sibling rows, while gallery resolution reads the exact same state.
 */
export class DeliverableOverrideStore {
  private readonly values = new Map<string, DeliverableFrameOverride>();
  private readonly listeners = new Set<() => void>();

  get(frameKey: string): DeliverableFrameOverride | undefined {
    return this.values.get(frameKey);
  }

  set(frameKey: string, override: DeliverableFrameOverride | null): void {
    const prev = this.values.get(frameKey);
    const normalized = override && (override.mode !== undefined || override.compareWhole !== undefined) ? override : undefined;
    if (prev?.mode === normalized?.mode && prev?.compareWhole === normalized?.compareWhole) return;
    if (normalized) this.values.set(frameKey, normalized);
    else this.values.delete(frameKey);
    for (const listener of this.listeners) listener();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
}

/** Single authoritative Owner for History sub-body gallery keys shared by ReportFeed and WaitingReportActions. */
export const reportNoteKey = (reportKey: string) => `${reportKey}:note`;
export const questionChoiceKey = (reportKey: string, questionN: string | number, answer: string) => `${reportKey}:q:${questionN}:c:${answer}`;
export const questionNoteKey = (reportKey: string, questionN: string | number) => `${reportKey}:q:${questionN}:note`;

/** Single authoritative Owner for the override-store key of an embedded deliverable frame within a gallery scope. */
export const deliverableFrameKey = (mediaKey: string, occurrence: number) => `${mediaKey}:${occurrence}`;

export type MarkdownGalleryContext = {
  open: (from: HTMLElement | null, medium: string | SliderImage) => boolean;
  overrides: DeliverableOverrideStore;
};

/** One body owns opening; the feed can supply its wider gallery and URL identity. */
export const MarkdownGallery = createContext<MarkdownGalleryContext | null>(null);

/** Shared override store provided by ReportFeed so every MarkdownBody inside History uses one owner. */
export const DeliverableOverrideStoreContext = createContext<DeliverableOverrideStore | null>(null);
