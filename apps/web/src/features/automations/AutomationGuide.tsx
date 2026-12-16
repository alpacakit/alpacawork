import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Sentences } from "@/components/ui/sentences";
import { useWriteDisabled } from "@/data/queries";
import { exampleInDraft } from "@/features/coordinator/editor/draft";
import {
  BALLOON_PRIMARY,
  BALLOON_SECONDARY,
  BalloonSurface,
  GuideRing,
  boxOf,
  bringIn,
  keepRoom,
  movesOf,
  outOfPane,
  placeBalloon,
  samePlaced,
  seenBoxOf,
  shownPart,
  shownParts,
  type Placed,
} from "@/features/guide/balloon-frame";
import { PARTS, type GuideAlign, type GuideSide } from "@/features/guide/guide-definition";
import { cn } from "@/lib/utils";
import { useDialogStore } from "@/state/dialog-store";
import { AUTOMATION_DOCS_ENTRY, AUTOMATION_DOCS_TUTORIAL, automationDocUrl, isJapaneseLocale } from "./docs";

type AutomationGuideStep = {
  id: "create" | "examples" | "filters" | "control" | "safeStart";
  selector: string;
  clear?: readonly string[];
  side: GuideSide;
  align?: GuideAlign;
  docPage: typeof AUTOMATION_DOCS_ENTRY | typeof AUTOMATION_DOCS_TUTORIAL;
  docLabelKey: "docs.overview" | "docs.tutorial";
  tryExample?: boolean;
};

/**
 * Opt-in 3-step onboarding walkthrough for the Automations view.
 * Never auto-starts: only mounts when the user clicks "Start guide" from the empty view or the top-bar help menu.
 * Shares the balloon layout, ring animation, and visual grammar with the main task guide (features/guide/balloon-frame).
 */
export function AutomationGuide({ hasExamples, hasRows, onClose }: { hasExamples: boolean; hasRows: boolean; onClose: () => void }) {
  const { t, i18n } = useTranslation("automations");
  const writeDisabled = useWriteDisabled();
  const dialog = useDialogStore((state) => state.dialog);
  const steps = useMemo<readonly AutomationGuideStep[]>(() => [
    {
      id: "create",
      selector: PARTS.input,
      clear: [PARTS.foot, PARTS.overInput, PARTS.panel],
      side: "top",
      align: "end",
      docPage: AUTOMATION_DOCS_ENTRY,
      docLabelKey: "docs.overview",
      tryExample: !writeDisabled,
    },
    hasExamples
      ? {
          id: "examples",
          selector: "[data-automation-examples]",
          clear: [PARTS.foot, PARTS.overInput],
          side: "top",
          docPage: AUTOMATION_DOCS_ENTRY,
          docLabelKey: "docs.overview",
        }
      : {
          id: "filters",
          selector: "[data-automation-filters]",
          clear: [PARTS.foot, PARTS.overInput],
          side: "bottom",
          docPage: AUTOMATION_DOCS_ENTRY,
          docLabelKey: "docs.overview",
        },
    hasRows
      ? {
          id: "control",
          selector: "[data-automation-row]",
          clear: [PARTS.foot, PARTS.overInput],
          side: "bottom",
          docPage: AUTOMATION_DOCS_TUTORIAL,
          docLabelKey: "docs.tutorial",
        }
      : {
          id: "safeStart",
          selector: "[data-automation-empty]",
          clear: [PARTS.foot, PARTS.overInput],
          side: "top",
          docPage: AUTOMATION_DOCS_TUTORIAL,
          docLabelKey: "docs.tutorial",
        },
  ], [hasExamples, hasRows, writeDisabled]);

  const [index, setIndex] = useState(0);
  const step = steps[Math.min(index, steps.length - 1)]!;
  const isLast = index >= steps.length - 1;
  const balloon = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<(Placed & { step: string }) | null>(null);
  const placed = placement && placement.step === step.id ? placement : null;
  const blockedByDialog = !!dialog && dialog.kind !== "input";

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    addEventListener("keydown", onKeyDown);
    return () => removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  useLayoutEffect(() => {
    if (blockedByDialog) { setPlacement(null); return; }
    let last: Placed | null | undefined;
    let settled = false;
    let roomed: HTMLElement | null = null;
    let over = false;
    const update = () => {
      if (over) return;
      let target = shownPart(step.selector);
      const moves = target ? movesOf(target) : [];
      if (moves.length) { void Promise.allSettled(moves.map(each => each.finished)).then(update); return; }
      if (!settled) {
        const away = outOfPane(step.selector);
        if (away) { bringIn(away); target = shownPart(step.selector); }
        settled = !!away || !!target;
      }
      const own = balloon.current?.getBoundingClientRect();
      const clear = target ? (step.clear ?? []).flatMap(selector => {
        const holder = target.closest(selector);
        return (holder ? [holder] : shownParts(selector)).map(boxOf);
      }) : [];
      const seen = target ? seenBoxOf(target) : null;
      const next = seen && own
        ? { ...placeBalloon(seen, { width: own.width, height: own.height }, { width: innerWidth, height: innerHeight }, step.side, step.align, clear), target: seen }
        : null;
      if (!samePlaced(last, next)) {
        last = next;
        setPlacement(next && { ...next, step: step.id });
      }
      roomed = keepRoom(roomed, next && own ? own : null);
    };
    update();
    const timer = setInterval(update, 250);
    addEventListener("resize", update);
    addEventListener("scroll", update, true);
    document.addEventListener("visibilitychange", update);
    return () => {
      over = true;
      clearInterval(timer);
      removeEventListener("resize", update);
      removeEventListener("scroll", update, true);
      document.removeEventListener("visibilitychange", update);
      keepRoom(roomed, null);
    };
  }, [blockedByDialog, step.id, step.selector, step.side, step.align]);

  if (blockedByDialog) return null;

  const japanese = isJapaneseLocale(i18n.language);
  const docLabel = japanese ? t(step.docLabelKey) : t("docs.japaneseLabel", { label: t(step.docLabelKey) });

  return createPortal(<>
    <GuideRing target={placed?.target ?? null} />
    <div ref={balloon} data-guide-balloon={`automation-${step.id}`} data-automation-guide-balloon={step.id} data-guide-side={placed?.side}
      className={cn("pointer-events-none fixed z-(--layer-guide) w-[min(24rem,calc(100vw-16px))]", !placed && "bottom-4 left-1/2 -translate-x-1/2")}
      style={placed ? { left: placed.x, top: placed.y } : undefined}>
      <BalloonSurface placed={placed} className="py-2.5 pr-2 pl-3.5">
        <div className="flex items-center justify-between gap-2">
          <span data-automation-guide-progress className="text-xs font-medium text-bg/65 tabular-nums">
            {t("guide.progress", { current: index + 1, total: steps.length })}
          </span>
          <Button variant="quiet" size="icon" data-automation-guide-close aria-label={t("guide.close")} title={t("guide.close")}
            className="pointer-events-auto size-7 flex-none text-bg/60 hover:bg-bg/15 hover:text-bg"
            onClick={onClose}>
            <Icon name="close" className="size-3.5" />
          </Button>
        </div>
        <p className="m-0 mt-0.5 pr-1 text-sm [&>span]:py-0.5 [&>span[data-bold]:first-child]:mb-1">
          <Sentences words={t(`guide.steps.${step.id}`)} />
        </p>
        <div className="mt-2.5 flex flex-wrap items-center gap-2 pr-1">
          <a href={automationDocUrl(step.docPage)} target="_blank" rel="noreferrer" data-automation-guide-doc
            className="pointer-events-auto inline-flex items-center text-xs text-bg/75 underline underline-offset-2 hover:text-bg">
            <span>{docLabel}</span>
          </a>
          <div className="ms-auto flex flex-wrap items-center justify-end gap-1.5">
            {index > 0 && <Button variant="outline" data-automation-guide-back className={BALLOON_SECONDARY}
              onClick={() => setIndex(current => Math.max(0, current - 1))}>{t("guide.back")}</Button>}
            {step.tryExample && <Button variant="outline" data-automation-guide-example className={BALLOON_SECONDARY}
              onClick={() => exampleInDraft(t("empty.examples.schedule"))}>{t("guide.tryExample")}</Button>}
            <Button data-automation-guide-next className={BALLOON_PRIMARY}
              onClick={() => { if (isLast) onClose(); else setIndex(current => current + 1); }}>
              {t(isLast ? "guide.done" : "guide.next")}
            </Button>
          </div>
        </div>
      </BalloonSurface>
    </div>
  </>, document.body);
}
