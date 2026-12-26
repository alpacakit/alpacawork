import type { ReactNode } from "react";
import type { DesktopUpdateState } from "@alpacawork/contract/desktop-workspace";
import { SKILL_OFFERS } from "@alpacawork/contract";
import { useSkills } from "@/data/skills";
import { useDialogStore } from "@/state/dialog-store";
import { useTranslation } from "react-i18next";
import { Switch } from "@/components/ui/switch";
import { SettingList } from "@/components/settings/SettingList";
import { SettingRow } from "@/components/settings/SettingRow";
import { useWriteDisabled } from "@/data/queries";
import { SETTING_HEADING } from "@/components/settings/SettingSection";
import { Button } from "@/components/ui/button";
import { ConsequenceNote } from "@/components/ui/consequence-note";
import { Message } from "@/components/ui/message";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { ReadFailure, useReadFailure } from "@/components/ui/loadable";
import { SettingPlaceholder } from "@/components/settings/SettingPlaceholder";
import { Dialog, DialogBody, DialogClose, DialogContent, DialogFooter, DialogHeading } from "@/components/ui/dialog";
import { Icon, type IconName } from "@/components/ui/icon";
import { desktopShell } from "@/lib/desktop-shell";
import { APP_VERSION } from "@/lib/app-version";
import { cn } from "@/lib/utils";
import { CopyButton } from "@/components/ui/copy-button";
import { TextMark } from "@/components/ui/text-mark";
import { textClip } from "@/lib/clipboard";
import { applyDesktopUpdate, approveStart, checkForDesktopUpdate, checkForUpdate, continueUpdate, openDesktopUpdateDownload,
  pressUpdate, releaseNotesUrl, reloadByRequest, retryUpdate, setAutomaticUpdate, setDesktopAutomaticUpdate,
  useDesktopUpdateBusy, useDesktopUpdateState, useUpdateLocal, useUpdatePresentation, useUpdateStatus, useUpdateStatusRead,
  useUpdateTargets, useWaitingForUpdate,
  type Confirmation } from "./update-state";
import { holdsWorkspaceForUpdate, presentDesktopUpdate } from "./update-presentation";

const CUT = "ring-2 ring-[color:var(--bg)]";
/**
 * A press whose answer has not come: the button looks and acts disabled but keeps the focus it has (a disabled button
 * drops the keyboard's focus out of the dialog), so the next Tab goes on from it.
 */
const BUSY_PRESS = "aria-disabled:cursor-default aria-disabled:opacity-38";
const AT = "absolute -right-1.5 -top-1.5 inline-flex size-[11px] items-center justify-center rounded-full";
const MARK = {
  attention: { icon: "warn", style: "bg-warn" },
  busy: { icon: null, style: "border-2 border-changed bg-[color:var(--bg)]" },
  reload: { icon: "reload", style: "bg-changed" },
  available: { icon: "arrowDown", style: "bg-changed" },
} as const;

export function UpdateMark() {
  const { mark } = useUpdatePresentation();
  if (!mark) return null;
  const { icon, style } = MARK[mark.kind];
  return <span aria-hidden="true" data-update-mark={mark.kind} className={cn(AT, CUT, style)}>
    {icon && <Icon name={icon} className="size-[9px] text-bg" strokeWidth={3} />}
  </span>;
}

export function useGearLabel() {
  const { t } = useTranslation("chrome");
  const { mark } = useUpdatePresentation();
  if (!mark) return t("appBar.settings");
  switch (mark.label) {
    case "attention": return t("appBar.settingsUpdate.attention");
    case "failed": return t("appBar.settingsUpdate.failed");
    case "busy": return t("appBar.settingsUpdate.busy");
    case "done": return t("appBar.settingsUpdate.done");
    case "available": return t("appBar.settingsUpdate.available", { version: mark.version });
  }
}

/**
 * The words that ask the coordinator to pause working agents at a good point (hold their tasks, ask running ones to
 * stop at a safe point), to paste into its input: copied, not put into the input, so a draft there is never touched. Once none
 * works, the line offers Update by itself.
 */
function PauseInstruction({ version }: { version: string }) {
  const { t } = useTranslation("panels");
  return <CopyButton words label={t("update.copyPause")} clip={() => textClip(t("update.pauseInstruction", { version }))} />;
}

function ReleaseNotes({ version }: { version: string }) {
  const { t } = useTranslation("panels");
  return <a data-update-notes href={releaseNotesUrl(version)} target="_blank" rel="noreferrer" className="whitespace-nowrap">{t("update.notes")}</a>;
}

/** Mounted only while open, so the dialog records the button that opened it and gives the focus back there. */
export function UpdateConfirmDialog() {
  const confirmation = useUpdateLocal((local) => local.confirm);
  if (!confirmation) return null;
  return <StartConfirmation key={confirmation.request.opId} confirmation={confirmation} />;
}
const close = (next: boolean) => { if (!next) useUpdateLocal.setState({ confirm: null }); };

/**
 * The one confirmation: from which version to which and where its notes are, what pressing does (the agents working
 * now go on, or this version switches only while none works), that there is no going back, and which skills are
 * overwritten.
 */
function StartConfirmation({ confirmation }: { confirmation: Confirmation }) {
  const { t } = useTranslation("panels");
  return <Dialog open onOpenChange={close}>
    <DialogContent data-update-confirm>
      <DialogHeading title={<span className="[word-break:auto-phrase]">{t("update.confirm.title", { version: confirmation.version })}</span>} />
      <DialogBody>
        <p data-update-from className="m-0 text-base">{t("update.confirm.from", { current: APP_VERSION, version: confirmation.version })}{" "}
          <ReleaseNotes version={confirmation.version} /></p>
        <p data-update-body className="m-0 mt-type-block text-sm text-muted [word-break:auto-phrase]">
          {confirmation.requiresNoRuns ? t("update.confirm.bodyNoRuns") : confirmation.runs > 0 ? t("update.confirm.bodyRuns", { count: confirmation.runs })
            : t("update.confirm.body")} {t("update.confirm.noReturn", { current: APP_VERSION })}</p>
        {confirmation.skills.length > 0 && <ConsequenceNote><span data-update-overwrite>
          {t("update.confirm.overwrite", { count: confirmation.skills.length, skills: confirmation.skills })}</span></ConsequenceNote>}
        <DialogFooter>
          <DialogClose asChild><Button variant="outline">{t("update.confirm.cancel")}</Button></DialogClose>
          <Button data-update-submit onClick={() => void approveStart(confirmation)}>{t("update.start")}</Button>
        </DialogFooter>
      </DialogBody>
    </DialogContent>
  </Dialog>;
}

/**
 * The page an update holds (nothing else can be read meanwhile): the update's card, as Settings shows it, and which
 * app this is. A status not read yet, or one that no longer says the switch (it ended, the reads not yet back), says
 * what the page waits for. Read every 3 s while shown.
 */
function UpdateWaiting({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation("panels");
  useWaitingForUpdate();
  const status = useUpdateStatus();
  return <div className="flex w-full flex-col items-center gap-3">
    {holdsWorkspaceForUpdate(status) ? <div className="w-full text-start"><UpdateCard /></div>
      : <Message size={compact ? "line" : "page"} live tone="waiting" title={t("update.held.unread")} description={compact ? undefined : t("update.held.wait")} />}
  </div>;
}

export function HeldPage() {
  return <div className="flex w-full flex-col items-center gap-3">
    <UpdateWaiting />
    <p data-version-line className="m-0 text-xs text-muted">alpacawork {APP_VERSION}</p>
  </div>;
}

export function HeldUpdateOverlay() {
  return <aside className="pointer-events-none fixed inset-x-0 bottom-4 z-40 flex justify-center px-4">
    <div className="pointer-events-auto w-full max-w-lg rounded-box border border-line surface-raised p-3 shadow-float">
      <UpdateWaiting compact />
    </div>
  </aside>;
}

/** The version this page runs (the desktop app: its own and the server's), a row of General's server group. */
export function VersionLine() {
  const { t } = useTranslation("panels");
  const desktop = useDesktopUpdateState();
  // The server version is known while the shell returns its initial update state.
  const version = desktop
    ? t("update.appAndServerVersion", { app: desktop.version, server: APP_VERSION })
    : desktopShell() ? t("update.serverVersion", { version: APP_VERSION }) : `alpacawork ${APP_VERSION}`;
  return <SettingRow id="setting-version" group label={t("settings.server.version")}>
    <span data-version-line className="min-w-0 text-sm text-muted tabular-nums [overflow-wrap:anywhere] @min-[32rem]/setting-list:text-end">{version}</span>
  </SettingRow>;
}

export const useUpdateMarked = () => useUpdatePresentation().mark !== null;

export function useOpenSettingsFromGear() {
  const marked = useUpdateMarked();
  return () => useDialogStore.getState().open("settings", marked ? { tab: "update" } : undefined);
}

export function UpdateSettingsTab() {
  const { t } = useTranslation("panels");
  if (!desktopShell()) return <ServerUpdateSettings />;
  return <div data-settings-update className="space-y-8">
    <section aria-labelledby="server-update-title">
      <h4 id="server-update-title" className="m-0 mb-3 text-base font-semibold">{t("update.serverTitle")}</h4>
      <ServerUpdateSettings nested />
    </section>
    <DesktopUpdateSettings />
  </div>;
}

function ServerUpdateSettings({ nested = false }: { nested?: boolean }) {
  const { t } = useTranslation("panels");
  const { t: setup } = useTranslation("setup");
  const { card, automatic } = useUpdatePresentation();
  const status = useUpdateStatusRead(), statusFailure = useReadFailure(status);
  const sending = useUpdateLocal((local) => local.sending);
  const disabled = useWriteDisabled();
  const skills = useSkills().data?.skills;
  const next = card.kind !== "withdrawn" && card.kind !== "reload" && "version" in card ? card.version : null;
  // The release review names the candidate's targets. Otherwise show the ones the installation record lists.
  const targets = useUpdateTargets("candidateId" in card ? card.candidateId : null)
    ?? (skills ? ["alpacawork", ...skills.filter(each => each.updatesWithApp).map(each => each.name)] : null);
  const skillTitle = (name: string) => name === "alpacawork" ? t("update.page.appSkill")
    : SKILL_OFFERS.some(offer => offer.name === name) ? setup(`skills.items.${name}.title`) : null;
  // A skill reads as Recommended skills shows it: what it is for, then its name, the one that is in the skills folder.
  const items = [{ key: "app", title: t("update.page.app"), name: null },
    ...(targets ?? []).map(name => { const title = skillTitle(name); return { key: name, title: title ?? name, name: title ? name : null }; })];
  if (status.data === undefined && statusFailure.failed)
    return <ReadFailure what={t("update.loadError")} error={statusFailure.error} retry={statusFailure.retry} />;
  if (status.data === undefined) return <SettingPlaceholder><RegionSkeleton shape="settingRows" rows={4} /></SettingPlaceholder>;
  const TargetsHeading = nested ? "h5" : "h4";
  return <div data-settings-update={nested ? undefined : true} className="space-y-8">
    <div>
      <UpdateCard showCheck nested={nested} />
      {automatic !== null && <SettingList className="mt-3">
        <SettingRow id="automatic-update" label={nested ? t("update.automaticServer") : t("update.automatic")}>
          <Switch id="automatic-update" checked={automatic} disabled={sending || disabled}
            onCheckedChange={(enabled) => void setAutomaticUpdate(enabled)} />
        </SettingRow>
      </SettingList>}
    </div>
    <section>
      {/* They move together, so the version stands once, over them all. */}
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <TargetsHeading className={cn("m-0", SETTING_HEADING)}>{t("update.page.targets")}</TargetsHeading>
        <span data-update-targets-version className="text-sm whitespace-nowrap text-muted tabular-nums">
          {next ? <>{APP_VERSION}<TextMark className="mx-1"><Icon name="arrowRight" className="size-3" /></TextMark><span className="font-semibold text-ink">{next}</span></> : APP_VERSION}</span>
      </div>
      <p className="m-0 mt-1 text-sm text-muted [word-break:auto-phrase]">{t("update.page.targetsNote")}</p>
      {targets === null ? <SettingPlaceholder className="mt-2"><RegionSkeleton shape="settingRows" rows={3} /></SettingPlaceholder> : <SettingList as="ul" className="mt-2">
        {items.map(item => <li key={item.key} data-update-target={item.key}>
          <SettingRow id={`update-target-${item.key}`} group label={<span className="[word-break:auto-phrase]">{item.title}</span>}
            hint={item.name ? <code data-update-skill-name className="font-mono [overflow-wrap:anywhere]">{item.name}</code> : undefined} />
        </li>)}
      </SettingList>}
      <p className="m-0 mt-3 text-xs text-soft [word-break:auto-phrase]">{t("update.page.handEdits")}</p>
    </section>
  </div>;
}

function DesktopUpdateSettings() {
  const { t } = useTranslation("panels");
  const desktop = useDesktopUpdateState();
  const sending = useDesktopUpdateBusy();
  return <section data-desktop-update-section aria-labelledby="desktop-update-title">
    <h4 id="desktop-update-title" className="m-0 mb-3 text-base font-semibold">{t("update.desktop.title")}</h4>
    {desktop ? <>
      <DesktopUpdateCard desktop={desktop} sending={sending} />
      {desktop.supportsAutoInstall && <SettingList className="mt-3">
        <SettingRow id="automatic-desktop-update" label={t("update.desktop.automatic")}>
          <Switch id="automatic-desktop-update" checked={desktop.automatic} disabled={sending}
            onCheckedChange={(enabled) => void setDesktopAutomaticUpdate(enabled)} />
        </SettingRow>
      </SettingList>}
    </> : <SettingPlaceholder><RegionSkeleton shape="settingRows" rows={1} /></SettingPlaceholder>}
  </section>;
}

function DesktopUpdateCard({ desktop, sending }: { desktop: DesktopUpdateState; sending: boolean }) {
  const { card: state } = presentDesktopUpdate(desktop);
  const card = useDesktopCard(desktop.version, state);
  return <UpdateCardShell kind={state.kind} card={card} sending={sending} nested />;
}

function useDesktopCard(version: string, state: ReturnType<typeof presentDesktopUpdate>["card"]): Card {
  const { t } = useTranslation("panels");
  switch (state.kind) {
    case "current":
      return state.checkOverdue
        ? { tone: "info", title: t("update.card.checkOverdue"), from: null, to: version,
          action: { label: t("update.checkNow"), run: () => void checkForDesktopUpdate() } }
        : { tone: "ok", title: t("update.card.latest"), from: null, to: version };
    case "checking":
      return { tone: "busy", title: t("update.desktop.checking"), from: null, to: version };
    case "downloading":
      return { tone: "busy", title: t("update.card.preparing"), from: version, to: state.version };
    case "ready": {
      const download = state.wait === "download";
      const title = state.wait === "idle" ? t("update.desktop.autoIdle")
        : state.wait === "overdue" ? t("update.card.overdue") : t("update.card.available");
      return { tone: "new", title, from: version, to: state.version,
        body: state.wait === "overdue" ? t("update.desktop.overdueBody") : undefined,
        action: download ? { label: t("update.desktop.download"), run: () => void openDesktopUpdateDownload() }
          : { label: t("update.desktop.restartNow"), run: () => void applyDesktopUpdate() } };
    }
    case "failed": {
      const body = {
        "not-in-applications": t("update.desktop.notInApplications"),
        signature: t("update.desktop.signature"),
        disk: t("update.card.failedBody.disk"),
        other: t("update.card.failedBody.other"),
      };
      return { tone: "warn", title: t("update.card.failed"), from: state.version ? version : null, to: state.version ?? version,
        body: body[state.code], action: state.code === "not-in-applications" ? undefined
          : { label: t("update.retry"), run: () => void checkForDesktopUpdate() } };
    }
  }
}

/**
 * Where an update of this PC stands, as one card in every state: a mark of its tone (done, new, under way, needs the
 * person), a title saying the state, the versions from and to with the release notes, what to do or what happens next,
 * and its presses. Only the mark and the title take the warning colour; the words under them stay readable.
 */
type Card = { tone: "ok" | "new" | "busy" | "warn" | "info"; title: string; from: string | null; to: string; body?: string;
  action?: { label: string; run: () => void }; pause?: string };
function useCard(state: ReturnType<typeof useUpdatePresentation>["card"], checkOverdue: boolean): Card {
  const { t } = useTranslation("panels");
  const now = APP_VERSION;
  switch (state.kind) {
    case "current": return checkOverdue
      ? { tone: "info", title: t("update.card.checkOverdue"), from: null, to: now,
        action: { label: t("update.checkNow"), run: () => void checkForUpdate() } }
      : { tone: "ok", title: t("update.card.latest"), from: null, to: now };
    case "withdrawn": return { tone: "ok", title: t("update.card.latest"), from: null, to: now, body: t("update.card.withdrawn", { version: state.version }) };
    case "available":
    case "ready": {
      const { wait, ...candidate } = state;
      const blocked = candidate.requiresNoRuns && candidate.runs > 0;
      const manual = wait === "manual";
      const title = wait === "overdue" || wait === "overdue-runs" ? t("update.card.overdue")
        : wait === "runs" ? t("update.card.autoRuns", { count: state.runs })
        : manual ? t("update.card.available") : t("update.card.autoAway");
      const body = wait === "overdue-runs" ? t("update.card.overdueRuns", { count: state.runs })
        : manual && blocked ? t("update.card.afterRunsBody", { count: state.runs }) : undefined;
      return { tone: "new", title, from: now, to: state.version, body, pause: blocked ? state.version : undefined,
        action: blocked ? undefined : { label: t(manual ? "update.start" : "update.startNow"), run: () => void pressUpdate(candidate) } };
    }
    case "preparing": return { tone: "busy", title: t("update.card.preparing"), from: now, to: state.version };
    case "applying": return { tone: "busy", title: t("update.card.applying"), from: now, to: state.version, body: t("update.card.applyingBody") };
    case "recovering": return { tone: "busy", title: t("update.card.recovering"), from: now, to: state.version, body: t("update.card.applyingBody") };
    case "failed": return { tone: "warn", from: now, to: state.version,
      title: state.runConflict ? t("update.card.runsActive") : t("update.card.failed"),
      body: state.runConflict ? t("update.card.runsActiveBody", { count: state.runConflict.runs })
        : t(`update.card.failedBody.${state.category}`),
      action: { label: t("update.retry"), run: () => void retryUpdate(state) }, pause: state.runConflict ? state.version : undefined };
    case "attention": return { tone: "warn", title: t("update.card.attention"), from: now, to: state.version ?? "", body: t("update.card.attentionBody"),
      action: { label: t("update.continue"), run: () => void continueUpdate(state) } };
    case "reload": return { tone: "ok", title: t("update.card.done"), from: null, to: state.version ?? "", body: t("update.card.doneBody"),
      action: { label: t("update.reload"), run: () => reloadByRequest() } };
  }
}

const CARD_MARK: Record<Card["tone"], { icon: IconName; className: string }> = {
  ok: { icon: "check", className: "bg-[color:color-mix(in_oklab,var(--done)_14%,transparent)] text-done" },
  info: { icon: "info", className: "bg-[color:color-mix(in_oklab,var(--ink)_6%,transparent)] text-muted" },
  new: { icon: "arrowDown", className: "bg-[color:color-mix(in_oklab,var(--changed)_14%,transparent)] text-changed" },
  busy: { icon: "pending", className: "bg-[color:color-mix(in_oklab,var(--ink)_6%,transparent)] text-muted" },
  warn: { icon: "warn", className: "bg-[color:color-mix(in_oklab,var(--warn)_14%,transparent)] text-warn" },
};

/** `quiet`: nothing while there is nothing to do (the latest running), where the card stands beside other news. */
export function UpdateCard({ quiet = false, showCheck = false, nested = false }: { quiet?: boolean; showCheck?: boolean; nested?: boolean }) {
  const { t } = useTranslation("panels");
  const { card: state, checkOverdue } = useUpdatePresentation();
  const sending = useUpdateLocal((local) => local.sending);
  const card = useCard(state, showCheck && checkOverdue);
  if (quiet && (state.kind === "current" || state.kind === "withdrawn")) return null;
  const checkNotice = showCheck && checkOverdue && state.kind !== "current"
    ? <div className="col-span-full mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3 [grid-row:5]">
      <p className="m-0 text-sm text-muted">{t("update.card.checkOverdue")}</p>
      <Button variant="outline" disabled={sending} onClick={() => void checkForUpdate()}>{t("update.checkNow")}</Button>
    </div> : null;
  return <UpdateCardShell kind={state.kind} card={card} sending={sending} nested={nested}>{checkNotice}</UpdateCardShell>;
}

function UpdateCardShell({ kind, card, sending, nested, children }: {
  kind: string; card: Card; sending: boolean; nested: boolean; children?: ReactNode;
}) {
  const mark = CARD_MARK[card.tone];
  const Heading = nested ? "h5" : "h4";
  // One row carries the mark, the state with its versions, and the press, centred on each other: the mark on the two
  // lines boxed to their capitals and baseline, not on the card. What to do or what happens next reads under them.
  return <section data-update-card={kind} role="status" aria-live="polite"
    className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-4 rounded-box border border-line px-3 py-4 [grid-template-areas:'mark_head_press'_'._body_body'_'._steps_steps'] narrow:grid-cols-1 narrow:[grid-template-areas:'head'_'body'_'steps'_'press']">
    {/* On a phone the mark stands in the title's line, so the words keep the card's width. */}
    <span className={cn("grid size-9 place-items-center rounded-full [grid-area:mark] narrow:hidden", mark.className)}>
      <Icon name={mark.icon} className={cn("size-4.5", card.tone === "busy" && "animate-spin-slow")} strokeWidth={2.25} /></span>
    <div data-update-state className="contents">
      {/* Boxed to the title's capitals and the versions' baseline for the mark beside them; on a phone, where the mark
          stands in the title's line, the lines keep their whole height. */}
      <div className="cap-box [grid-area:head] narrow:[text-box:normal]"><Heading className={cn("m-0 text-base font-semibold [word-break:auto-phrase]", card.tone === "warn" && "text-warn")}>
        <TextMark className="me-2 hidden narrow:inline-grid"><span className={cn("grid size-6 place-items-center rounded-full", mark.className)}>
          <Icon name={mark.icon} className={cn("size-3.5", card.tone === "busy" && "animate-spin-slow")} strokeWidth={2.5} /></span></TextMark>{card.title}</Heading>
        {/* Running text, not a flex line, so the box above trims its last line and a wrapped line keeps its leading. */}
        <p className="m-0 mt-0.5 text-sm text-muted tabular-nums">
          {card.to && <span className="me-2 whitespace-nowrap">alpacawork {card.from ? <>{card.from}<TextMark className="mx-1"><Icon name="arrowRight" className="size-3.5" /></TextMark><span className="font-semibold text-ink">{card.to}</span></> : card.to}</span>}
          {card.to && <>{" "}<ReleaseNotes version={card.to} /></>}
        </p></div>
      {card.body && <p className="m-0 mt-3 text-sm text-muted [grid-area:body] [word-break:auto-phrase]">{card.body}</p>}
    </div>
    {/* Two presses (copy the pause, then retry) read as steps under the words that explain them. */}
    {card.pause && <div className="mt-3 flex flex-wrap items-center gap-2 [grid-area:steps] narrow:[&>*]:flex-1">
      <PauseInstruction version={card.pause} />{card.action && <CardPress card={card} sending={sending} />}</div>}
    {card.action && !card.pause && <div className="[grid-area:press] narrow:mt-4 narrow:[&>*]:w-full"><CardPress card={card} sending={sending} /></div>}
    {children}
  </section>;
}

/** A card's press: the way forward in ink, a step aside (put off) outlined; held while its answer is awaited. */
function CardPress({ card, sending }: { card: Card; sending: boolean }) {
  const action = card.action!;
  return <Button data-update-action className={BUSY_PRESS}
    aria-disabled={sending || undefined} onClick={() => { if (!sending) action.run(); }}>{action.label}</Button>;
}
