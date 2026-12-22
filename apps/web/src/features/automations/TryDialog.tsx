import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { automationFolderPath, automationSignalTitleKeys, type AutomationTrialCandidate } from "@alpacawork/contract/automation-program";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeading } from "@/components/ui/dialog";
import { PendingRegion } from "@/components/ui/loadable";
import { SummaryGrid } from "@/components/ui/summary-grid";
import { formatLogTime } from "@/domain/time";
import { useWriteDisabled } from "@/data/queries";
import { cn } from "@/lib/utils";
import { watchCut } from "@/lib/words-cut";
import { toEvent } from "./adapt";
import { eventTemplate, trialPreviewExpired, useTrialCandidateDetail, useTrialCandidates, useTrialPreview, useTry, writtenEvent } from "./data";
import { Fact, Fields, IntentLine, askText, fieldsText } from "./RunParts";
import type { Automation, Preview } from "./shape";
import { reasonText, usd, whenText } from "./words";

type Edit = { source: string; value: ReturnType<typeof writtenEvent> | null };

export function TryDialog({ automation, onClose, onSettings, onTried }: {
  automation: Automation; onClose: () => void; onSettings: () => void; onTried: () => void;
}) {
  const { t } = useTranslation("automations");
  const id = useId();
  const [session] = useState(() => ({ id: crypto.randomUUID(), at: new Date().toISOString() }));
  const [event, setEvent] = useState<string | null>(null);
  const [written, setWritten] = useState<string | null>(null);
  const [edited, setEdited] = useState<Edit | null>(null);
  const [expiredHashes, setExpiredHashes] = useState<ReadonlySet<string>>(() => new Set());
  const { latest } = automation;
  const { facts } = latest;
  const kind = facts.when.event;
  const scheduled = kind === "schedule";
  useEffect(() => {
    if (written === null) return;
    const timer = setTimeout(() => {
      try { setEdited({ source: written, value: writtenEvent(kind, written, session.at) }); }
      catch { setEdited({ source: written, value: null }); }
    }, 450);
    return () => clearTimeout(timer);
  }, [kind, written, session.at]);
  const candidates = useTrialCandidates(automation, session.id);
  const checked = written !== null && edited?.source === written ? edited : null;
  const choice = scheduled ? "now" : written !== null
    ? checked?.value ? { syntheticEvent: checked.value } : null
    : event ? { event } : null;
  const read = useTrialPreview(automation, candidates.data?.trial.directEffects ? null : choice, session.id);
  const go = useTry(automation, hash => setExpiredHashes(hashes => new Set(hashes).add(hash)));
  const writeDisabled = useWriteDisabled();
  const preview = choice ? read.data?.preview : null;
  const expired = !!preview && expiredHashes.has(preview.hash);
  const shown = !expired && !read.error ? preview ?? null : null;
  const declined = shown?.condition?.run === false;
  const failed = shown?.outcome.state === "failed";
  const missing = latest.missingDestinations?.length || facts.outside.some(destination => !destination.ready);
  const directEffects = read.data?.trial.directEffects ?? candidates.data?.trial.directEffects;
  const blocked = missing || declined || failed || directEffects;
  const agentRow = facts.ai.find(row => row.use === "agent");
  const cost = agentRow?.costHint?.perCallUsd;
  const intents = shown?.intents ?? [];
  const succeeded = intents.filter(operation => !operation.failed);
  const destinations = [...new Set(succeeded.filter(operation => operation.name === "destinations.send").flatMap(operation => operation.target ? [operation.target] : []))];
  const createdTasks = succeeded.filter(operation => operation.name === "tasks.create" || operation.name === "tasks.createAndRequest");
  const createdWithRequest = createdTasks.some(operation => operation.name === "tasks.createAndRequest")
    || succeeded.some(operation => operation.name === "tasks.request" && operation.target === null);
  const existingTaskRequests = [...new Set(succeeded.filter(operation => operation.name === "tasks.request" && operation.target !== null).map(operation => operation.target!))];
  const stoppedExisting = new Set(succeeded.filter(operation => operation.name === "tasks.stop" && operation.target !== null).map(operation => operation.target!));
  const stoppedCount = stoppedExisting.size + succeeded.filter(operation => operation.name === "tasks.stop" && operation.target === null).length;
  const effects = [
    destinations.length ? t("try.willSend", { names: destinations.join(t("join")) }) : "",
    createdTasks.length ? t(createdWithRequest ? "try.willAsk" : "try.willCreate", { number: createdTasks.length }) : "",
    existingTaskRequests.length ? t("try.willRequest", { number: existingTaskRequests.length }) : "",
    stoppedCount ? t("try.willStop", { number: stoppedCount }) : "",
    succeeded.some(operation => operation.name === "tasks.comment") ? t("try.willComment") : "",
    succeeded.some(operation => operation.name === "folder.put" || operation.name === "folder.edit")
      ? t("try.willWriteFolder", { path: automationFolderPath(automation.id) }) : "",
    succeeded.some(operation => operation.name === "automation.disable") ? t("try.willDisable") : "",
  ].filter(Boolean);
  const ready = shown?.ran && shown.outcome.state === "done" && !blocked;
  const candidateLoading = candidates.isPending && candidates.isFetching;
  const waiting = !!choice && read.isFetching;
  const input = checked?.value ? toEvent(checked.value) : null;
  const shared = sharedFields(candidates.data?.candidates ?? []);

  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent data-automation-try-dialog className="max-h-[min(39rem,calc(var(--screen-height)-56px))] narrow:top-auto narrow:mb-0 narrow:max-h-[min(42rem,calc(var(--screen-height)-12px))] narrow:w-full narrow:max-w-none narrow:animate-sheet narrow:rounded-b-none">
      <DialogHeading title={t("try.open")} description={automation.name} />
      <DialogBody className="mb-0 flex flex-col gap-4 pb-4">
        {automation.awaitingEnable && <p className="m-0 text-sm text-muted">{t("try.newVersion")}</p>}
        {scheduled ? <p className="m-0 text-sm">{t("try.scheduleNow")}</p> : <>
          <fieldset className="m-0 min-w-0 border-0 p-0">
            <legend className="mb-1 p-0 text-sm font-semibold">{t("try.which")}</legend>
            <p className="m-0 mb-2 text-sm text-muted">{whenText(t, facts.when, facts.limits.timezone)}</p>
            {candidateLoading ? <PendingRegion pending shape="rows" />
              : candidates.error ? <p role="status" className="m-0 py-1 text-sm text-error">{t("try.previewFailed")}</p>
              : !candidates.data?.candidates.length ? <p className="m-0 py-1 text-sm text-muted">{t("try.noEvent")}</p> : null}
            {candidates.data?.candidates.map(candidate => <TrialEvent key={candidate.ref} candidate={candidate} shared={shared} automation={automation} session={session.id}
              radio={id} selected={written === null && event === candidate.ref} onSelect={() => { setWritten(null); setEdited(null); setEvent(candidate.ref); }} />)}
          </fieldset>
          <div>
            <Button variant="ref" data-automation-try-write className="text-sm narrow:min-h-9" aria-expanded={written !== null} onClick={() => {
              setEdited(null);
              if (written === null) { setEvent(null); setWritten(eventTemplate(facts.when, candidates.data?.example)); }
              else setWritten(null);
            }}>{t("try.write")}</Button>
            {/* Focus brings the field into view under a long list of events. */}
            {written !== null && <textarea autoFocus data-automation-try-json aria-label={t("try.writeLabel")} value={written}
              aria-invalid={checked?.value === null} onChange={change => setWritten(change.target.value)} rows={6}
              className="mt-2 block w-full rounded-md border border-line bg-bg p-2 font-mono text-xs" />}
          </div>
        </>}
        {agentRow && !directEffects && <p className="m-0 text-xs text-muted">{cost == null ? t("try.previewAi") : t("try.previewCost", { usd: usd(cost) })}</p>}
        {waiting && <PendingRegion pending shape="rows" />}
        {shown && <SummaryGrid stackOnNarrow data-automation-try-result className="my-0 border-t border-rule pt-4 text-sm">
          {!!input?.fields?.length && <Fact name={t("runs.arrived")}><Fields fields={input.fields} kind={input.kind} /></Fact>}
          <Fact name={t("try.passes")}>{shown.condition
            ? t(declined ? "runs.rejected" : "try.pass", { reason: shown.condition.reason })
            : failed ? t("try.previewFailed") : t("try.noCondition")}</Fact>
          <Fact name={t("try.intent")}>{declined ? t("try.nothing") : failed
            ? <span className="text-error">{previewFailure(t, shown)}</span>
            : <>{intents.length
              ? intents.map((operation, at) => <IntentLine key={at} operation={operation} automation={automation} />)
              : shown.outcome.summary || t("band.intentNothing")}</>}
          </Fact>
          {shown.judgments.map((judgment, at) =>
            <Fact key={at} name={t("runs.judged")}>{askText(t, judgment)}</Fact>)}
        </SummaryGrid>}
      </DialogBody>
      <div className="flex-none px-(--pane-side) pb-5 narrow:pb-4">
        <div aria-live="polite" className="min-h-6 pb-1 text-sm text-muted">
          {checked?.value === null && <p data-automation-try-input-error className="m-0 text-error">{t("try.badData")}</p>}
          {(read.error || expired && !waiting) && <p className="m-0 text-error">
            {t(expired ? "try.startFailed" : written !== null ? "try.badEvent" : "try.previewFailed")}{" "}
            <Button variant="ref" data-automation-try-retry className="text-sm" disabled={read.isFetching || writeDisabled}
              onClick={() => void read.refetch()}>{t("translation:retry")}</Button>
          </p>}
          {missing ? <p data-automation-try-blocked="destination" className="m-0">{t("try.missing")}{" "}
            <Button variant="ref" className="text-sm" data-automation-try-settings onClick={onSettings}>{t("try.configure")}</Button></p>
            : declined ? <p data-automation-try-blocked="condition" className="m-0">{t("try.declined")}</p>
            : directEffects ? <p data-automation-try-blocked="program" className="m-0">{t("try.directEffects")}</p>
            : (read.data?.trial.dailyLimit ?? candidates.data?.trial.dailyLimit) && <p className="m-0">{t("try.dailyLimit", { limit: facts.limits.perDay })}</p>}
          {go.checking ? <p role="status" className="m-0 text-error">{t("forms:writeFailure.operationUnconfirmed")}</p>
            : go.error && !trialPreviewExpired(go.error) && <p role="status" className="m-0 text-error">{t("try.startFailed")}</p>}
        </div>
        <DialogFooter className="mt-0 narrow:mt-0">
          <Button variant="outline" onClick={onClose}>{t("cancel")}</Button>
          <Button data-automation-try-do className="h-auto min-h-control-sm whitespace-normal"
            disabled={writeDisabled || go.pending || !go.checking && (!ready || waiting)}
            onClick={() => go.mutate(go.checking ? null : shown!.hash, { onSuccess: onTried })}>
            {go.checking ? t("reader:recovery.check") : effects.length ? t("try.doWith", { effects: effects.join(t("try.effectsJoin")) }) : t("try.do")}
          </Button>
        </DialogFooter>
      </div>
    </DialogContent>
  </Dialog>;
}

function previewFailure(t: ReturnType<typeof useTranslation<"automations">>["t"], shown: Preview) {
  const { error } = shown.outcome;
  return reasonText(t, { reasonKind: error?.code ?? null, reasonText: null, error }) ?? t("try.previewFailed");
}

/** The fields every candidate has alike: they tell none of them apart. */
function sharedFields(candidates: AutomationTrialCandidate[]): ReadonlySet<string> {
  const [first, ...others] = candidates;
  if (!first || !others.length) return new Set();
  const sets = others.map(candidate => new Set(candidate.fields.map(fieldKey)));
  return new Set(first.fields.map(fieldKey).filter(key => sets.every(set => set.has(key))));
}

function fieldKey(field: AutomationTrialCandidate["fields"][number]) {
  return JSON.stringify(field);
}

function TrialEvent({ candidate, shared, automation, session, radio, selected, onSelect }: {
  candidate: AutomationTrialCandidate; shared: ReadonlySet<string>; automation: Automation; session: string;
  radio: string; selected: boolean; onSelect: () => void;
}) {
  const { t, i18n } = useTranslation("automations");
  const [expanded, setExpanded] = useState(false);
  const [titleCut, setTitleCut] = useState(false);
  const [detailsCut, setDetailsCut] = useState(false);
  const titleBox = useRef<HTMLSpanElement>(null);
  const detailsBox = useRef<HTMLSpanElement>(null);
  const detail = useTrialCandidateDetail(automation, session, candidate.ref, expanded && candidate.hasMore);
  const { fields, title: heading } = expanded ? detail.data ?? candidate : candidate;
  const named = fields.find(([key, value]) => `${key}: ${value}` === heading);
  const title = named ? fieldsText(t, candidate.kind, [named]) : heading;
  const details = fields.filter(field => {
    if (field === named || !expanded && shared.has(fieldKey(field))) return false;
    const [key, value] = field;
    if (candidate.kind === "signal") {
      return value !== heading || !automationSignalTitleKeys.some(titleKey => titleKey === key);
    }
    return key !== "task" && value !== title;
  });
  useEffect(() => {
    if (expanded) return;
    const stopTitle = titleBox.current && watchCut(titleBox.current, setTitleCut);
    const stopDetails = detailsBox.current && watchCut(detailsBox.current, setDetailsCut);
    return () => { stopTitle?.(); stopDetails?.(); };
  }, [expanded, title, details.length]);
  const time = formatLogTime(candidate.at, i18n.language);
  return <div className="-mx-2 rounded-lg focus-within:bg-row-hover">
    <label data-automation-try-event={candidate.ref}
      className="flex cursor-pointer items-start gap-2 rounded-lg px-2 py-2 hover:bg-row-hover has-checked:bg-hover narrow:min-h-11">
      <input type="radio" name={radio} className="m-0 mt-0.5 size-4 flex-none accent-ink" checked={selected} onChange={onSelect} />
      <span className="min-w-0 flex-1 text-sm">
        <span className="flex items-baseline justify-between gap-2">
          {title && <span ref={titleBox} dir="auto" className={cn("min-w-0 wrap-anywhere", !expanded && "line-clamp-2")}>{title}</span>}
          <time dateTime={candidate.at} className="flex-none text-xs text-muted tabular-nums">{time}</time>
        </span>
        {!!details.length && <span ref={detailsBox} className={cn("block wrap-anywhere text-xs text-muted", !expanded && "line-clamp-2")}>{fieldsText(t, candidate.kind, details)}</span>}
      </span>
    </label>
    {(candidate.hasMore || expanded || titleCut || detailsCut) && <Button variant="ref" data-automation-try-candidate-expand={candidate.ref}
      className="ms-8 mb-1 text-xs" aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>{t(expanded ? "try.hideText" : "try.fullText")}</Button>}
    {expanded && detail.isFetching && <PendingRegion pending shape="rows" />}
    {expanded && detail.error && <Button variant="ref" className="ms-8 mb-1 text-xs"
      onClick={() => void detail.refetch()}>{t("translation:retry")}</Button>}
  </div>;
}
