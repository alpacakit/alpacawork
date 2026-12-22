import { useTranslation } from "react-i18next";
import { Seg } from "@/components/ui/tabs";
import type { DeliverableMode } from "@/domain/viewer-target";

const MODE_LABEL: Record<DeliverableMode, "deliverable.change" | "deliverable.whole" | "deliverable.compare"> = {
  change: "deliverable.change",
  whole: "deliverable.whole",
  compare: "deliverable.compare",
};

/**
 * Single shared mode switcher for deliverable views (change / whole / compare),
 * built on the app-wide Seg control and shared by DeliverableFrame and DeliverableStage.
 */
export function DeliverableModeToggle({
  availableModes,
  mode,
  onSelect,
}: {
  availableModes: readonly DeliverableMode[];
  mode: DeliverableMode;
  onSelect: (next: DeliverableMode) => void;
}) {
  const { t } = useTranslation("reader");
  if (availableModes.length < 2) return null;

  return (
    <div data-deliverable-modes="" className="inline-flex min-w-0 shrink-0 items-center">
      <Seg track
        label={t("deliverable.list")}
        items={availableModes.map(candidate => [candidate, t(MODE_LABEL[candidate])] as const)}
        value={mode}
        onChange={onSelect}
      />
    </div>
  );
}
