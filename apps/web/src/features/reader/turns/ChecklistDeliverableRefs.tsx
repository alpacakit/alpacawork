import { createContext, useContext, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ChecklistVerdictVersionRef, TaskChecklistView } from "@alpacawork/contract";
import { Icon } from "@/components/ui/icon";
import { FrameDialog } from "../DeliverableFrame";

export const ChecklistVerdictVersions = createContext<TaskChecklistView["verdictVersions"] | undefined>(undefined);

function VersionChips({
  refs,
  compact = false,
}: {
  refs: readonly ChecklistVerdictVersionRef[];
  compact?: boolean;
}) {
  const { t } = useTranslation("reader");
  const [opened, setOpened] = useState<ChecklistVerdictVersionRef | null>(null);
  if (!refs.length) return null;

  const subjects = refs.filter(ref => ref.role === "subject");
  const evidences = refs.filter(ref => ref.role === "evidence");
  const renderChip = (ref: ChecklistVerdictVersionRef, showName: boolean) => (
    <button
      key={`${ref.role}:${ref.version}`}
      type="button"
      data-checklist-deliverable-ref={ref.version}
      data-checklist-deliverable-role={ref.role}
      onClick={event => {
        event.stopPropagation();
        setOpened(ref);
      }}
      className="inline-flex min-h-7 items-center gap-1 rounded-sm border border-rule bg-lit px-2 py-0.5 text-xs text-ink hover:border-ink hover:bg-hover focus-visible:outline-2 focus-visible:outline-ink narrow:min-h-9"
    >
      <Icon name="file" className="size-3 text-muted" />
      <span className="font-mono font-medium">{ref.version}</span>
      {showName && ref.name && <span className="max-w-36 truncate text-soft">{ref.name}</span>}
    </button>
  );

  return (
    <>
      <div className={compact ? "flex flex-wrap items-center gap-1.5 pl-6 pb-1.5" : "mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1.5"}>
        {subjects.length > 0 && (
          <span className="inline-flex flex-wrap items-center gap-1">
            <span className="text-xs text-soft">{t("deliverable.inspectedVersion")}</span>
            {subjects.map(ref => renderChip(ref, true))}
          </span>
        )}
        {!compact && evidences.length > 0 && (
          <span className="inline-flex flex-wrap items-center gap-1">
            <span className="text-xs text-soft">{t("deliverable.evidence")}</span>
            {evidences.map(ref => renderChip(ref, true))}
          </span>
        )}
      </div>
      {opened && (
        <FrameDialog
          deliverable={opened.deliverable}
          version={opened.number}
          onClose={() => setOpened(null)}
        />
      )}
    </>
  );
}

/** Clickable inspected/evidence deliverable version chips for one checklist verdict event. */
export function ChecklistEventDeliverables({ seq, compact = false }: { seq: number; compact?: boolean }) {
  const bySeq = useContext(ChecklistVerdictVersions);
  const refs = bySeq?.[String(seq)];
  if (!refs?.length) return null;
  return <VersionChips refs={refs} compact={compact} />;
}
