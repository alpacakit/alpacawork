import { useEffect, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { useHomeList, useListPlace, type ListPlace } from "@/data/queries";
import type { CoverNote } from "@/features/coordinator/CoordinatorCard";
import { sectionName, TASK_SECTION_MARK, useWaitingCount } from "@/features/tree/listed-tasks";
import { SECTION_MARK } from "@/features/tree/SectionHead";
import { scrollMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { useCountsOutOfSight, type ListCount } from "./list-counts";
import { pickInboxTarget } from "./state";

const SECTION = { working: "doing", waiting: "review" } as const satisfies Record<ListCount, string>;
/** Where no task is listed there is no count to read: a project without tasks greets instead (ListPlaceholder). */
const NOTHING_LISTED: readonly ListPlace[] = ["loading", "no-projects", "welcome"];

/** How often the waiting count has grown since its heading went out of sight; back in sight, it is seen there. */
function useArrivals(waiting: number, unseen: boolean) {
  const [arrivals, setArrivals] = useState(0);
  const before = useRef(waiting);
  useEffect(() => {
    const grew = waiting > before.current;
    before.current = waiting;
    if (!unseen) setArrivals(0);
    else if (grew) setArrivals(count => count + 1);
  }, [waiting, unseen]);
  return arrivals;
}

/**
 * The list's counts among the controls of what stands over it (the open conversation): each count whose heading cannot
 * be read in the list, with that heading's own mark, and nothing while both can (list-counts.ts) or while no task is
 * listed at all. A wait that arrives meanwhile lights it. Pressed, it gives the list back: `onShow` puts the cover away
 * and the list starts from its top.
 */
export function CoveredCounts({ cover, covering, onShow, className }: {
  cover: RefObject<HTMLElement | null>;
  covering: boolean;
  onShow: () => void;
  className?: string;
}) {
  const { t } = useTranslation("ui");
  const { t: tt } = useTranslation("tree");
  const hidden = useCountsOutOfSight(cover, covering);
  const values: Record<ListCount, number> = { working: useHomeList().counts.doing, waiting: useWaitingCount() };
  const arrivals = useArrivals(values.waiting, hidden.waiting);
  const listed = !NOTHING_LISTED.includes(useListPlace());
  const shown = (["working", "waiting"] as const).filter(count => listed && hidden[count]);
  if (!shown.length) return null;
  const marks = { working: values.working > 0 ? TASK_SECTION_MARK.doing : SECTION_MARK.muted, waiting: TASK_SECTION_MARK.review };
  const label = t("inbox.showList", { counts: shown.map(count => `${sectionName(tt, SECTION[count])} ${values[count]}`).join(" · ") });
  return (
    <button
      type="button"
      data-list-counts
      data-arrived={arrivals > 0 || undefined}
      aria-label={label}
      title={label}
      onClick={() => {
        pickInboxTarget("inbox");
        onShow();
        document.querySelector("[data-inbox-list-scroll]")?.scrollTo({ top: 0, behavior: scrollMotion() });
      }}
      className={cn(className, "relative flex-none cursor-pointer items-center gap-3")}
    >
      {shown.map(count => (
        <span key={count} data-list-count={count} className="flex items-center gap-1.5">
          <i aria-hidden="true" className={cn("size-2 flex-none rounded-xs", marks[count])} />
          <span className="narrow:hidden">{sectionName(tt, SECTION[count])}</span>
          <span data-list-count-value className="tabular-nums">{values[count]}</span>
        </span>
      ))}
      {arrivals > 0 && <span key={arrivals} aria-hidden="true" data-list-counts-arrival />}
    </button>
  );
}

/** The list's counts as the open conversation's note about what it stands over (CoordinatorCard). */
export const coveredCounts: CoverNote = ({ surface, open, fold, className }) =>
  <CoveredCounts cover={surface} covering={open} onShow={fold} className={className} />;
