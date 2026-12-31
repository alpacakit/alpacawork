import { useTranslation } from "react-i18next";
import type { ChecklistVerdictVersionRef } from "@alpacawork/contract";
import { Button } from "@/components/ui/button";
import { Words } from "@/components/ui/words";
import { Icon } from "@/components/ui/icon";

export function VersionChips({
  refs,
  openVersion,
}: {
  refs: readonly ChecklistVerdictVersionRef[];
  openVersion: (ref: ChecklistVerdictVersionRef) => void;
}) {
  const { t } = useTranslation("reader");
  if (!refs.length) return null;

  const subjects = refs.filter(ref => ref.role === "subject");
  const evidences = refs.filter(ref => ref.role === "evidence");
  const renderChip = (ref: ChecklistVerdictVersionRef) => (
    <Button
      key={`${ref.role}:${ref.version}`}
      variant="outline"
      data-checklist-deliverable-ref={ref.version}
      data-checklist-deliverable-role={ref.role}
      onClick={event => {
        event.stopPropagation();
        openVersion(ref);
      }}
      size="note"
      className="gap-1 font-normal narrow:min-h-11"
    >
      <Icon name="file" className="size-3 text-muted" />
      <Words className="font-mono font-medium">{ref.version}</Words>
      {ref.name && <Words cut className="max-w-36 text-soft">{ref.name}</Words>}
    </Button>
  );

  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
      {subjects.length > 0 && (
        <span className="inline-flex flex-wrap items-center gap-1">
          <span className="text-xs text-soft">{t("deliverable.inspectedVersion")}</span>
          {subjects.map(renderChip)}
        </span>
      )}
      {evidences.length > 0 && (
        <span className="inline-flex flex-wrap items-center gap-1">
          <span className="text-xs text-soft">{t("deliverable.evidence")}</span>
          {evidences.map(renderChip)}
        </span>
      )}
    </div>
  );
}
