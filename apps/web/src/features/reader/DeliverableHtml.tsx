import { deliverableFrame, deliverablePartPath } from "@alpacawork/contract";
import { useTranslation } from "react-i18next";
import { ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { RegionSkeleton } from "@/components/ui/skeleton";
import type { DeliverablePartAddress } from "@/domain/viewer-target";
import { useDeliverableRead } from "./deliverable-data";
import { classifyDeliverablePart } from "./deliverable-view";
import { HtmlFrame } from "./files/HtmlFrame";

export function DeliverableHtml({ target }: { target: DeliverablePartAddress }) {
  const { t } = useTranslation("reader");
  const { deliverableId: id, version, part: label } = target;
  const frame = useDeliverableRead(deliverableFrame, { id, version: String(version) });
  const part = frame.data?.parts.find(item => item.label === label);

  if (frame.isError) return <ReadFailure error={frame.error} retry={() => frame.refetch()} size="region" />;
  if (frame.isPending) return <RegionSkeleton shape="text" />;
  if (classifyDeliverablePart(part) !== "html") {
    return <Message tone="empty" title={t("files.unavailable", { name: label })} />;
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <HtmlFrame url={deliverablePartPath(id, version, label)} name={label} fill />
    </div>
  );
}
