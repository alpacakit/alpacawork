import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { deliverablePartPath } from "@alpacawork/contract";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { bringIntoRow, useScrollMore } from "@/lib/scroll-more";
import { cn } from "@/lib/utils";
import { AnnotatedImage } from "./AnnotatedMedia";
import {
  classifyDeliverablePart,
  type DeliverableSlideKey,
  type FocusComparison,
} from "./deliverable-view";
import type { StoredPart } from "./DeliverablePartView";
import { ExpandableTaskVideo } from "./TaskMedia";

type GalleryProps =
  | {
      kind: "parts";
      id: string;
      version: number;
      titlePrefix: string;
      parts: readonly StoredPart[];
      onOpenPart?: (slideKey: DeliverableSlideKey, from: HTMLElement | null) => void;
      triggerPropsFor?: (slideKey: DeliverableSlideKey) => Record<string, string | undefined> | undefined;
    }
  | {
      kind: "focus";
      id: string;
      fromVersion: number;
      toVersion: number;
      titlePrefix?: string;
      comparisons: readonly FocusComparison<StoredPart>[];
      onOpenPart?: (slideKey: DeliverableSlideKey, from: HTMLElement | null) => void;
      triggerPropsFor?: (slideKey: DeliverableSlideKey) => Record<string, string | undefined> | undefined;
    };

/**
 * Single authoritative Owner for displaying multiple deliverable images/videos (>1) without stretching the feed:
 * - Fixed-height stage box centers any aspect ratio (wide, tall, square) so the thumbnail strip never shifts vertically.
 * - Desktop mouse hover over a thumbnail previews that item in the stage box; leaving restores the pinned item.
 * - Click (desktop) or tap (touch) pins the item in place; prev/next buttons step and pin without horizontal sliding.
 * - Pressing the main displayed media opens the shared full-screen ImageSliderDialog at the active item.
 */
export function DeliverableMediaGallery(props: GalleryProps) {
  const { t } = useTranslation("reader");
  const count = props.kind === "parts" ? props.parts.length : props.comparisons.length;
  const resetKey = props.kind === "parts"
    ? `parts:${props.id}@${props.version}:${props.parts.map(p => p.label).join(",")}`
    : `focus:${props.id}@${props.fromVersion}..${props.toVersion}:${props.comparisons.map(c => c.label).join(",")}`;

  const [pinnedIndex, setPinnedIndex] = useState(0);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [strip, setStrip] = useState<HTMLDivElement | null>(null);
  const more = useScrollMore(strip);

  useEffect(() => {
    setPinnedIndex(0);
    setHoverIndex(null);
  }, [resetKey]);

  const safePinned = Math.min(pinnedIndex, Math.max(0, count - 1));
  const safeHover = hoverIndex !== null && hoverIndex >= 0 && hoverIndex < count ? hoverIndex : null;
  const activeIndex = safeHover ?? safePinned;

  useEffect(() => {
    const chosen = strip?.querySelector<HTMLElement>(`[data-gallery-thumb="${safePinned}"]`);
    if (strip && chosen) bringIntoRow(strip, chosen);
  }, [strip, safePinned]);

  if (count === 0) return null;

  const activeLabel = props.kind === "parts"
    ? props.parts[activeIndex]!.label
    : props.comparisons[activeIndex]!.label;

  const pinAt = (index: number) => {
    setPinnedIndex(Math.max(0, Math.min(count - 1, index)));
    setHoverIndex(null);
  };

  return (
    <div data-deliverable-gallery={props.kind} className="flex min-w-0 flex-col gap-(--inbox-sp-2)">
      {/* Single-line header kept at fixed height so varying label lengths never shift the stage or thumbnails. */}
      <div className="flex min-h-8 items-center gap-(--inbox-sp-2)">
        <p data-gallery-active-label="" className="m-0 min-w-0 flex-1 truncate text-xs font-semibold text-ink">
          {activeLabel}
        </p>
        <div className="-me-1.5 flex shrink-0 items-center gap-0 narrow:-me-2">
          <Button
            type="button"
            variant="quiet"
            data-gallery-prev=""
            aria-label={t("imageSlider.previousMedia")}
            disabled={safePinned <= 0}
            onClick={() => pinAt(safePinned - 1)}
            className="size-7 min-h-7 justify-center p-0 text-muted hover:text-ink disabled:opacity-35 narrow:size-9 narrow:min-h-9"
          >
            <Icon name="left" className="size-3.5" />
          </Button>
          <span
            data-gallery-counter=""
            className="min-w-10 text-center text-xs font-medium tabular-nums text-muted"
          >
            {t("imageSlider.position", { current: activeIndex + 1, total: count })}
          </span>
          <Button
            type="button"
            variant="quiet"
            data-gallery-next=""
            aria-label={t("imageSlider.nextMedia")}
            disabled={safePinned >= count - 1}
            onClick={() => pinAt(safePinned + 1)}
            className="size-7 min-h-7 justify-center p-0 text-muted hover:text-ink disabled:opacity-35 narrow:size-9 narrow:min-h-9"
          >
            <Icon name="right" className="size-3.5" />
          </Button>
        </div>
      </div>

      {/* Fixed-height stage box: guarantees 0px vertical layout shift across any mix of wide, tall, and square media. */}
      {props.kind === "parts" ? (
        <GalleryPartsStage
          id={props.id}
          version={props.version}
          titlePrefix={props.titlePrefix}
          part={props.parts[activeIndex]!}
          onOpenPart={props.onOpenPart}
          triggerPropsFor={props.triggerPropsFor}
        />
      ) : (
        <GalleryFocusStage
          id={props.id}
          fromVersion={props.fromVersion}
          toVersion={props.toVersion}
          titlePrefix={props.titlePrefix}
          comparison={props.comparisons[activeIndex]!}
          onOpenPart={props.onOpenPart}
          triggerPropsFor={props.triggerPropsFor}
        />
      )}

      {/* Horizontal thumbnail strip: hover previews on mouse, click/tap pins in place. */}
      <div
        ref={setStrip}
        role="group"
        aria-label={t("deliverable.thumbnails")}
        data-gallery-thumbs=""
        data-more={more}
        onPointerLeave={event => {
          if (event.pointerType === "mouse") setHoverIndex(null);
        }}
        className="overflow-x-auto scroll-more-x pb-0.5 [scrollbar-width:none]"
      >
        <div className="flex w-max gap-1.5 px-0.5 py-0.5">
          {(props.kind === "parts"
            ? props.parts.map((part, idx) => ({
                idx,
                key: part.label,
                label: part.label,
                src: deliverablePartPath(props.id, props.version, part.label),
                isVideo: classifyDeliverablePart(part) === "video",
              }))
            : props.comparisons.map((comp, idx) => ({
                idx,
                key: comp.label,
                label: comp.label,
                src: deliverablePartPath(props.id, props.toVersion, comp.toPart.label),
                isVideo: false,
              }))
          ).map(item => {
            const isPinned = item.idx === safePinned;
            const isPreviewing = safeHover === item.idx && !isPinned;
            return (
              <button
                key={item.key}
                type="button"
                data-gallery-thumb={item.idx}
                data-pinned={isPinned || undefined}
                data-previewing={isPreviewing || undefined}
                aria-label={item.label}
                aria-pressed={isPinned}
                title={item.label}
                onPointerEnter={event => {
                  if (event.pointerType === "mouse") setHoverIndex(item.idx);
                }}
                onClick={() => pinAt(item.idx)}
                className={cn(
                  "relative h-14 w-16 shrink-0 cursor-pointer overflow-hidden rounded-(--inbox-r-sm) border bg-(--inbox-fill) p-0.5 transition-colors duration-(--inbox-dur) ease-(--inbox-ease-out) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink narrow:h-12 narrow:w-14",
                  isPinned
                    ? "border-(--inbox-accent) ring-2 ring-(--inbox-accent)/30"
                    : isPreviewing
                      ? "border-ink/50 ring-1 ring-ink/25"
                      : "border-line hover:border-ink/40",
                )}
              >
                {item.isVideo ? (
                  <>
                    <video
                      src={item.src}
                      muted
                      preload="metadata"
                      className="pointer-events-none size-full rounded-[2px] object-contain"
                    />
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/20 text-white"
                    >
                      <Icon name="play" className="size-3.5" />
                    </span>
                  </>
                ) : (
                  <img
                    src={item.src}
                    alt=""
                    loading="lazy"
                    className="pointer-events-none size-full rounded-[2px] object-contain"
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function GalleryPartsStage({
  id,
  version,
  titlePrefix,
  part,
  onOpenPart,
  triggerPropsFor,
}: {
  id: string;
  version: number;
  titlePrefix: string;
  part: StoredPart;
  onOpenPart?: (slideKey: DeliverableSlideKey, from: HTMLElement | null) => void;
  triggerPropsFor?: (slideKey: DeliverableSlideKey) => Record<string, string | undefined> | undefined;
}) {
  const { t } = useTranslation("reader");
  const kind = classifyDeliverablePart(part);
  const slideKey = `change:${part.label}`;
  const url = deliverablePartPath(id, version, part.label);
  const mediaAlt = `${titlePrefix} · ${part.label} · ${t("deliverable.version", { n: version })}`;
  return (
    <div
      data-gallery-stage=""
      className="flex h-[22rem] w-full items-center justify-center overflow-hidden rounded-(--inbox-r-sm) bg-(--inbox-fill) narrow:h-[16rem]"
    >
      {kind === "video" ? (
        <ExpandableTaskVideo
          key={part.label}
          src={url}
          label={mediaAlt}
          className="block max-h-[20rem] max-w-full rounded-(--inbox-r-sm) object-contain narrow:max-h-[14.5rem]"
          onExpand={onOpenPart ? from => onOpenPart(slideKey, from) : undefined}
          triggerProps={triggerPropsFor?.(slideKey)}
        />
      ) : (
        <AnnotatedImage
          src={url}
          alt={mediaAlt}
          fillFrame
          maxHeightClass="max-h-[20rem] narrow:max-h-[14.5rem]"
          onOpen={onOpenPart ? from => onOpenPart(slideKey, from) : undefined}
          triggerProps={triggerPropsFor?.(slideKey)}
        />
      )}
    </div>
  );
}

function GalleryFocusStage({
  id,
  fromVersion,
  toVersion,
  titlePrefix,
  comparison,
  onOpenPart,
  triggerPropsFor,
}: {
  id: string;
  fromVersion: number;
  toVersion: number;
  titlePrefix?: string;
  comparison: FocusComparison<StoredPart>;
  onOpenPart?: (slideKey: DeliverableSlideKey, from: HTMLElement | null) => void;
  triggerPropsFor?: (slideKey: DeliverableSlideKey) => Record<string, string | undefined> | undefined;
}) {
  const { t } = useTranslation("reader");
  const titleFor = titlePrefix ? `${titlePrefix} · ${comparison.label}` : comparison.label;
  return (
    <div
      data-gallery-stage=""
      className="grid h-[20rem] w-full grid-cols-[repeat(2,minmax(0,1fr))] gap-(--inbox-sp-2) @max-[30rem]/comparison:h-[26rem] @max-[30rem]/comparison:grid-cols-1"
    >
      {([
        ["from", fromVersion, comparison.fromPart, comparison.crop],
        ["to", toVersion, comparison.toPart, null],
      ] as const).map(([side, ver, part, crop]) => {
        const slideKey = `focus:${comparison.label}:${side}`;
        const url = deliverablePartPath(id, ver, part.label);
        const mediaAlt = `${titleFor} · ${t("deliverable.version", { n: ver })}`;
        return (
          <div key={side} className="flex min-h-0 min-w-0 flex-col gap-1">
            <span className={cn("shrink-0 text-micro font-medium tabular-nums", side === "to" ? "text-ink" : "text-muted")}>
              {t("deliverable.version", { n: ver })}
            </span>
            <div className="min-h-0 flex-1 overflow-hidden rounded-(--inbox-r-sm) bg-(--inbox-fill)">
              <AnnotatedImage
                src={url}
                alt={mediaAlt}
                crop={crop}
                fillFrame
                maxHeightClass="max-h-[17rem] @max-[30rem]/comparison:max-h-[10.5rem]"
                onOpen={onOpenPart ? from => onOpenPart(slideKey, from) : undefined}
                triggerProps={triggerPropsFor?.(slideKey)}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
