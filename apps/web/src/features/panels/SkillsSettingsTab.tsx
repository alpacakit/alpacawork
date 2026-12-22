import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { SKILL_OFFERS, type SkillJob, type SkillName } from "@alpacawork/contract";
import { Button } from "@/components/ui/button";
import { Icon, type IconName } from "@/components/ui/icon";
import { ReadFailure, useReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { TextMark } from "@/components/ui/text-mark";
import { notify } from "@/lib/notify";
import { cn } from "@/lib/utils";
import { useSkillInstall, useSkillLatest, useSkills } from "@/data/skills";
import { formatCalendarDate } from "@/domain/time";
import { deriveSkillsSettingsView, type SkillBulkView, type SkillRowAction, type SkillRowFailure } from "@/domain/skill-version";
import { SettingList } from "@/components/settings/SettingList";
import { SettingPlaceholder } from "@/components/settings/SettingPlaceholder";
import { SETTING_ROW_SIZE, SettingRow } from "@/components/settings/SettingRow";
import { PARTED, SkillOfferAbout, SkillOfferTitle } from "@/features/setup/SkillOfferRow";
import { FailureLine } from "@/features/setup/parts";
import { problemText } from "@/features/forms/problem-text";

const BULK_MARK: Record<SkillBulkView["kind"], { icon: IconName; className: string }> = {
  available: { icon: "arrowDown", className: "bg-[color:color-mix(in_oklab,var(--new)_14%,transparent)] text-new" },
  busy: { icon: "pending", className: "bg-[color:color-mix(in_oklab,var(--working)_14%,transparent)] text-working" },
  failed: { icon: "warn", className: "bg-[color:color-mix(in_oklab,var(--warn)_14%,transparent)] text-warn" },
  current: { icon: "check", className: "bg-[color:color-mix(in_oklab,var(--done)_14%,transparent)] text-done" },
};

/**
 * The skills setup offers, here to install one or bring them up to date at any time: one list, its first row the bulk
 * update. Bundled skills ship with alpacawork and stay outside bulk updates. A press runs at once; nothing waits for a
 * save.
 */
export function SkillsSettingsTab() {
  const { t } = useTranslation("panels");
  const { t: setup } = useTranslation("setup");
  const skills = useSkills();
  const skillsFailure = useReadFailure(skills);
  const latest = useSkillLatest();
  const { install, start, follow } = useSkillInstall();
  const bulkStarted = useRef(false);
  const notifiedJobId = useRef<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  // An install still running when the page opens (started elsewhere, or before it was closed) is followed, not offered again.
  const server = skills.data?.job && !skills.data.job.finished ? skills.data.job : null;
  useEffect(() => { if (server && install.phase === "idle") void follow(server); }, [server?.id]);

  // Announce completion once when a bulk update started in this session finishes with no failures.
  useEffect(() => {
    if (install.phase === "failed") {
      bulkStarted.current = false;
      return;
    }
    if (install.phase !== "finished" || !bulkStarted.current) return;
    bulkStarted.current = false;
    if (notifiedJobId.current === install.job.id) return;
    if (!install.job.items.every(item => item.state === "done")) return;
    notifiedJobId.current = install.job.id;
    notify.success(t("settings.skills.bulk.updated", { count: install.job.items.length }));
  }, [install, t]);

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

  const startSingle = (name: SkillName) => {
    bulkStarted.current = false;
    void start([name]);
  };
  const startBulk = (names: SkillName[]) => {
    if (names.length === 0) return;
    bulkStarted.current = true;
    void start(names);
  };
  const jumpToSkill = (name: SkillName) => {
    const row = rootRef.current?.querySelector<HTMLElement>(`[data-settings-skill="${name}"]`);
    if (!row) return;
    row.scrollIntoView({ behavior: "smooth", block: "nearest" });
    row.querySelector<HTMLElement>("[data-skill-action]")?.focus({ preventScroll: true });
  };

  const failureReasonText = (failed: SkillRowFailure, isUpdate: boolean) => {
    if (isUpdate && (failed.reason === "npm" || failed.reason === "other" || failed.reason === "timeout")) {
      return t(`settings.skills.updateReason.${failed.reason}`);
    }
    return setup(`skills.reason.${failed.reason}`);
  };

  return <div ref={rootRef} data-settings-skills>
    {install.phase === "failed" && <FailureLine
      text={view.requestFailedForUpdate ? t("settings.skills.updateFailedRequest") : setup("skills.failedRequest")}
      detail={problemText(install.error)} />}
    <SettingList as="ul">
      {view.bulk && <li><SkillsBulkBar bulk={view.bulk} onRun={startBulk} onJump={jumpToSkill} /></li>}
      {view.rows.map(row => {
        const { offer, status, bundled, latestAt, version, isUpdateContext, failed, incompleteUpdate, action } = row;
        const versions = bundled ? <span className={cn(PARTED, "[word-break:auto-phrase]")}>{t("settings.skills.withApp")}</span>
          : <Versions installed={status.installed} installedAt={status.installedAt} latestAt={latestAt}
            current={version.kind === "current"} behind={version.kind === "behind"}
            incomplete={incompleteUpdate} checking={latest.isPending} />;
        return <li key={offer.name} data-settings-skill={offer.name} data-skill-state={version.kind}>
          <SettingRow id={`skill-${offer.name}`} group layout="drop"
            label={<SkillOfferTitle offer={offer} />}
            hint={<SkillOfferAbout offer={offer} detail={versions} />}
            error={failed && <span className="block [overflow-wrap:anywhere] [word-break:auto-phrase]">
              {isUpdateContext
                ? t(incompleteUpdate ? "settings.skills.updateFailedIncomplete" : "settings.skills.updateFailed", { reason: failureReasonText(failed, true) })
                : setup("skills.failed", { reason: failureReasonText(failed, false) })}
              {failed.reason === "other" && failed.detail && <span className="block text-xs text-soft">{failed.detail}</span>}
            </span>}>
            <RowControl action={action} onPress={() => startSingle(offer.name)} />
          </SettingRow>
        </li>;
      })}
    </SettingList>
    <p className="mt-3 mb-0 text-xs text-soft [overflow-wrap:anywhere] [word-break:auto-phrase]">{setup("skills.where", { place: skills.data.place })}</p>
  </div>;
}

/** The list's first row: where bulk updating stands, its one press, and while updates run, their progress. */
function SkillsBulkBar({ bulk, onRun, onJump }: {
  bulk: SkillBulkView;
  onRun: (names: SkillName[]) => void;
  onJump: (name: SkillName) => void;
}) {
  const { t } = useTranslation("panels");
  const { t: setup } = useTranslation("setup");
  const mark = BULK_MARK[bulk.kind];
  const spinning = bulk.kind === "busy";
  const title = bulk.kind === "available"
    ? t("settings.skills.bulk.available", { count: bulk.count })
    : bulk.kind === "busy"
      ? t("settings.skills.bulk.updating", { done: bulk.done, total: bulk.total })
      : bulk.kind === "current"
        ? t("settings.skills.bulk.current")
        : bulk.doneCount > 0
          ? t("settings.skills.bulk.partialFailed", { done: bulk.doneCount, failed: bulk.failedCount })
          : t("settings.skills.bulk.allFailed", { count: bulk.failedCount });
  const icon = <Icon name={mark.icon} className={cn("size-3.5", spinning && "animate-spin [animation-duration:1.4s]")} strokeWidth={2.5} />;

  // With one update the row below has the press; the bar only says there is one.
  const all = bulk.kind === "available" && bulk.count > 1;
  return <section data-skills-bulk={bulk.kind} role="status" aria-live="polite"
    className={cn("relative grid content-center grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 py-2 narrow:grid-cols-1", SETTING_ROW_SIZE,
      // A failed update takes the warning ground, set in from the list's frame as a pressed row's is.
      bulk.kind === "failed" ? "mx-1 my-1 rounded-sm bg-strain px-2" : "row-inset")}>
    <h3 className={cn("m-0 min-w-0 text-base font-normal tabular-nums [word-break:auto-phrase]", bulk.kind === "failed" ? "col-span-full text-warn" : "text-ink")}>
      <TextMark className="me-2"><span className={cn("grid size-6 place-items-center rounded-full", mark.className)}>{icon}</span></TextMark>
      {title}
    </h3>
    {all && <div className="narrow:mt-2">
      <Button data-skills-update-all className="min-w-28 narrow:w-full" disabled={bulk.disabled}
        onClick={() => onRun(bulk.names)}>{t("settings.skills.updateAll")}</Button>
    </div>}
    {bulk.kind === "busy" && <p className="m-0 min-w-0 text-sm text-muted [word-break:auto-phrase]">
      {setup(`skills.items.${bulk.currentName}.title`)}
    </p>}
    {/* A failure says which and why before the press that tries them again. */}
    {bulk.kind === "failed" && <>
      <div className="col-span-full mt-2 min-w-0">
        <div data-skills-bulk-failed-list className="flex flex-wrap items-center gap-2">
          {bulk.failedNames.map(name => <Button key={name} variant="outline" type="button" data-skills-bulk-jump={name}
            className="min-h-0 gap-1 px-2 py-0.5 text-left text-sm whitespace-normal text-ink [overflow-wrap:anywhere]"
            onClick={() => onJump(name)}>
            <span>{setup(`skills.items.${name}.title`)}</span>
            <TextMark className="text-muted"><Icon name="arrowDown" className="size-3" /></TextMark>
          </Button>)}
        </div>
        <p className="m-0 mt-2 text-sm text-muted [word-break:auto-phrase]">
          {t(`settings.skills.bulk.retryHint.${bulk.retryHint}`)}
        </p>
      </div>
      <div className="col-span-full mt-2 flex justify-end">
        <Button data-skills-update-all className="min-w-28 narrow:w-full" disabled={bulk.disabled}
          onClick={() => onRun(bulk.failedNames)}>{t("settings.skills.bulk.retryFailed", { count: bulk.failedNames.length })}</Button>
      </div>
    </>}
    {bulk.kind === "busy" && <div aria-hidden="true" className="absolute inset-x-0 bottom-0 h-0.5 text-working bg-progress-track">
      <div className="h-full origin-left bg-working transition-transform duration-300 ease-out"
        style={{ transform: `scaleX(${bulk.progress})` }} />
    </div>}
  </section>;
}

/** A row's press or state. Its button is outlined: only the bulk update is filled. */
function RowControl({ action, onPress }: { action: SkillRowAction; onPress: () => void }) {
  const { t } = useTranslation("panels");
  const { t: setup } = useTranslation("setup");
  if (action.kind === "done") {
    return <span className="inline-flex shrink-0 items-baseline gap-1 text-sm font-medium whitespace-nowrap text-done">
      <TextMark><Icon name="check" className="size-4" /></TextMark>
      {action.label === "upToDate" ? t("settings.skills.upToDate") : setup("skills.installed")}
    </span>;
  }
  if (action.kind === "waiting") {
    return <span data-skill-waiting className="inline-flex shrink-0 items-baseline text-sm whitespace-nowrap text-soft">
      {t("settings.skills.waiting")}
    </span>;
  }
  if (action.kind === "installing") {
    return <span data-skill-working className="inline-flex shrink-0 items-baseline gap-1.5 text-sm font-medium whitespace-nowrap text-working">
      <TextMark><Icon name="pending" className="size-4 animate-spin [animation-duration:1.4s]" /></TextMark>
      {action.mode === "update" ? t("settings.skills.updating") : t("settings.skills.installing")}
    </span>;
  }
  const label = action.kind === "retry"
    ? t("settings.skills.retry")
    : action.kind === "install"
      ? t("settings.skills.install")
      : t("settings.skills.update");
  return <Button data-skill-action variant="outline" className="min-w-24 shrink-0 px-3" disabled={action.disabled}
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
    <span className={cn(PARTED, latestClass)}>{latestLine}</span>
  </>;
}
