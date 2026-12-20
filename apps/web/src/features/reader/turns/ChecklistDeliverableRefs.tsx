import { useTranslation } from "react-i18next";
import type { ChecklistVerdictVersionRef } from "@alpacawork/contract";
import { Button } from "@/components/ui/button";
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
      className="min-h-7 gap-(--inbox-sp-1) rounded-(--inbox-r-sm) border-line bg-lit px-(--inbox-sp-2) py-0.5 text-xs font-normal text-ink hover:border-lit-line hover:bg-hover narrow:min-h-11"
    >
      <Icon name="file" className="size-3 text-muted" />
      <span className="font-mono font-medium">{ref.version}</span>
      {ref.name && <span className="max-w-36 truncate text-soft">{ref.name}</span>}
    </Button>
  );

  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
      {subjects.length > 0 && (
        <span className="inline-flex flex-wrap items-center gap-(--inbox-sp-1)">
          <span className="text-xs text-soft">{t("deliverable.inspectedVersion")}</span>
          {subjects.map(renderChip)}
        </span>
      )}
      {evidences.length > 0 && (
        <span className="inline-flex flex-wrap items-center gap-(--inbox-sp-1)">
          <span className="text-xs text-soft">{t("deliverable.evidence")}</span>
          {evidences.map(renderChip)}
        </span>
      )}
    </div>
  );
}
