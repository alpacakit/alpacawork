import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { Icon, type IconName } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { reviewTab } from "./guide-definition";

/**
 * The ways a balloon draws: three stops each, a mark over its words, with arrows between. A person is a round mark and
 * an AI a square one, as in How to use's own pictures.
 */
const WAYS = {
  /** What was asked for, on its way to Awaiting review. */
  ask: ["human", "agent", "empty"],
  /** The person's answer, on its way to the result. */
  answer: ["human", "agent", "empty"],
  /** Answering itself, which goes from the detail to the input. */
  choose: ["list", "edit", "plane"],
} as const satisfies Record<string, readonly IconName[]>;
/** A way, and the stop on it the person is at now (`at`), which is filled. */
export type GuideWay = { of: keyof typeof WAYS; at: 0 | 1 | 2 };

/** The balloon's words say the same, so the picture is hidden from a screen reader. Drawn in the balloon's inverted colours. */
export function WayPicture({ of, at }: GuideWay) {
  const { t } = useTranslation("tree");
  const words = t(`guide.way.${of}`, { section: reviewTab(t) }).split("\n");
  return <div aria-hidden="true" data-guide-way={of} data-guide-way-at={at} className="grid grid-cols-[1fr_auto_1fr_auto_1fr] items-start gap-x-1 py-2 text-xs">
    {WAYS[of].map((icon, stop) => <Fragment key={stop}>
      {stop > 0 && <Icon name="arrowRight" className="mt-2 size-4 text-raised/50" />}
      <span className="flex min-w-0 flex-col items-center gap-1.5 text-center">
        <span className={cn("grid size-8 place-items-center border", icon === "human" ? "rounded-full" : "rounded-control", stop === at ? "border-raised bg-raised text-ink" : "border-raised/40 text-raised/80")}>
          <Icon name={icon} className="size-5" />
        </span>
        <span className={cn("max-w-[9em] text-balance", stop === at ? "font-semibold" : "text-raised/70")}>{words[stop]}</span>
      </span>
    </Fragment>)}
  </div>;
}
