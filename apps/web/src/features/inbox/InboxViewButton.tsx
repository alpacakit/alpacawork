import { memo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon, type IconName } from "@/components/ui/icon";
import { HEADER_CONTROL_SIZE } from "@/features/chrome/header-layout";
import { useUnreadWaitingInView } from "@/features/inbox/use-unread-waiting";
import { useSettingsFaceKind } from "@/features/panels/settings-face";
import { faceOf, gathering, useViewStore } from "@/state/view-store";
import { BADGE_COUNT_MAX, formatBadgeCount } from "./badge-count";
import { pickInboxTarget, type InboxNavTarget } from "./state";
import { inboxTip } from "./ui/tooltip";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Upper-right count badge shared by header icon buttons (automations attention, overflow trigger). */
export function CountBadge({ count, automationsAttention }: { count: number; automationsAttention?: boolean }) {
  const text = formatBadgeCount(count);
  if (!text) return null;
  return (
    <span
      data-automations-attention={automationsAttention || undefined}
      data-inbox-view-count
      data-badge-capped={Math.floor(count) > BADGE_COUNT_MAX || undefined}
      aria-hidden="true"
      className="flex items-center justify-center tabular-nums"
    >
      {text}
    </span>
  );
}

/** One view-switch icon button for the header bar (shared by inbox, analysis, and automations). */
export function InboxViewButton({
  target,
  icon,
  label,
  pressed,
  badge,
}: {
  target: InboxNavTarget;
  icon: IconName;
  label: string;
  pressed: boolean;
  badge?: ReactNode;
}) {
  const settingsOpen = useSettingsFaceKind() !== null;
  return (
    <Button
      type="button"
      variant="quiet"
      size="icon"
      data-face={target}
      data-header-action={target}
      aria-pressed={pressed && !settingsOpen}
      aria-label={label}
      onClick={() => pickInboxTarget(target)}
      // The open view is a place, not a switch: pressing it shows no press.
      className={cn("relative aria-pressed:active:bg-tint", HEADER_CONTROL_SIZE)}
      {...inboxTip(label)}
    >
      <span className="relative flex size-full items-center justify-center">
        <Icon name={icon} className="size-4" />
        {badge}
      </span>
    </Button>
  );
}

/** Header button for the waiting inbox, shared by the desktop view group and the phone bar. */
export const InboxWaitingButton = memo(function InboxWaitingButton() {
  const { t } = useTranslation(["ui", "chrome", "tree"]);
  const inbox = useViewStore(state => faceOf(state) === "use" && state.list === "inbox" && !gathering(state));
  const unread = useUnreadWaitingInView();
  const label = unread > 0
    ? `${t("inbox.view.inbox")} · ${t("tree:home.unreadCount", { count: unread })}`
    : t("inbox.view.inbox");
  return (
    <InboxViewButton
      target="inbox"
      icon="empty"
      label={label}
      pressed={inbox}
      badge={unread > 0 ? <i data-inbox-view-dot aria-hidden="true" /> : undefined}
    />
  );
});
