import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeading } from "@/components/ui/dialog";
import { PendingRegion } from "@/components/ui/loadable";
import { SummaryGrid } from "@/components/ui/summary-grid";
import { formatLogTime } from "@/domain/time";
import { useWriteDisabled } from "@/data/queries";
import { cn } from "@/lib/utils";
import { watchCut } from "@/lib/words-cut";
import { toEvent } from "./adapt";
import { eventTemplate, useTrialPreview, useTry, writtenEvent } from "./data";
import { Fact, Fields, IntentLine, askText, fieldsText } from "./RunParts";
import type { Automation, Preview, Run, RunEvent } from "./shape";
import { reasonText, usd, whenText } from "./words";

type Edit = { source: string; value: ReturnType<typeof writtenEvent> | null };

export function TryDialog({ automation, onClose, onSettings, onTried }: {
  automation: Automation; onClose: () => void; onSettings: () => void; onTried: (run: Run) => void;
}) {
  const { t } = useTranslation("automations");
  const id = useId();
  const [event, setEvent] = useState<string | null>(null);
  const [written, setWritten] = useState<string | null>(null);
  const [edited, setEdited] = useState<Edit | null>(null);
  const { latest } = automation;
  const { facts } = latest;
  const kind = facts.when.event;
  const scheduled = kind === "schedule";
  useEffect(() => {
    if (written === null) return;
    const timer = setTimeout(() => {
      try { setEdited({ source: written, value: writtenEvent(kind, written) }); }
      catch { setEdited({ source: written, value: null }); }
    }, 450);
    return () => clearTimeout(timer);
  }, [kind, written]);
  const checked = written !== null && edited?.source === written ? edited : null;
  const choice = scheduled ? "now" : written !== null
    ? checked?.value ? { syntheticEvent: checked.value } : null
    : event ? { event } : null;
  const read = useTrialPreview(automation, choice, id);
  const go = useTry();
  const writeDisabled = useWriteDisabled();
  const shown = choice && !read.isPlaceholderData ? read.data?.preview ?? null : null;
  const declined = shown?.trigger?.run === false;
  const failed = shown?.outcome?.state === "failed";
  const missing = latest.missingDestinations?.length || facts.outside.some(destination => !destination.ready);
  const directEffects = read.data?.trial?.directEffects;
  const blocked = missing || declined || failed || directEffects;
  const asks = facts.ai.find(row => row.use === "ask");
  const cost = asks?.costHint?.perCallUsd;
  const intents = shown?.operations.filter(operation => operation.replaced) ?? [];
  const destinations = [...new Set(intents.filter(operation => operation.name === "send").flatMap(operation => operation.target ? [operation.target] : []))];
  const tasks = intents.filter(operation => operation.name === "tasks.create");
  const effects = [
    destinations.length ? t("try.willSend", { names: destinations.join(t("join")) }) : "",
    tasks.length ? t(tasks.some(operation => (operation.input as { request?: boolean } | null)?.request !== false) ? "try.willAsk" : "try.willCreate", { number: tasks.length }) : "",
    intents.some(operation => operation.name === "tasks.comment") ? t("try.willComment") : "",
    intents.some(operation => operation.name === "disable") ? t("try.willDisable") : "",
  ].filter(Boolean);
  const ready = shown?.ran && shown.outcome?.state === "done" && !blocked;
  const candidateLoading = read.isPending && !read.data;
  const waiting = !!choice && (read.isPending || read.isPlaceholderData);
  const input = checked?.value ? toEvent(checked.value) : null;

  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent data-automation-try-dialog className="max-h-[min(39rem,calc(var(--screen-height)-56px))] narrow:top-auto narrow:mb-0 narrow:max-h-[min(42rem,calc(var(--screen-height)-12px))] narrow:w-full narrow:max-w-none narrow:animate-sheet narrow:rounded-b-none">
      <DialogHeading title={t("try.title", { name: automation.name })}
        description={automation.awaitingEnable ? t("try.newVersion") : undefined} />
      <DialogBody>
        {scheduled ? <p className="m-0 text-sm">{t("try.scheduleNow")}</p> : <>
          <fieldset className="m-0 min-w-0 border-0 p-0">
            <legend className="mb-1 text-sm font-semibold">{t("try.which")}</legend>
            <p className="m-0 mb-2 text-sm text-muted">{whenText(t, facts.when, facts.limits.timezone)}</p>
            {candidateLoading ? <PendingRegion pending shape="rows" />
              : !read.data?.candidates.length && !read.error ? <p className="m-0 py-1 text-sm text-muted">{t("try.noEvent")}</p> : null}
            {read.data?.candidates.map(candidate => <TrialEvent key={candidate.ref} candidate={candidate}
              radio={id} selected={written === null && event === candidate.ref} onSelect={() => { setWritten(null); setEdited(null); setEvent(candidate.ref); }} />)}
          </fieldset>
          <Button variant="ref" data-automation-try-write className="my-1 text-sm" aria-expanded={written !== null} onClick={() => {
            setEdited(null);
            if (written === null) { setEvent(null); setWritten(eventTemplate(facts.when, read.data?.example)); }
            else setWritten(null);
          }}>{t("try.write")}</Button>
          {written !== null && <textarea data-automation-try-json aria-label={t("try.writeLabel")} value={written}
            aria-invalid={checked?.value === null} onChange={change => setWritten(change.target.value)} rows={6}
            className="w-full rounded-md border border-line bg-bg p-2 font-mono text-xs" />}
        </>}
        {asks && !directEffects && <p className="m-0 mt-1 text-xs text-muted">{cost == null ? t("try.previewAi") : t("try.previewCost", { usd: usd(cost) })}</p>}
        {checked?.value === null && <p data-automation-try-input-error role="status" className="m-0 mt-1 text-sm text-error">{t("try.badData")}</p>}
        {read.error && <p role="status" className="m-0 mt-1 text-sm text-error">{t(written !== null ? "try.badEvent" : "try.previewFailed")}</p>}
        {waiting && <PendingRegion pending shape="rows" />}
        {shown && <SummaryGrid data-automation-try-result className="my-0 mt-3 grid-cols-[6rem_minmax(0,1fr)] gap-x-4 gap-y-2 border-t border-rule pt-3 text-sm narrow:grid-cols-1 narrow:gap-y-0.5">
          {!!input?.fields?.length && <Fact name={t("runs.arrived")}><Fields fields={input.fields} kind={input.kind} /></Fact>}
          <Fact name={t("try.passes")}>{shown.trigger
            ? t(declined ? "runs.rejected" : "try.pass", { reason: shown.trigger.reason })
            : failed ? t("try.previewFailed") : t("try.noCondition")}</Fact>
          <Fact name={t("try.intent")}>{declined ? t("try.nothing") : failed
            ? <span className="text-error">{previewFailure(t, shown)}</span>
            : <>{intents.length
              ? intents.map((operation, at) => <IntentLine key={at} operation={operation} automation={automation} />)
              : shown.outcome?.summary || t("band.intentNothing")}</>}
          </Fact>
          {shown.operations.filter(operation => operation.name === "ai.ask").map((operation, at) =>
            <Fact key={at} name={t("runs.judged")}>{askText(t, operation)}</Fact>)}
        </SummaryGrid>}
      </DialogBody>
      <div className="flex-none px-6 pb-5 narrow:px-4.5 narrow:pb-4">
        <div aria-live="polite" className="min-h-5 text-sm text-muted">
          {missing ? <p data-automation-try-blocked="destination" className="m-0">{t("try.missing")}{" "}
            <Button variant="ref" className="text-sm" data-automation-try-settings onClick={onSettings}>{t("try.configure")}</Button></p>
            : declined ? <p data-automation-try-blocked="condition" className="m-0">{t("try.declined")}</p>
            : directEffects ? <p data-automation-try-blocked="program" className="m-0">{t("try.directEffects")}</p>
            : read.data?.trial?.dailyLimit && <p className="m-0">{t("try.dailyLimit", { limit: facts.limits.perDay })}</p>}
          {go.error && <p role="status" className="m-0 text-error">{t("try.startFailed")}</p>}
        </div>
        <DialogFooter className="mt-2 narrow:mt-2">
          <Button variant="outline" onClick={onClose}>{t("cancel")}</Button>
          <Button data-automation-try-do className="h-auto min-h-control-sm whitespace-normal" disabled={writeDisabled || go.isPending || !ready}
            onClick={() => shown && go.mutate({ automation: automation.id, preview: shown }, { onSuccess: onTried })}>
            {effects.length ? t("try.doWith", { effects: effects.join(t("try.effectsJoin")) }) : t("try.do")}
          </Button>
        </DialogFooter>
      </div>
    </DialogContent>
  </Dialog>;
}

function previewFailure(t: ReturnType<typeof useTranslation<"automations">>["t"], shown: Preview) {
  return reasonText(t, { reasonKind: shown.outcome?.error?.code ?? null, reasonText: null, error: shown.outcome?.error ?? null }) ?? t("try.previewFailed");
}

function TrialEvent({ candidate, radio, selected, onSelect }: {
  candidate: RunEvent & { at: string }; radio: string; selected: boolean; onSelect: () => void;
}) {
  const { t, i18n } = useTranslation("automations");
  const [expanded, setExpanded] = useState(false);
  const [titleCut, setTitleCut] = useState(false);
  const [detailsCut, setDetailsCut] = useState(false);
  const titleBox = useRef<HTMLSpanElement>(null);
  const detailsBox = useRef<HTMLSpanElement>(null);
  const fields = candidate.fields ?? [];
  const named = fields.find(([key, value]) => `${key}: ${value}` === candidate.title);
  const title = named ? fieldsText(t, candidate.kind, [named]) : candidate.title;
  const details = fields.filter(field => field !== named && field[0] !== "task" && field[1] !== title);
  useEffect(() => {
    if (expanded) return;
    const stopTitle = titleBox.current && watchCut(titleBox.current, setTitleCut);
    const stopDetails = detailsBox.current && watchCut(detailsBox.current, setDetailsCut);
    return () => { stopTitle?.(); stopDetails?.(); };
  }, [expanded, title, details.length]);
  const time = formatLogTime(candidate.at, i18n.language);
  return <div className="rounded-md focus-within:bg-row-hover">
    <label data-automation-try-event={candidate.ref}
      className="flex cursor-pointer items-start gap-2.5 rounded-md px-2.5 py-1.5 hover:bg-row-hover has-checked:bg-hover narrow:min-h-11">
      <input type="radio" name={radio} className="mt-1 accent-ink" checked={selected} onChange={onSelect} />
      <span className="min-w-0 flex-1 text-sm">
        <span className="flex items-baseline justify-between gap-2">
          {title && <span ref={titleBox} dir="auto" className={cn("min-w-0 wrap-anywhere", !expanded && "line-clamp-2")}>{title}</span>}
          <time dateTime={candidate.at} className="flex-none text-xs text-muted tabular-nums">{time}</time>
        </span>
        {!!details.length && <span ref={detailsBox} className={cn("block wrap-anywhere text-xs text-muted", !expanded && "line-clamp-2")}>{fieldsText(t, candidate.kind, details)}</span>}
      </span>
    </label>
    {(expanded || titleCut || detailsCut) && <Button variant="ref" className="ms-8 mb-1 text-xs" aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>{t(expanded ? "try.hideText" : "try.fullText")}</Button>}
  </div>;
}
