import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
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
import { useAgentStatus, useSaveServerSettings, useServerSettings, useWorkspaceInfo } from "@/data/queries";
import { resources } from "@/data/resources";
import { useTelemetry } from "@/features/telemetry/data";
import { TelemetryDetailsLink } from "@/features/telemetry/TelemetryDetailsLink";
import { readServerAgents } from "@/features/panels/server-agent-draft";
import { setupSave } from "./save";
import { agentDisplayName, canWork, firstAgentOf, startAgents, usableAgents, type AgentSwitches, type StartAgent } from "./rules";
import { FailureLine, Loading, StepButtonLayout, StepButtons } from "./parts";

type Failure = { at: "agents" | "consent" | "check"; detail: string } | null;

const agentList = "m-0 -mt-3 list-none divide-y divide-line p-0";
const agentRow = "grid grid-cols-[40px_minmax(0,1fr)_auto] items-center gap-3 py-3";
const switchLabel = "inline-flex min-h-8 items-center gap-2.5 text-sm narrow:flex-col-reverse narrow:gap-1";
const switchState = "min-w-[3em] text-right narrow:min-w-0 narrow:text-xs";
const signInButton = "min-h-10 px-4 text-base pointer-coarse:min-h-11 narrow:col-[2/-1] narrow:justify-self-start";
const nextButton = "min-h-11 px-6 narrow:w-full";
const loadingButton = "cursor-default border-transparent bg-placeholder text-transparent hover:bg-placeholder hover:text-transparent";
const firstAgentSection = "border-t border-line py-3 text-sm";
const firstAgentChoices = "flex flex-wrap items-center gap-x-4 gap-y-2 text-muted";
const firstAgentOption = "inline-flex min-h-8 items-center gap-1.5 pointer-coarse:min-h-11";
const firstAgentHint = "m-0 mt-1 text-xs text-soft";

/**
 * Step 2: the agents this PC has, switched on or off, the one requests go to first, and the usage-data choice. Next
 * saves in that order (the agents only when changed), and a failure stays on the step where it failed.
 */
export function AgentsStep({ onBack, onNext }: { onBack: () => void; onNext: () => void }) {
  const { t } = useTranslation("setup");
  const settings = useServerSettings(true);
  const status = useAgentStatus();
  const save = useSaveServerSettings({ errorToast: false });
  const telemetry = useTelemetry();
  const client = useQueryClient();
  const root = useWorkspaceInfo(info => info.root);
  const loaded = settings.data && !settings.data.error && settings.data.hash ? settings.data : undefined;
  const drafts = useMemo(() => {
    const read = loaded ? readServerAgents(loaded.agentsText) : null;
    return read?.ok ? read.value : null;
  }, [loaded]);
  const checking = status.isPending || status.isFetching;
  const rows = useMemo(() => startAgents(drafts?.agents ?? [], status.data, checking), [drafts, status.data, checking]);
  const configuredOn = (name: string) => drafts?.agents.find(agent => agent.name === name)?.enabled ?? true;
  // Each row's switch until the person moves it, decided once when the row is first seen usable: config.yaml's choice
  // (a kind it does not list starts on only when signed in) when the first answered check found it usable, else on, as
  // it was installed or signed in during the setup. null: first seen unusable, not decided yet.
  const [defaults, setDefaults] = useState<Record<string, boolean | null>>({});
  const [chosen, setChosen] = useState<AgentSwitches>({});
  const [picked, setPicked] = useState<string | null>(null);
  useEffect(() => {
    if (!drafts || status.isPending) return;
    setDefaults(before => {
      const next = { ...before };
      for (const row of rows) {
        if (row.status === "checking" || typeof next[row.name] === "boolean") continue;
        next[row.name] = !canWork(row) ? null : row.name in next ? true
          : row.configured ? configuredOn(row.name) : row.status === "ready";
      }
      return next;
    });
  }, [drafts, rows]);
  const initialized = rows.every(row => row.status !== "checking" && row.name in defaults);
  const readFailure = [settings, status, telemetry.status].find(read => read.isError);
  const prepared = !!drafts && !status.isPending && initialized && !!telemetry.status.data;
  // The person's choice over the default; a row that cannot take work now is off, so it is neither offered nor saved enabled.
  const on = useMemo((): AgentSwitches => Object.fromEntries(rows.map(row => [row.name, canWork(row) && (chosen[row.name] ?? defaults[row.name] ?? false)])),
    [rows, chosen, defaults]);
  const usable = usableAgents(rows, on);
  const first = firstAgentOf(usable, picked, loaded?.aiStack);
  // Asked here until it is answered; a changed consent version is asked again here as well.
  const asksConsent = telemetry.status.data?.state === "not_asked" || telemetry.status.data?.state === "needs_reask";
  // Ticked at first; it is saved only once the person goes on, whichever way they leave it.
  const [consent, setConsent] = useState(true);
  const [failure, setFailure] = useState<Failure>(null);
  const [busy, setBusy] = useState(false);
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
    if (busy) return;
    setBusy(true); setFailure(null);
    try {
      if (drafts && loaded) {
        // The agents and both AI stacks together: the first AI chosen here is row 1 of each stack the settings show.
        const saving = setupSave(loaded, drafts, rows, on, first);
        if (saving) {
          try { await save.mutateAsync({ yaml: saving.config, agents: saving.agents, expected: loaded.hash! }); }
          catch (error) { fail("agents", error); void settings.refetch(); return; }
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
  if (!prepared) {
    // A configured switch can reserve its place while we check whether the agent can still be used.
    const firstChoices = rows.filter(row => row.status === "checking"
      ? row.configured && (chosen[row.name] ?? defaults[row.name] ?? configuredOn(row.name))
      : on[row.name]).map(row => row.name);
    return <AgentsLoading rows={rows} firstChoices={firstChoices} consent={asksConsent || !telemetry.status.data} recheck={canRecheck} />;
  }
  const signed = rows.some(canWork);
  return <div data-setup-panel="agents">
    {/* Lines only between rows: what follows the list (a choice, the usage data, the buttons) draws its own. */}
    <ul className={agentList}>
      {rows.map(row => <AgentRow key={row.name} row={row} on={!!on[row.name]} name={agentDisplayName(row.name)}
        onChange={value => setChosen(before => ({ ...before, [row.name]: value }))} onRecheck={recheck} checking={status.isFetching} />)}
    </ul>
    {/* After installing a CLI or signing in elsewhere, the list is looked at again from here. */}
    {canRecheck && <div className="pt-1">
      <Button variant="quiet" data-setup-recheck disabled={status.isFetching} onClick={() => void recheck()}>{t("agents.recheck")}</Button>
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
    {asksConsent && <Consent checked={consent} onChange={setConsent} />}
    <StepButtons back={{ onClick: onBack, disabled: busy }} failure={failure?.at === "agents" ? <FailureLine text={t("agents.failed.save")} detail={failure.detail} />
      : failure?.at === "consent" ? <FailureLine text={t("consent.failed")} detail={failure.detail} /> : null}
      other={!usable.length && !signed ? <Button variant="quiet" data-setup-without-agent disabled={busy} onClick={() => void next()}>{t("agents.continueWithout")}</Button> : null}>
      <Button data-setup-next className={nextButton} disabled={busy || !usable.length} onClick={() => void next()}>{t("next")}</Button>
    </StepButtons>
  </div>;
}

function AgentsLoading({ rows, firstChoices, consent, recheck }: {
  rows: readonly StartAgent[]; firstChoices: readonly string[]; consent: boolean; recheck: boolean;
}) {
  const { t } = useTranslation("setup");
  // Animate the panel together so revealing the form does not tear down an animation per block.
  return <Loading className="animate-placeholder [&_.animate-placeholder]:animate-none">
    <ul className={agentList}>
      {rows.map(row => <li key={row.name} className={agentRow}>
        <Bar className="size-10 rounded-md" />
        <AgentRowSummary row={row} name={agentDisplayName(row.name)} loading />
        {(canWork(row) || row.status === "checking" && row.configured) && <div className={switchLabel}>
          <span className={switchState}><PlaceholderText>{t("agents.off")}</PlaceholderText></span>
          <Bar className="h-5.5 w-9.5 shrink-0 rounded-full" />
        </div>}
        {row.status === "signedOut" && <Button variant="outline" asChild className={cn(signInButton, loadingButton)}>
          <PlaceholderText>{t("agents.enable")}</PlaceholderText>
        </Button>}
      </li>)}
    </ul>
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
    {consent && <ConsentLayout
      check={<Bar className="size-4.5" />}
      label={<span className="font-semibold"><PlaceholderText>{t("consent.label")}</PlaceholderText></span>}
      details={<PlaceholderText>{t("consent.body")} {t("consent.detail")}</PlaceholderText>}
    />}
    <StepButtonLayout back={<span className="flex min-h-8 items-center gap-1 narrow:self-start">
      <Bar className="size-3.5" /><PlaceholderText>{t("back")}</PlaceholderText>
    </span>}>
      <Button asChild className={cn(nextButton, loadingButton)}><PlaceholderText>{t("next")}</PlaceholderText></Button>
    </StepButtonLayout>
  </Loading>;
}

function AgentRowSummary({ row, name, loading = false }: { row: StartAgent; name: string; loading?: boolean }) {
  const { t } = useTranslation("setup");
  // The check fills in the status. Reserve a short line for configured profiles and a description for the others.
  const status = loading && row.status === "checking" ? row.configured ? "ready" : "found" : row.status;
  const detail = status === "missing" ? t("agents.missing", { command: row.command ?? row.name })
    : t(status === "ready" ? "agents.ready" : status === "found" ? "agents.found" : status === "checking" ? "agents.checking" : "agents.signedOut");
  return <span className="min-w-0">
    <span className="block font-semibold">{loading ? <PlaceholderText>{name}</PlaceholderText> : name}</span>
    <span className={cn("flex items-baseline gap-1.5 text-sm text-muted", status === "ready" && "text-done", status === "missing" && "text-soft")}>
      <TextMark>{loading ? <Bar className="size-1.5 rounded-full" /> : <i className="size-1.5 rounded-full bg-current" />}</TextMark>
      <span className="min-w-0 [word-break:auto-phrase]">{loading ? <PlaceholderText>{detail}</PlaceholderText> : detail}</span>
    </span>
  </span>;
}

function AgentRow({ row, on, name, onChange, onRecheck, checking }: {
  row: StartAgent; on: boolean; name: string; onChange: (on: boolean) => void; onRecheck: () => Promise<boolean>; checking: boolean;
}) {
  const { t } = useTranslation("setup");
  const [how, setHow] = useState(false);
  // A check that answered and still found it signed out says so, so the press is seen to have looked.
  const [checked, setChecked] = useState(false);
  const ready = canWork(row);
  return <li data-setup-agent={row.name} data-setup-agent-status={row.status} className={agentRow}>
    <span aria-hidden className="grid size-10 place-items-center rounded-md bg-hover">
      <AgentMark name={row.name} kind={row.adapter ?? undefined} roomy className="text-xl" /></span>
    <AgentRowSummary row={row} name={name} />
    {/* On a phone the way to sign in goes under its state, which keeps the row's width to say it whole. */}
    {/* The switch says in words which way it is, and the word switches it too. */}
    {/* A phone puts the word under the switch, which leaves the row's width to the state beside it. */}
    {ready ? <label className={cn(switchLabel, "cursor-pointer")}>
      <span aria-hidden data-setup-agent-switch-state className={cn(switchState, on ? "font-semibold text-ink" : "text-soft")}>{t(on ? "agents.on" : "agents.off")}</span>
      <Switch checked={on} onCheckedChange={onChange} aria-label={name} /></label>
      : row.status === "signedOut" && <Button variant="outline" className={signInButton} aria-expanded={how} onClick={() => setHow(open => !open)}>{t("agents.enable")}</Button>}
    {!ready && how && <div className="col-[2/-1] -mt-2 rounded-md bg-bg px-4 py-3 text-sm text-muted">
      {t("agents.how")}
      {row.signIn && <div className="my-2 flex items-center gap-2 rounded-sm border-hairline border-lit-line bg-lit px-3 py-2 font-mono text-sm text-ink [overflow-wrap:anywhere]">
        {row.signIn}<CopyButton clip={() => textClip(row.signIn!)} label={t("agents.copy")} className="ml-auto" /></div>}
      <div className="mt-2">
        <Button variant="outline" disabled={checking} onClick={() => { setChecked(false); void onRecheck().then(setChecked); }}>{t("agents.recheck")}</Button>
      </div>
      {checked && row.status === "signedOut" && <p data-setup-still-signed-out role="status" className="mt-2 mb-0 text-sm text-turn [word-break:auto-phrase]">
        {t("agents.stillSignedOut", { name })}</p>}
    </div>}
  </li>;
}

function ConsentLayout({ check, label, details, children, ...props }: {
  check: ReactNode; label: ReactNode; details: ReactNode; children?: ReactNode; "data-setup-consent"?: true;
}) {
  return <div {...props} className="mt-5 grid grid-cols-[22px_minmax(0,1fr)] items-baseline gap-3">
    <CapCentred>{check}</CapCentred>
    {label}
    <p className="col-start-2 m-0 text-sm text-muted [word-break:auto-phrase]">{details}</p>
    {children}
  </div>;
}

function Consent({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  const { t } = useTranslation("setup");
  const id = useId();
  const [open, setOpen] = useState(false);
  const rows = [[t("consent.rows.sentKey"), t("consent.rows.sent")], [t("consent.rows.notSentKey"), t("consent.rows.notSent")],
    [t("consent.rows.idKey"), t("consent.rows.id")], [t("consent.rows.intervalKey"), t("consent.rows.interval")], [t("consent.rows.stopKey"), t("consent.rows.stop")]];
  return <ConsentLayout data-setup-consent
    check={<input id={id} type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} className="size-4.5 cursor-pointer accent-ink" />}
    label={<label htmlFor={id} className="cursor-pointer font-semibold">{t("consent.label")}</label>}
    details={<>{t("consent.body")} <button type="button" className="inline-link" aria-expanded={open}
      onClick={() => setOpen(was => !was)}>{t(open ? "consent.close" : "consent.detail")}</button></>}>
    {open && <div className="col-start-2">
      <dl className="m-0 mt-2 border-t border-line text-sm">
        {rows.map(([key, value]) => <div key={key} className="grid grid-cols-[7.5em_minmax(0,1fr)] gap-3 border-b border-line py-2">
          <dt className="text-soft">{key}</dt><dd className="m-0">{value}</dd></div>)}
      </dl>
      <p className="mt-3 mb-0 text-sm"><TelemetryDetailsLink /></p>
    </div>}
  </ConsentLayout>;
}
