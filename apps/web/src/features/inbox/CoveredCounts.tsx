import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { useHomeList, useListPlace, type ListPlace } from "@/data/queries";
import type { CoverNote } from "@/features/coordinator/CoordinatorCard";
import { sectionName, TASK_SECTION_MARK, useWaitingCount } from "@/features/tree/listed-tasks";
import { SECTION_MARK } from "@/features/tree/SectionHead";
import { scrollMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { useCountPlace, useCountsCover, type ListCount } from "./list-counts";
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

/** How much the line says, from all of it down: the counts' names give way first, then the working count. */
const SAYS = ["names", "figures", "waiting"] as const;

/**
 * The line says as much as fits the room the control is given (SAYS; left.css hides the rest), so a figure is never
 * cut and the control never passes its room. Asked of the line as drawn, not of a width, so it holds for any column,
 * language and figures; `said` is what the line says in full. Returns the line's ref.
 */
function useWhatFits(said: string) {
  const line = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const drawn = line.current, control = drawn?.closest<HTMLElement>("[data-list-counts]"), room = control?.parentElement;
    if (!drawn || !control || !room || typeof ResizeObserver === "undefined") return;
    const ask = () => {
      for (const says of SAYS) {
        control.dataset.says = says;
        if (drawn.scrollWidth <= drawn.clientWidth) break;
      }
    };
    // The room is the control's box, whose width is not the control's own doing.
    const sized = new ResizeObserver(ask);
    sized.observe(room);
    ask();
    return () => sized.disconnect();
  }, [said]);
  return line;
}

/**
 * The list's counts among the controls of what stands over it (the open conversation): each count whose heading cannot
 * be read in the list, with that heading's own mark, and nothing while both can (list-counts.ts) or while no task is
 * listed at all. A wait that arrives meanwhile lights it. Pressed, it gives the list back: `onShow` puts the cover away
 * and the list starts from its top. On a phone, and wherever the names do not fit (useWhatFits), it is the marks and
 * the figures alone.
 */
export function CoveredCounts({ cover, covering, onShow, className }: {
  cover: RefObject<HTMLElement | null>;
  covering: boolean;
  onShow: () => void;
  className?: string;
}) {
  const { t } = useTranslation("ui");
  const { t: tt } = useTranslation("tree");
  useCountsCover(cover, covering);
  const hidden: Record<ListCount, boolean> = { working: useCountPlace("working") === "cover", waiting: useCountPlace("waiting") === "cover" };
  const values: Record<ListCount, number> = { working: useHomeList().counts.doing, waiting: useWaitingCount() };
  const arrivals = useArrivals(values.waiting, hidden.waiting);
  const listed = !NOTHING_LISTED.includes(useListPlace());
  const shown = (["working", "waiting"] as const).filter(count => listed && hidden[count]);
  const marks = { working: values.working > 0 ? TASK_SECTION_MARK.doing : SECTION_MARK.muted, waiting: TASK_SECTION_MARK.review };
  const label = t("inbox.showList", { counts: shown.map(count => `${sectionName(tt, SECTION[count])} ${values[count]}`).join(" · ") });
  const line = useWhatFits(label);
  if (!shown.length) return null;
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
      className={cn(className, "relative cursor-pointer items-center")}
    >
      <span ref={line} className="flex min-w-0 items-center gap-3 overflow-hidden whitespace-nowrap">
        {shown.map(count => (
          <span key={count} data-list-count={count} className="flex flex-none items-center gap-1.5">
            <i aria-hidden="true" className={cn("size-2 flex-none rounded-xs", marks[count])} />
            <span data-list-count-name className="narrow:hidden">{sectionName(tt, SECTION[count])}</span>
            <span data-list-count-value className="tabular-nums">{values[count]}</span>
          </span>
        ))}
      </span>
      {arrivals > 0 && <span key={arrivals} aria-hidden="true" data-list-counts-arrival />}
    </button>
  );
}

/** The list's counts as the open conversation's note about what it stands over (CoordinatorCard). */
export const coveredCounts: CoverNote = ({ surface, open, fold, className }) =>
  <CoveredCounts cover={surface} covering={open} onShow={fold} className={className} />;
