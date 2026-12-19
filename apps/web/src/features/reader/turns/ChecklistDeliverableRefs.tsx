import { createContext, useContext } from "react";
import { useTranslation } from "react-i18next";
import type { ChecklistVerdictVersionRef, TaskChecklistView } from "@alpacawork/contract";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { openInboxDeliverable } from "../../inbox/state";

export const ChecklistVerdictVersions = createContext<TaskChecklistView["verdictVersions"] | undefined>(undefined);

export function VersionChips({
  refs,
  openVersion,
  compact = false,
}: {
  refs: readonly ChecklistVerdictVersionRef[];
  openVersion?: (ref: ChecklistVerdictVersionRef) => void;
  compact?: boolean;
}) {
  const { t } = useTranslation("reader");
  if (!refs.length) return null;

  const subjects = refs.filter(ref => ref.role === "subject");
  const evidences = refs.filter(ref => ref.role === "evidence");
  const renderChip = (ref: ChecklistVerdictVersionRef, showName: boolean) => (
    <Button
      key={`${ref.role}:${ref.version}`}
      variant="outline"
      data-checklist-deliverable-ref={ref.version}
      data-checklist-deliverable-role={ref.role}
      onClick={event => {
        event.stopPropagation();
        if (openVersion) openVersion(ref);
        else openInboxDeliverable(undefined, ref.deliverable, { version: ref.number });
      }}
      className="min-h-7 gap-(--inbox-sp-1) rounded-(--inbox-r-sm) border-line bg-lit px-(--inbox-sp-2) py-0.5 text-xs font-normal text-ink hover:border-lit-line hover:bg-hover narrow:min-h-11"
    >
      <Icon name="file" className="size-3 text-muted" />
      <span className="font-mono font-medium">{ref.version}</span>
      {showName && ref.name && <span className="max-w-36 truncate text-soft">{ref.name}</span>}
    </Button>
  );

  return (
    <div className={compact ? "flex flex-wrap items-center gap-1.5 pl-6 pb-1.5" : "mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1.5"}>
      {subjects.length > 0 && (
        <span className="inline-flex flex-wrap items-center gap-(--inbox-sp-1)">
          <span className="text-xs text-soft">{t("deliverable.inspectedVersion")}</span>
          {subjects.map(ref => renderChip(ref, true))}
        </span>
      )}
      {!compact && evidences.length > 0 && (
        <span className="inline-flex flex-wrap items-center gap-(--inbox-sp-1)">
          <span className="text-xs text-soft">{t("deliverable.evidence")}</span>
          {evidences.map(ref => renderChip(ref, true))}
        </span>
      )}
    </div>
  );
}

/** Clickable inspected/evidence deliverable version chips for one checklist verdict event. */
export function ChecklistEventDeliverables({ seq, compact = false }: { seq: number; compact?: boolean }) {
  const bySeq = useContext(ChecklistVerdictVersions);
  const refs = bySeq?.[String(seq)];
  if (!refs?.length) return null;
  return <VersionChips refs={refs} compact={compact} />;
}
