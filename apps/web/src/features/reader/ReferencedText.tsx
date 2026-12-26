import { entityReferences, parseEntityReference } from "@/domain/entity-references";
import { openTaskLink } from "@/state/bootstrap";
import { EntityReference } from "./EntityReference";
import { splitText } from "./split-text";

/** Plain words whose references (T12, K3, D4@1, A2) lead to what they name, as those in a report do. */
export function ReferencedText({ text, task }: { text: string; task: string | null }) {
  return <>{splitText(text, entityReferences, (written) => {
    const reference = parseEntityReference(written);
    return reference ? <EntityReference reference={reference} task={task} origin={location.origin} onFollow={openTaskLink} /> : written;
  })}</>;
}
