import { memo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { NewDot } from "@/components/ui/new-mark";
import { Seg } from "@/components/ui/tabs";
import { AutomationListTools, AutomationListToolsRoom, type Order } from "@/features/automations/AutomationList";
import { useGivenUp } from "@/lib/line-room";
import { cn } from "@/lib/utils";
import type { TaskList } from "@/state/view-store";

/**
 * The tabs over the list, and what acts on the list of automations. They share one row while all of it stands whole;
 * otherwise the tabs fill the row and the tools take the next one. What changes while the list is in use (the list open,
 * the order chosen, a mark, a count of two digits) never decides between the two: its room is kept.
 */
export const ListModeBar = memo(function ListModeBar({ mode, onChange, waiting, unread, order, sortable }: {
  mode: TaskList; onChange: (mode: TaskList) => void; waiting: number;
  /** An automation has a result not read yet. */
  unread: boolean; order: Order; sortable: boolean;
}) {
  const { t } = useTranslation(["ui", "automations"]);
  const row = useRef<HTMLDivElement>(null);
  const names = { inbox: t("inbox.reviewHeading"), automations: t("inbox.view.automations"), other: t("inbox.otherHeading") };
  const said = JSON.stringify([names, waiting, unread, t(`automations:list.order.${order}`)]);
  // The sort's label goes first, then the shared row, then the label again in the tools' own row.
  const given = useGivenUp(row, 3, said), shared = given < 2, short = given % 2 === 1;
  const tools = mode === "automations";
  return <div ref={row} data-inbox-mode-bar className={cn("@container/band flex flex-none items-center gap-x-2 gap-y-3", !shared && "flex-wrap", tools && !shared ? "mb-2" : "mb-3")}>
    <Seg
      place
      hug={shared}
      iconBand={{
        inbox: <Icon name="empty" />,
        automations: <Icon name="automation" />,
        other: <Icon name="list" />,
      }}
      label={t("inbox.view.inbox")}
      value={mode}
      onChange={onChange}
      items={[
        ["inbox", names.inbox, waiting],
        ["automations", names.automations, unread ? <NewDot role="img" title={t("automations:results.unreadMark")} aria-label={t("automations:results.unreadMark")} /> : undefined],
        ["other", names.other],
      ]}
    />
    {shared ? <div className="ms-auto grid min-w-0 grid-cols-[minmax(0,1fr)] pe-1">
      <AutomationListTools order={order} sortable={sortable} beside short={short}
        className={cn("justify-self-end [grid-area:1/1] max-w-full", tools ? "animate-read-appearance" : "invisible")} />
      <div className="flex min-w-0 items-center justify-end [grid-area:1/1]">
        {!unread && <span className="w-3 flex-none" />}
        {waiting < 10 && <span aria-hidden className="invisible flex-none text-xs tabular-nums">0</span>}
        <AutomationListToolsRoom />
      </div>
    </div> : tools && <AutomationListTools order={order} sortable={sortable} beside={false} short={short} className="w-full animate-read-appearance px-pane" />}
  </div>;
});
