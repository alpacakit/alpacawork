import { memo } from "react";
import { useTranslation } from "react-i18next";
import { useAddressedDeskTab } from "@/features/inbox/desk-tabs";
import { openViewBeside } from "@/features/inbox/state";
import { ChangeHistoryTimeline } from "./ChangeHistoryTimeline";
import { updateChangeHistory } from "./open";
import type { ChangeHistoryPlace } from "./place";

/** Drawn again when its place moves, not each time the desk around it is laid out. */
export const ChangeHistoryFace = memo(function ChangeHistoryFace({ place }: { place: ChangeHistoryPlace }) {
  const { t } = useTranslation("changes");
  const current = useAddressedDeskTab("changes") === "changes";
  return (
    <section
      data-change-history-face
      aria-label={t("title")}
      className="pane-read flex min-h-0 flex-1 flex-col bg-surface text-ink"
    >
      <ChangeHistoryTimeline current={current} place={place} update={updateChangeHistory} onOpenView={openViewBeside} />
    </section>
  );
});
