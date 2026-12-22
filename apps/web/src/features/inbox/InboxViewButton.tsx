import { memo } from "react";
import { useTranslation } from "react-i18next";
import { Icon, type IconName } from "@/components/ui/icon";
import { useUnreadWaitingInView } from "@/data/unread-waiting";
import { useSettingsFaceKind } from "@/features/panels/settings-face";
import { faceOf, gathering, useViewStore } from "@/state/view-store";
import { BADGE_COUNT_MAX, formatBadgeCount } from "./badge-count";
import { pickInboxTarget, type InboxNavTarget } from "./state";
import { inboxTip } from "./ui/tooltip";

/** Upper-right count badge shared by header icon buttons (inbox waiting count, automations attention). */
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
  badge = 0,
  dot = false,
  automationsAttention,
}: {
  target: InboxNavTarget;
  icon: IconName;
  label: string;
  pressed: boolean;
  badge?: number;
  dot?: boolean;
  automationsAttention?: boolean;
}) {
  const settingsOpen = useSettingsFaceKind() !== null;
  return (
    <button
      type="button"
      data-inbox-icon-button
      data-face={target}
      data-header-action={target}
      aria-pressed={pressed && !settingsOpen}
      aria-label={label}
      onClick={() => pickInboxTarget(target)}
      className="relative flex flex-none cursor-pointer items-center justify-center"
      {...inboxTip(label)}
    >
      <span data-inbox-waiting-face={target === "inbox" || undefined} className="relative flex size-full items-center justify-center">
        <Icon name={icon} className="size-(--inbox-sp-4)" />
        {dot
          ? (badge > 0 && <i data-inbox-view-dot aria-hidden="true" />)
          : <CountBadge count={badge} automationsAttention={automationsAttention} />}
      </span>
    </button>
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
  return <InboxViewButton target="inbox" icon="empty" label={label} pressed={inbox} badge={unread} dot />;
});
