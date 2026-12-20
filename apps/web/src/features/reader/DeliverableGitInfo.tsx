import { deliverableFrame } from "@alpacawork/contract";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { openInboxDeliverableDiff } from "../inbox/state";
import { useDeliverableRead } from "./deliverable-data";
import { gitReference, type StoredPart } from "./deliverable-git";

export function DeliverableGitInfo({ id, task, version, parts, base }: {
  id: string;
  task: string;
  version: number;
  parts: readonly StoredPart[];
  base?: number;
}) {
  const { t } = useTranslation("reader");
  const compared = useDeliverableRead(deliverableFrame, { id, version: String(base) }, base !== undefined);
  const fromParts = compared.data?.parts ?? [];
  const versions = [...(base === undefined ? [] : [{ version: base, parts: fromParts }]), { version, parts }];
  const links = versions.flatMap(({ version, parts }) => {
    const entries = parts.flatMap(part => {
      const reference = gitReference(part);
      return reference ? [{ version, part, reference }] : [];
    });
    const savedPullRequests = new Set(entries.flatMap(({ part, reference }) =>
      part.observedPr ? [reference.url] : []));
    return entries.filter(({ part, reference }) => part.kind !== "pr" || !savedPullRequests.has(reference.url));
  });

  return (
    <>
      {base !== undefined && compared.isError && <ReadFailure error={compared.error} retry={() => compared.refetch()} />}
      {base !== undefined && compared.isPending && <RegionSkeleton shape="text" />}
      {(["pr", "commit"] as const).map(kind => {
        const matching = links.filter(link => link.reference.kind === kind);
        return matching.length > 0 && (
          <section key={kind} className="mb-(--inbox-sp-2) flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-line pb-2">
            <h3 className="text-sm font-semibold">{t(kind === "pr" ? "deliverable.gitPr" : "deliverable.gitCommit")}</h3>
            {matching.map(({ version, part, reference }) => (
              <Button
                key={`${version}:${part.label}`}
                variant="quiet"
                data-deliverable-diff-open={kind}
                onClick={() => openInboxDeliverableDiff(task, { deliverableId: id, version, part: part.label, gitKind: kind })}
                className="min-h-8 gap-1.5"
                title={t("deliverable.gitOpen")}
              >
                <span className="font-mono">{reference.ref}</span>
                <span className="text-xs text-muted">{t("deliverable.version", { n: version })}</span>
                <Icon name="right" className="size-3 shrink-0" />
              </Button>
            ))}
          </section>
        );
      })}
    </>
  );
}
