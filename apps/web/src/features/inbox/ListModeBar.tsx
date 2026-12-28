import { memo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { NewDot } from "@/components/ui/new-mark";
import { Seg } from "@/components/ui/tabs";
import { AutomationListTools, type Order } from "@/features/automations/AutomationList";
import { useGivenUp } from "@/lib/line-room";
import { cn } from "@/lib/utils";
import type { TaskList } from "@/state/view-store";

/**
 * The tabs over the list, and what acts on the list of automations. They share one row while all of it stands whole;
 * otherwise the tabs fill the row and the tools take the next one. The other lists leave the tools' place empty in a
 * shared row, so the tabs are laid out alike whichever list is open.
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
  const shared = useGivenUp(row, 1, said) === 0;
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
    {(tools || shared) && <AutomationListTools order={order} sortable={sortable} beside={shared}
      className={cn(shared ? "ms-auto pe-1" : "w-full px-pane", tools ? "animate-read-appearance" : "invisible")} />}
  </div>;
});
