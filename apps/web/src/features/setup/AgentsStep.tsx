import { useId, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Words } from "@/components/ui/words";
import { CopyButton } from "@/components/ui/copy-button";
import { DisclosureBody, DisclosureChevron, InlineDisclosureMark } from "@/components/ui/disclosure";
import { ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { Bar, PlaceholderText } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { textClip } from "@/lib/clipboard";
import { AgentMark } from "@/components/ui/agent-mark";
import { CapCentred, TextMark } from "@/components/ui/text-mark";
import { cn } from "@/lib/utils";
import { recordFailure } from "@/lib/notify";
import { problemText } from "@/features/forms/problem-text";
import { useAgentStatus, useServerSettings, useWorkspaceInfo } from "@/data/queries";
import { resources } from "@/data/resources";
import { useTelemetry } from "@/features/telemetry/data";
import { TelemetryDetailsLink } from "@/features/telemetry/TelemetryDetailsLink";
import { readServerAgents } from "@/features/panels/server-agent-draft";
import { ChangeReasonField, changeReasonText } from "@/components/settings/ChangeReasonField";
import { setupDraft, setupSave } from "./save";
import { serverSettingsFailureNotice, useServerSettingsWrites } from "@/features/panels/server-settings-write";
import { ApiError } from "@/data/client";
import { agentDefaults, agentDisplayName, canWork, firstAgentOf, startAgents, usableAgents, type AgentSwitches, type StartAgent } from "./rules";
import { FailureLine, Loading, StepAction, StepButtons } from "./parts";

type Failure = { at: "agents" | "consent" | "check"; detail: string; notice?: string } | null;

const agentList = "m-0 list-none divide-y divide-line p-0";
const agentRow = "grid grid-cols-[40px_minmax(0,1fr)_auto] items-center gap-x-3 py-3 first:pt-0";
const switchLabel = "inline-flex min-h-8 items-center gap-2 text-sm narrow:flex-col-reverse narrow:gap-1";
const switchState = "grid min-w-[3em] whitespace-nowrap text-right narrow:min-w-0 narrow:text-center narrow:text-xs";
const signInButton = "touch-target-y narrow:col-[2/-1] narrow:mt-3 narrow:justify-self-start";
const loadingButton = "hang-start pointer-events-none border-transparent bg-placeholder text-transparent";
const loadingAnimation = "animate-placeholder";
const firstAgentSection = "border-t border-line py-3 text-sm";
const firstAgentChoices = "flex flex-wrap items-center gap-x-4 gap-y-2 text-muted";
const firstAgentOption = "inline-flex min-h-8 items-center gap-1.5 pointer-coarse:min-h-11";
const firstAgentHint = "m-0 mt-1 text-xs text-soft";

/**
 * Step 2: the agents this PC has, switched on or off, the one requests go to first, and the usage-data choice. Next
 * saves in that order (the agents only when changed), and a failure stays on the step where it failed.
 */
export function AgentsStep({ onBack, onNext }: { onBack?: () => void; onNext: () => void }) {
  const { t } = useTranslation("setup");
  const { t: panels } = useTranslation("panels");
  const settings = useServerSettings(true);
  const status = useAgentStatus();
  const telemetry = useTelemetry();
  const client = useQueryClient();
  const root = useWorkspaceInfo(info => info.root);
  const writes = useServerSettingsWrites(root, "setup");
  const loaded = settings.data && !settings.data.error && settings.data.hash ? settings.data : undefined;
  const drafts = useMemo(() => {
    const read = loaded ? readServerAgents(loaded.agentsText, loaded.modelLists) : null;
    return read?.ok ? read.value : null;
  }, [loaded]);
  const checking = status.isPending || status.isFetching;
  const rows = useMemo(() => startAgents(drafts?.agents ?? [], status.data, checking), [drafts, status.data, checking]);
  const configuredOn = (name: string) => drafts?.agents.find(agent => agent.name === name)?.enabled ?? true;
  const [rememberedDefaults, rememberDefaults] = useState<Record<string, boolean | null>>({});
  const [chosen, setChosen] = useState<AgentSwitches>({});
  const [picked, setPicked] = useState<string | null>(null);
  const defaults = drafts && status.data ? agentDefaults(rows, configuredOn, rememberedDefaults) : rememberedDefaults;
  // Keep the first observed default for later checks. Resolve it in this render so the inspection and its switches
  // appear together, even if the settings arrive after the inspection.
  if (defaults !== rememberedDefaults) rememberDefaults(defaults);
  const readFailure = [settings, status, telemetry.status].find(read => read.isError);
  const agentsReady = !!drafts && !!status.data && rows.every(row => row.status !== "checking");
  const consentState = telemetry.status.data?.state;
  // The person's choice over the default; a row that cannot take work now is off, so it is neither offered nor saved enabled.
  const on = useMemo((): AgentSwitches => Object.fromEntries(rows.map(row => [row.name, canWork(row) && (chosen[row.name] ?? defaults[row.name] ?? false)])),
    [rows, chosen, defaults]);
  const usable = usableAgents(rows, on);
  const first = firstAgentOf(usable, picked, loaded?.aiStack.filter(row => row !== 'stop'));
  // Asked here until it is answered; a changed consent version is asked again here as well.
  const asksConsent = consentState === "not_asked" || consentState === "needs_reask";
  // Ticked at first; it is saved only once the person goes on, whichever way they leave it.
  const [consent, setConsent] = useState(true);
  const [failure, setFailure] = useState<Failure>(null);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState("");
  const draft = useMemo(() => agentsReady && loaded && drafts ? setupDraft(loaded, drafts, rows, on, first) : null,
    [agentsReady, loaded, drafts, rows, on, first]);
  const showReason = !!draft?.changes.length && !writes.unconfirmed;
  const canContinue = agentsReady && !!consentState && !busy;
  const firstHintId = useId();

  const fail = (at: NonNullable<Failure>["at"], error: unknown) => {
    recordFailure(error, ["setup", at].join(": "));
    setFailure({ at, detail: problemText(error) });
  };
  /**
   * Next, or on without an agent: the same saves in the same order. Either way the step's switches are what config.yaml
   * keeps, so an agent that cannot take work (switched off here) is not left enabled for requests to go to.
   */
  const next = async () => {
    if (!canContinue) return;
    setBusy(true); setFailure(null);
    try {
      if (draft && loaded?.hash) {
        if (writes.unconfirmed) {
          const checked = await writes.check({ retainCheckFailure(error) {
            fail('agents', error);
            return true;
          }, clearFailure() {} });
          if (checked === 'retained') return;
          await settings.refetch();
          return;
        }
        const result = await writes.save(loaded, setupSave(draft, loaded.hash, changeReasonText(reason)));
        if (result.failed.length) {
          const { error } = result.failed[0]!;
          const notice = serverSettingsFailureNotice(result, panels);
          recordFailure(error, "setup: agents");
          setFailure({ at: 'agents', notice: notice ?? undefined, detail: problemText(error) });
          if (error instanceof ApiError && error.retry === 'reread') await settings.refetch();
          return;
        }
      }
      if (asksConsent) {
        let refused: unknown = null;
        if (!await telemetry.choose(consent ? "on" : "off", error => { refused = error; })) { fail("consent", refused); return; }
      }
      onNext();
    } finally { setBusy(false); }
  };
  /** Looks at this PC's agents again; true once it has answered (the row then says what it found). */
  const recheck = async () => {
    setFailure(null);
    await client.refetchQueries({ queryKey: resources.agentStatus(root).queryKey });
    const after = client.getQueryState(resources.agentStatus(root).queryKey);
    if (after?.status === "error") { fail("check", after.error); return false; }
    return true;
  };
  if (settings.data?.error) return <ReadFailure what={t("agents.title")} error={new Error(settings.data.error.message)} retry={() => void settings.refetch()} />;
  if (readFailure) return <ReadFailure what={t("agents.title")} error={readFailure.error} retry={() => void readFailure.refetch()} />;
  const canRecheck = rows.some(row => row.status === "missing" || row.status === "signedOut");
  // Reserve places for configured choices while checking that they can still be used.
  const firstChoices = agentsReady ? [] : rows.filter(row => row.status === "checking"
    ? row.configured && (chosen[row.name] ?? defaults[row.name] ?? configuredOn(row.name))
    : on[row.name]).map(row => row.name);
  const signed = rows.some(canWork);
  const reserveReason = !agentsReady && firstChoices.length > 0 && !loaded?.aiStack.length;
  return <div data-setup-panel="agents">
    <span role="status" className="sr-only">{!agentsReady && t("agents.checking")}</span>
    <ul className={agentList}>
      {rows.map(row => <AgentRow key={row.name} row={row} on={!!on[row.name]} pending={!agentsReady}
        onChange={value => setChosen(before => ({ ...before, [row.name]: value }))} onRecheck={recheck} rechecking={status.isFetching} />)}
    </ul>
    {!agentsReady ? <AgentChoicesLoading firstChoices={firstChoices} recheck={canRecheck} /> : <>
      {/* After installing a CLI or signing in elsewhere, the list is looked at again from here. */}
      {canRecheck && <div className="pt-1">
        <Button variant="quiet" className="hang-start" data-setup-recheck disabled={status.isFetching} onClick={() => void recheck()}>{t("agents.recheck")}</Button>
      </div>}
      {failure?.at === "check" && <FailureLine text={t("agents.failed.check")} detail={failure.detail} />}
      {usable.length > 1 && <div className={firstAgentSection}>
        <div role="radiogroup" aria-label={t("agents.first")} aria-describedby={firstHintId} className={firstAgentChoices}>
          <span>{t("agents.first")}</span>
          {usable.map(name => <button key={name} type="button" role="radio" aria-checked={first === name} onClick={() => setPicked(name)}
            className={cn(firstAgentOption, "text-ink")}>
            <span className={cn("size-4 flex-none rounded-full border-[1.5px] border-muted", first === name && "border-[5px] border-ink")} />
            {agentDisplayName(name)}</button>)}
        </div>
        <p id={firstHintId} className={firstAgentHint}>{t("agents.firstHint")}</p>
      </div>}
      {!usable.length && <Message tone="caution" size="line" className="mt-4" data-setup-no-agent
        title={t(signed ? "agents.noneOnTitle" : "agents.noneReadyTitle")} description={t(signed ? "agents.noneOn" : "agents.noneReady")} />}
    </>}
    {(showReason || reserveReason) && <div className={reserveReason ? "invisible" : undefined}>
      <ChangeReasonField className="mb-2" label={panels("models.reason")}
        value={reason} onChange={setReason} disabled={busy || reserveReason} />
    </div>}
    {asksConsent ? <Consent checked={consent} onChange={setConsent} /> : !consentState && <ConsentLoading />}
    <StepButtons back={onBack && { onClick: onBack, disabled: busy }} failure={failure?.at === "agents" ? <FailureLine text={failure.notice ?? t("agents.failed.save")} detail={failure.detail} />
      : failure?.at === "consent" ? <FailureLine text={t("consent.failed")} detail={failure.detail} /> : null}
      other={agentsReady && !usable.length && !signed ? <Button variant="quiet" data-setup-without-agent disabled={!canContinue} onClick={() => void next()}>{t("agents.continueWithout")}</Button> : null}>
      <StepAction data-setup-next disabled={!canContinue || !usable.length} onClick={() => void next()}>{t("next")}</StepAction>
    </StepButtons>
  </div>;
}

function AgentChoicesLoading({ firstChoices, recheck }: { firstChoices: readonly string[]; recheck: boolean }) {
  const { t } = useTranslation("setup");
  if (firstChoices.length < 2 && !recheck) return null;
  return <Loading className={loadingAnimation}>
    {recheck && <div className="pt-1">
      <Button variant="quiet" asChild className={loadingButton}><PlaceholderText>{t("agents.recheck")}</PlaceholderText></Button>
    </div>}
    {firstChoices.length > 1 && <div className={firstAgentSection}>
      <div className={firstAgentChoices}>
        <PlaceholderText>{t("agents.first")}</PlaceholderText>
        {firstChoices.map(name => <span key={name} className={firstAgentOption}>
          <Bar className="size-4 rounded-full" />
          <PlaceholderText>{agentDisplayName(name)}</PlaceholderText>
        </span>)}
      </div>
      <p className={firstAgentHint}><PlaceholderText>{t("agents.firstHint")}</PlaceholderText></p>
    </div>}
  </Loading>;
}

function ConsentLoading() {
  const { t } = useTranslation("setup");
  return <Loading className={loadingAnimation}>
    <ConsentLayout
      check={<Bar className="size-4" />}
      label={<span className="font-semibold"><PlaceholderText>{t("consent.label")}</PlaceholderText></span>}
      details={<><PlaceholderText>{t("consent.body")} {t("consent.detail")}</PlaceholderText><span className="invisible"><InlineDisclosureMark open={false} /></span></>}
    />
  </Loading>;
}

function AgentRowSummary({ row, name, pending }: { row: StartAgent; name: string; pending: boolean }) {
  const { t } = useTranslation("setup");
  const status = pending ? "checking" : row.status;
  const statusText = (value: StartAgent["status"]) => value === "missing"
    ? t("agents.missing", { command: row.command ?? row.name }) : t(`agents.${value}`);
  // Reserve both results' heights while centring the visible name and status as one block.
  const variants = new Set<StartAgent["status"]>([status]);
  if (row.status === "checking" || canWork(row)) { variants.add("ready"); variants.add("found"); }
  return <span className="grid min-w-0">
    {[...variants].map(value => <span key={value} aria-hidden={value !== status}
      className={cn("col-start-1 row-start-1 min-w-0 self-center", value !== status && "invisible")}>
      <span data-name={value === status ? undefined : name} className="block font-semibold before:content-[attr(data-name)]">{value === status && name}</span>
      <span className={cn("flex items-baseline gap-1.5 text-sm text-muted",
        value === "ready" && "text-done", (value === "checking" || value === "missing") && "text-soft")}>
        <TextMark><i className={cn("size-1.5 rounded-full bg-current", value === "checking" && "animate-pulse")} /></TextMark>
        <span className="min-w-0 [word-break:auto-phrase]">{statusText(value)}</span>
      </span>
    </span>)}
  </span>;
}

function AgentSwitchState({ on, pending }: { on: boolean; pending: boolean }) {
  const { t } = useTranslation("setup");
  // Keep both labels in the same cell with their own weights so checking, on and off reserve one width.
  return <span aria-hidden className={switchState}>
    <span data-setup-agent-switch-state={!pending && on ? "" : undefined}
      className={cn("col-start-1 row-start-1 font-semibold", pending || !on ? "invisible" : "text-ink")}>{t("agents.on")}</span>
    <span data-setup-agent-switch-state={!pending && !on ? "" : undefined}
      className={cn("col-start-1 row-start-1", pending || on ? "invisible" : "text-soft")}>{t("agents.off")}</span>
  </span>;
}

function AgentRow({ row, on, pending, onChange, onRecheck, rechecking }: {
  row: StartAgent; on: boolean; pending: boolean; onChange: (on: boolean) => void; onRecheck: () => Promise<boolean>; rechecking: boolean;
}) {
  const { t } = useTranslation("setup");
  const [how, setHow] = useState(false);
  // A check that answered and still found it signed out says so, so the press is seen to have looked.
  const [checked, setChecked] = useState(false);
  const ready = canWork(row);
  const name = agentDisplayName(row.name);
  return <li data-fold-surface="" data-setup-agent={row.name} data-setup-agent-status={pending ? "checking" : row.status} className={agentRow}>
    <span aria-hidden className="grid size-10 place-items-center rounded-control bg-hover">
      <AgentMark name={row.name} kind={row.adapter ?? undefined} roomy className="text-xl" /></span>
    <AgentRowSummary row={row} name={name} pending={pending} />
    {/* Keep the control column's width when a switch is likely to appear. */}
    {pending && (ready || row.status === "checking") && <span aria-hidden className={cn(switchLabel, "invisible")}>
      <AgentSwitchState on={on} pending />
      <span className="h-5.5 w-9.5 shrink-0" />
    </span>}
    {!pending && ready && <label className={cn(switchLabel, "cursor-pointer")}>
      <AgentSwitchState on={on} pending={false} />
      <Switch checked={on} onCheckedChange={onChange} aria-label={name} />
    </label>}
    {row.status === "signedOut" && <Button variant="outline" asChild={pending} className={cn(signInButton, pending && "invisible")}
      aria-expanded={pending ? undefined : how} onClick={pending ? undefined : () => setHow(open => !open)}>
      {pending ? <span aria-hidden><Words>{t("agents.enable")}</Words><DisclosureChevron open={false} /></span>
        : <><Words>{t("agents.enable")}</Words><DisclosureChevron open={how} /></>}
    </Button>}
    {/* The rows of this grid have no gap of their own, so folded it takes no room. */}
    {!pending && !ready && <DisclosureBody open={how} release className="col-[2/-1]"><div className="mt-1 rounded-control bg-well px-4 py-3 text-sm text-muted">
      {t("agents.how")}
      {row.signIn && <div className="my-2 flex items-center gap-2 rounded-control border-hairline border-lit-line bg-surface px-3 py-2 font-mono text-sm text-ink [overflow-wrap:anywhere]">
        {row.signIn}<CopyButton clip={() => textClip(row.signIn!)} label={t("agents.copy")} className="ml-auto" /></div>}
      <div className="mt-2">
        <Button variant="outline" disabled={rechecking} onClick={() => { setChecked(false); void onRecheck().then(setChecked); }}>{t("agents.recheck")}</Button>
      </div>
      {checked && row.status === "signedOut" && <p data-setup-still-signed-out role="status" className="mt-2 mb-0 text-sm text-turn [word-break:auto-phrase]">
        {t("agents.stillSignedOut", { name })}</p>}
    </div></DisclosureBody>}
  </li>;
}

function ConsentLayout({ check, label, details, children, ...props }: {
  check: ReactNode; label: ReactNode; details: ReactNode; children?: ReactNode; "data-setup-consent"?: true;
}) {
  return <div {...props} className="mt-5 grid grid-cols-[22px_minmax(0,1fr)] items-baseline gap-3">
    <CapCentred>{check}</CapCentred>
    {label}
    {/* In one cell, so what unfolds under the words takes no room of its own while folded. */}
    <div className="col-start-2 min-w-0">
      <p className="m-0 text-sm text-muted [word-break:auto-phrase]">{details}</p>
      {children}
    </div>
  </div>;
}

function Consent({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  const { t } = useTranslation("setup");
  const id = useId();
  const [open, setOpen] = useState(false);
  const rows = [[t("consent.rows.sentKey"), t("consent.rows.sent")], [t("consent.rows.notSentKey"), t("consent.rows.notSent")],
    [t("consent.rows.idKey"), t("consent.rows.id")], [t("consent.rows.intervalKey"), t("consent.rows.interval")], [t("consent.rows.stopKey"), t("consent.rows.stop")]];
  return <ConsentLayout data-setup-consent
    check={<input id={id} type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} className="size-4 cursor-pointer accent-ink" />}
    label={<label htmlFor={id} className="cursor-pointer font-semibold">{t("consent.label")}</label>}
    details={<>{t("consent.body")} <button type="button" className="inline-link" aria-expanded={open}
      onClick={() => setOpen(was => !was)}>{t(open ? "consent.close" : "consent.detail")}<InlineDisclosureMark open={open} /></button></>}>
    <DisclosureBody open={open} release>
      <dl className="m-0 mt-2 border-t border-line text-sm">
        {rows.map(([key, value]) => <div key={key} className="grid grid-cols-[7.5em_minmax(0,1fr)] gap-3 border-b border-line py-2">
          <dt className="text-soft">{key}</dt><dd className="m-0">{value}</dd></div>)}
      </dl>
      <p className="mt-3 mb-0 text-sm"><TelemetryDetailsLink /></p>
    </DisclosureBody>
  </ConsentLayout>;
}
