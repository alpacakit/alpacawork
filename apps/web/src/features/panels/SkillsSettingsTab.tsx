import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SKILL_OFFERS, type SkillJob, type SkillName } from "@alpacawork/contract";
import { Button } from "@/components/ui/button";
import { DisclosureBody } from "@/components/ui/disclosure";
import { FieldError, FieldHint } from "@/components/ui/field";
import { Icon, type IconName } from "@/components/ui/icon";
import { ReadFailure, useReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton, useHoldsOpening } from "@/components/ui/skeleton";
import { SummaryGrid } from "@/components/ui/summary-grid";
import { TextMark } from "@/components/ui/text-mark";
import { notify } from "@/lib/notify";
import { cn } from "@/lib/utils";
import { useSkillInstall, useSkillLatest, useSkills } from "@/data/skills";
import { formatCalendarDate } from "@/domain/time";
import { deriveSkillsSettingsView, type SkillBulkView, type SkillGroup, type SkillOfferEntry, type SkillRowAction, type SkillRowView } from "@/domain/skill-version";
import { SettingOpenRow } from "@/components/settings/SettingOpenRow";
import { SettingPlaceholder } from "@/components/settings/SettingPlaceholder";
import { SETTING_ROW_SIZE } from "@/components/settings/SettingRow";
import { SettingSection } from "@/components/settings/SettingSection";
import { hasMore, PARTED, PARTS, SkillOfferTitle, SkillToolNote } from "@/features/setup/SkillOfferRow";
import { FailureLine } from "@/features/setup/parts";
import { problemText } from "@/features/forms/problem-text";

/** What bulk updating says of itself: how far it is, or what failed. An offer to start is the heading's press alone. */
type BulkProgress = Exclude<SkillBulkView, { kind: "available" }>;
/** What asks for a press first, then what can be added, then what is in place. */
const GROUPS: readonly SkillGroup[] = ["update", "install", "installed"];

const BULK_MARK: Record<BulkProgress["kind"], { icon: IconName; className: string }> = {
  busy: { icon: "pending", className: "bg-[color:color-mix(in_oklab,var(--working)_14%,transparent)] text-working" },
  failed: { icon: "warn", className: "bg-[color:color-mix(in_oklab,var(--warn)_14%,transparent)] text-warn" },
};

/**
 * The skills setup offers, here to install one or bring them up to date at any time, grouped by what a person comes
 * for; a group with nothing in it is not shown. Bundled skills ship with alpacawork and stay outside bulk updates. A press runs at once; nothing waits for a
 * save.
 */
export function SkillsSettingsTab() {
  const { t } = useTranslation("panels");
  const { t: setup } = useTranslation("setup");
  const skills = useSkills();
  const skillsFailure = useReadFailure(skills);
  const latest = useSkillLatest();
  // The newest versions sort the skills into their groups.
  useHoldsOpening(latest.isPending);
  const { install, start, follow } = useSkillInstall();
  const started = useRef<"install" | "update" | null>(null);
  const notifiedJobId = useRef<string | null>(null);

  // An install still running when the page opens (started elsewhere, or before it was closed) is followed, not offered again.
  const server = skills.data?.job && !skills.data.job.finished ? skills.data.job : null;
  useEffect(() => { if (server && install.phase === "idle") void follow(server); }, [server?.id]);

  // Announce once that what was started here finished with no failures: its rows move to another group, out of sight on a phone.
  useEffect(() => {
    if (install.phase === "failed") {
      started.current = null;
      return;
    }
    if (install.phase !== "finished" || !started.current) return;
    const mode = started.current, { items } = install.job;
    started.current = null;
    if (notifiedJobId.current === install.job.id) return;
    if (!items.every(item => item.state === "done")) return;
    notifiedJobId.current = install.job.id;
    notify.success(items.length === 1
      ? t(`settings.skills.finished.${mode}`, { name: setup(`skills.items.${items[0]!.name}.title`) })
      : t("settings.skills.bulk.updated", { count: items.length }));
  }, [install, t, setup]);

  if (!skills.data && skillsFailure.failed) return <ReadFailure what={t("settings.skills.loadError")} error={skillsFailure.error} retry={skillsFailure.retry} />;
  if (!skills.data) return <SettingPlaceholder><RegionSkeleton shape="settingRows" rows={3} /></SettingPlaceholder>;

  // The server's last job, finished too: a failure outlives reopening the page.
  const job: SkillJob | null = install.phase === "running" || install.phase === "finished" ? install.job : skills.data.job ?? null;
  const sendingNames = install.phase === "sending" ? install.names : null;
  const busy = install.phase === "running" || install.phase === "sending" || !!server;
  const view = deriveSkillsSettingsView({
    offers: SKILL_OFFERS,
    statuses: skills.data.skills,
    latest: latest.data?.skills ?? null,
    job,
    sendingNames,
    failedRequestNames: install.phase === "failed" ? install.names : null,
    busy,
  });

  const run = (names: SkillName[], mode: "install" | "update") => {
    started.current = mode;
    void start(names);
  };
  const update = (names: SkillName[]) => run(names, "update");

  return <div data-settings-skills>
    {install.phase === "failed" && <FailureLine
      text={view.requestFailedForUpdate ? t("settings.skills.updateFailedRequest") : setup("skills.failedRequest")}
      detail={problemText(install.error)} />}
    {GROUPS.map(group => {
      const rows = view.rows.filter(row => row.group === group);
      // Several at once are one press on the group's heading; a single one has the press on its row.
      const bulk = group === "update" ? view.bulk : null;
      const progress = bulk && bulk.kind !== "available" ? bulk : null;
      if (rows.length === 0 && !progress) return null;
      return <SettingSection key={group} id={`settings-skills-${group}`}
        title={t(`settings.skills.groups.${group}`)}
        action={bulk?.kind === "available" && bulk.count > 1 && <Button data-skills-update-all className="min-w-28" disabled={bulk.disabled}
          onClick={() => update(bulk.names)}>{t("settings.skills.updateAll")}</Button>}>
        {progress && <SkillsBulkBar bulk={progress} onRun={update} />}
        {rows.map(row => <SkillRow key={row.offer.name} row={row} checking={latest.isPending} onPress={() => run([row.offer.name], row.isUpdateContext ? "update" : "install")} />)}
      </SettingSection>;
    })}
    <p className="mt-3 mb-0 text-xs text-soft [overflow-wrap:anywhere] [word-break:auto-phrase]">{setup("skills.where", { place: skills.data.place })}</p>
  </div>;
}

/**
 * One skill: its name, one line of what its group is read for (what it does, to choose it; which versions, to update
 * it; which skill, once it is in) and its press. The rest opens under it.
 */
function SkillRow({ row, checking, onPress }: { row: SkillRowView; checking: boolean; onPress: () => void }) {
  const { t } = useTranslation("panels");
  const { t: setup } = useTranslation("setup");
  const [open, setOpen] = useState(false);
  const { offer, status, bundled, latestAt, version, group, failed, isUpdateContext, incompleteUpdate } = row;
  const title = setup(`skills.items.${offer.name}.title`), body = `skill-${offer.name}-details`;
  const versions = bundled ? <span className="[word-break:auto-phrase]">{t("settings.skills.withApp")}</span>
    : <Versions installed={status.installed} installedAt={status.installedAt} latestAt={latestAt}
      current={version.kind === "current"} behind={version.kind === "behind"} incomplete={incompleteUpdate} checking={checking} />;
  const reason = failed && (isUpdateContext && (failed.reason === "npm" || failed.reason === "other" || failed.reason === "timeout")
    ? t(`settings.skills.updateReason.${failed.reason}`) : setup(`skills.reason.${failed.reason}`));
  // Versions are read to update a skill. An installed one whose latest could not be read says so without being opened: it may be behind.
  const versionsInRow = group === "update" || (group === "installed" && !bundled && version.kind === "installed");
  return <div data-settings-skill={offer.name} data-skill-state={version.kind}>
    <SettingOpenRow drop={row.action.kind !== "done"} control={<RowControl action={row.action} onPress={onPress} />}
      toggle={{ open, onToggle: () => setOpen(value => !value), controls: body,
        label: t(open ? "settings.skills.details.close" : "settings.skills.details.open", { name: title }) }}
      note={<>
        <FieldHint className="mt-type-close">{group === "install" ? setup(`skills.items.${offer.name}.what`)
          : <span className={PARTS}>
            <code className="font-mono [overflow-wrap:anywhere]">{offer.name}</code>
            {versionsInRow && versions}
          </span>}</FieldHint>
        {/* Installing runs at once, so what else it puts on the PC is said before the press. */}
        {group === "install" && "tool" in offer && <FieldHint className="mt-type-close text-xs text-soft"><SkillToolNote offer={offer} /></FieldHint>}
        {failed && <FieldError className="mt-type-close"><span className="block [overflow-wrap:anywhere] [word-break:auto-phrase]">
          {isUpdateContext
            ? t(incompleteUpdate ? "settings.skills.updateFailedIncomplete" : "settings.skills.updateFailed", { reason })
            : setup("skills.failed", { reason })}
          {failed.reason === "other" && failed.detail && <span className="block text-xs text-soft">{failed.detail}</span>}
        </span></FieldError>}
      </>}>
      <SkillOfferTitle offer={offer} />
    </SettingOpenRow>
    <DisclosureBody id={body} open={open} release>
      <SkillDetails offer={offer} versions={versionsInRow ? null : versions} described={group === "install"} />
    </DisclosureBody>
  </div>;
}

/** What an opened skill says beyond its row (`versions` null: the row says them): the rest of what it does, then which skill, where from and which version. */
function SkillDetails({ offer, versions, described }: { offer: SkillOfferEntry; versions: ReactNode; described: boolean }) {
  const { t } = useTranslation("panels");
  const { t: setup } = useTranslation("setup");
  const words = [!described && setup(`skills.items.${offer.name}.what`), hasMore(offer.name) && setup(`skills.items.${offer.name}.more`)];
  return <div className="row-inset pb-3 text-sm text-muted">
    {words.map((text, at) => text && <p key={at} className="m-0 mb-2 max-w-prose [word-break:auto-phrase]">{text}</p>)}
    <SummaryGrid stackOnNarrow className="my-0 gap-y-1.5">
      {described && <><dt>{t("settings.skills.details.name")}</dt><dd><code className="font-mono [overflow-wrap:anywhere]">{offer.name}</code></dd></>}
      {offer.from.kind === "repo" && <><dt>{t("settings.skills.details.source")}</dt>
        <dd>GitHub <a className="inline-link [overflow-wrap:anywhere]" href={`https://github.com/${offer.from.repo}`} target="_blank" rel="noreferrer">{offer.from.repo}</a></dd></>}
      {versions && <><dt>{t(offer.from.kind === "bundled" ? "settings.skills.details.update" : "settings.skills.details.version")}</dt><dd><span className={PARTS}>{versions}</span></dd></>}
      {!described && "tool" in offer && <><dt>{t("settings.skills.details.tool")}</dt><dd><SkillToolNote offer={offer} /></dd></>}
    </SummaryGrid>
  </div>;
}

/**
 * The update group's first row while updates run or after some failed: how many are done, or how many failed and, for
 * several, the one press that tries them again. Which ones, and why, is on the rows right under it.
 */
function SkillsBulkBar({ bulk, onRun }: { bulk: BulkProgress; onRun: (names: SkillName[]) => void }) {
  const { t } = useTranslation("panels");
  const mark = BULK_MARK[bulk.kind];
  const title = bulk.kind === "busy"
    ? t("settings.skills.bulk.updating", { done: bulk.done, total: bulk.total })
    : bulk.doneCount > 0
      ? t("settings.skills.bulk.partialFailed", { done: bulk.doneCount, failed: bulk.failedCount })
      : t("settings.skills.bulk.allFailed", { count: bulk.failedCount });
  return <div data-skills-bulk={bulk.kind} role="status" aria-live="polite"
    className={cn("relative row-inset flex flex-wrap items-center gap-x-4 gap-y-2", SETTING_ROW_SIZE)}>
    <h3 className={cn("m-0 min-w-0 flex-1 text-base font-normal tabular-nums [word-break:auto-phrase]", bulk.kind === "failed" ? "text-warn" : "text-ink")}>
      <TextMark className="me-2"><span className={cn("grid size-6 place-items-center rounded-full", mark.className)}>
        <Icon name={mark.icon} className={cn("size-3.5", bulk.kind === "busy" && "animate-spin-slow")} strokeWidth={2.5} /></span></TextMark>
      {title}
    </h3>
    {bulk.kind === "failed" && bulk.failedCount > 1 && <Button data-skills-update-all className="min-w-28 narrow:w-full" disabled={bulk.disabled}
      onClick={() => onRun(bulk.failedNames)}>{t("settings.skills.bulk.retryFailed", { count: bulk.failedCount })}</Button>}
    {bulk.kind === "busy" && <div aria-hidden="true" className="absolute inset-x-0 bottom-0 h-0.5 text-working bg-progress-track">
      <div className="h-full origin-left bg-working transition-transform duration-(--motion-slow) ease-out"
        style={{ transform: `scaleX(${bulk.progress})` }} />
    </div>}
  </div>;
}

/** A row's press or state. Its button is outlined: only the bulk update is filled. */
function RowControl({ action, onPress }: { action: SkillRowAction; onPress: () => void }) {
  const { t } = useTranslation("panels");
  if (action.kind === "done") {
    // The group's heading already says it is installed.
    return action.label === "upToDate" && <span className="inline-flex shrink-0 items-baseline gap-1 text-sm font-medium whitespace-nowrap text-done">
      <TextMark><Icon name="check" className="size-4" /></TextMark>
      {t("settings.skills.upToDate")}
    </span>;
  }
  if (action.kind === "waiting") {
    return <span data-skill-waiting className="inline-flex shrink-0 items-baseline text-sm whitespace-nowrap text-soft">
      {t("settings.skills.waiting")}
    </span>;
  }
  if (action.kind === "installing") {
    return <span data-skill-working className="inline-flex shrink-0 items-baseline gap-1.5 text-sm font-medium whitespace-nowrap text-working">
      <TextMark><Icon name="pending" className="size-4 animate-spin-slow" /></TextMark>
      {action.mode === "update" ? t("settings.skills.updating") : t("settings.skills.installing")}
    </span>;
  }
  const label = action.kind === "retry"
    ? t("settings.skills.retry")
    : action.kind === "install"
      ? t("settings.skills.install")
      : t("settings.skills.update");
  return <Button data-skill-action variant="outline" className="min-w-28 shrink-0 px-3" disabled={action.disabled}
    onClick={onPress}>{label}</Button>;
}

/**
 * A GitHub skill's versions, in the row's small print: up-to-date skills show their single date without repeating it;
 * updatable ones pair the installed state with the latest date.
 */
function Versions({ installed, installedAt, latestAt, current, behind, incomplete, checking }: {
  installed: boolean; installedAt: string | null; latestAt: string | null; current: boolean; behind: boolean; incomplete: boolean; checking: boolean;
}) {
  const { t, i18n } = useTranslation("panels");
  const day = (iso: string) => t("settings.skills.versions.day", { date: formatCalendarDate(Date.parse(iso), Date.now(), i18n.language) });
  if (current && installedAt) {
    return <span className={cn(PARTED, "tabular-nums")}>{day(installedAt)}</span>;
  }
  const installedLine = !installed ? null
    : incomplete ? t("settings.skills.versions.incomplete")
    : installedAt ? t("settings.skills.versions.installed", { version: day(installedAt) })
    : latestAt ? t("settings.skills.versions.unknownInstalled")
    : null;
  const latestLine = latestAt
    ? t("settings.skills.versions.latest", { version: day(latestAt) })
    : checking ? t("settings.skills.versions.checking") : t("settings.skills.versions.unchecked");
  const showArrow = Boolean(installedLine && latestAt && behind && installedAt && !incomplete);
  const installedClass = cn("tabular-nums [word-break:auto-phrase]", incomplete && "font-medium text-warn");
  const latestClass = cn("tabular-nums", behind && latestAt && "font-semibold text-ink");
  // An update's two dates stand as one part; the arrow ends the first, so a line never starts with it.
  if (showArrow) return <span className={cn(PARTED, "flex min-w-0 flex-wrap items-baseline gap-x-1")}>
    <span className={installedClass}>{installedLine}<TextMark className="ms-1 text-soft"><Icon name="arrowRight" className="size-3" /></TextMark></span>
    <span className={latestClass}>{latestLine}</span>
  </span>;
  return <>
    {installedLine && <span className={cn(PARTED, installedClass)}>{installedLine}</span>}
    <span className={PARTED}><span className={latestClass}>{latestLine}</span></span>
  </>;
}
