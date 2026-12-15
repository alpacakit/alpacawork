import { memo } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { useWaitingCount } from "@/features/tree/listed-tasks";
import { faceOf, useViewStore } from "@/state/view-store";
import { formatBadgeCount } from "./badge-count";
import { pickInboxTarget } from "./state";
import { inboxTip } from "./ui/tooltip";

/** Upper-right count badge shared by header icon buttons (inbox waiting count, automations attention). */
export function CountBadge({ count, automationsAttention }: { count: number; automationsAttention?: boolean }) {
  const text = formatBadgeCount(count);
  if (!text) return null;
  return (
    <span
      data-automations-attention={automationsAttention || undefined}
      data-inbox-view-count
      data-badge-capped={text.endsWith("+") || undefined}
      aria-hidden="true"
      className="flex items-center justify-center tabular-nums"
    >
      {text}
    </span>
  );
}

/** Header button for the waiting inbox, shared by the desktop view group and the phone bar. */
export const InboxWaitingButton = memo(function InboxWaitingButton() {
  const { t } = useTranslation(["ui", "chrome"]);
  const face = useViewStore(faceOf);
  const waiting = useWaitingCount();
  const label = `${t("inbox.view.inbox")} · ${t("documentTitle.waiting", { ns: "chrome", count: waiting })}`;
  return (
    <button
      type="button"
      data-inbox-icon-button
      data-face="inbox"
      aria-pressed={face === "use"}
      aria-label={label}
      onClick={() => pickInboxTarget("inbox")}
      className="relative flex flex-none cursor-pointer items-center justify-center"
      {...inboxTip(label)}
    >
      <span data-inbox-waiting-face className="relative flex size-full items-center justify-center">
        <Icon name="empty" className="size-(--inbox-sp-4)" />
        <CountBadge count={waiting} />
      </span>
    </button>
  );
});
