import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { DisclosureBody, InlineDisclosureMark } from "@/components/ui/disclosure";
import { PendingRegion, ReadFailure } from "@/components/ui/loadable";
import { useFirstWait, useReadLine } from "@/components/ui/read-line";
import { useRunInput } from "./home-data";

/** What was handed over, as it came: the sender's material for the task's AI to read, not an instruction. */
function RunInput({ input }: { input: ReturnType<typeof useRunInput> }) {
  const { t } = useTranslation("automations");
  return <div data-automation-input className="basis-full">
    {input.error ? <ReadFailure what={t("runs.input.failed")} error={input.error} retry={() => input.refetch()} />
      : input.isPending ? <PendingRegion pending shape="rows" />
      : input.data === null ? <p className="m-0 mt-1 text-muted">{t("runs.input.none")}</p>
      : <>
        <p className="m-0 mt-1 text-muted">{t("runs.input.note")}</p>
        <pre dir="auto" className="m-0 mt-1 max-h-80 overflow-auto rounded-control bg-hover p-3 text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">{JSON.stringify(input.data, null, 2)}</pre>
      </>}
  </div>;
}

/**
 * Where a task's instruction says what a signal handed over (`splitAutomationInputNote`): in the
 * person's words, with what came opened on a press. The AI reads the same through a command.
 */
export function HandedInput({ task, request }: { task: string; request?: string | null }) {
  const { t } = useTranslation("automations");
  const [reading, setReading] = useState(false);
  const input = useRunInput(task, request, reading), line = useReadLine(reading, useFirstWait(reading, !input.isPending));
  return <div data-handed-input className="mt-2 flex flex-wrap items-baseline gap-x-2 text-sm text-muted">
    <span>{t("runs.input.handed")}</span>
    <Button variant="ref" className="items-baseline" aria-expanded={reading} aria-busy={line.busy || undefined} onClick={() => setReading(!reading)}>
      {t(reading ? "runs.input.hide" : "runs.input.show")}<InlineDisclosureMark open={reading} busy={line.waited} /></Button>
    <DisclosureBody open={line.shown} release swap="" className="basis-full"><RunInput input={input} /></DisclosureBody>
  </div>;
}
