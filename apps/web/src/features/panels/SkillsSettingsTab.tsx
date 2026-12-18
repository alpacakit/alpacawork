import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { SKILL_OFFERS, type SkillJob, type SkillName } from "@alpacawork/contract";
import { Button } from "@/components/ui/button";
import { Icon, type IconName } from "@/components/ui/icon";
import { FieldError } from "@/components/ui/field";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { TextMark } from "@/components/ui/text-mark";
import { notify } from "@/lib/notify";
import { cn } from "@/lib/utils";
import { useSkillInstall, useSkillLatest, useSkills } from "@/data/skills";
import { formatCalendarDate } from "@/domain/time";
import { deriveSkillsSettingsView, type SkillBulkView, type SkillRowAction, type SkillRowFailure } from "@/domain/skill-version";
import { SkillOfferText } from "@/features/setup/SkillOfferRow";
import { FailureLine } from "@/features/setup/parts";
import { problemText } from "@/features/forms/problem-text";

const PANEL_INSET = "px-5 narrow:px-3.5";

const BULK_MARK: Record<SkillBulkView["kind"], { icon: IconName; className: string }> = {
  available: { icon: "arrowDown", className: "bg-[color:color-mix(in_oklab,var(--new)_14%,transparent)] text-new" },
  busy: { icon: "pending", className: "bg-[color:color-mix(in_oklab,var(--working)_14%,transparent)] text-working" },
  failed: { icon: "warn", className: "bg-[color:color-mix(in_oklab,var(--warn)_14%,transparent)] text-warn" },
  current: { icon: "check", className: "bg-[color:color-mix(in_oklab,var(--done)_14%,transparent)] text-done" },
};

/**
 * The skills setup offers, here to install one or bring them up to date at any time: a unified panel pairs a
 * bulk-update header strip with the skill list below so left/right edges stay on one axis across desktop and mobile.
 * Bundled skills ship with alpacawork and stay outside bulk updates. A press runs at once; nothing waits for a save.
 */
export function SkillsSettingsTab() {
  const { t } = useTranslation("panels");
  const { t: setup } = useTranslation("setup");
  const skills = useSkills();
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

  if (skills.isError) return <ReadFailure what={t("settings.tabs.skills")} error={skills.error} retry={() => void skills.refetch()} />;
  if (!skills.data) return <RegionSkeleton shape="skills" />;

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

  // While the bulk header leads updates or progress, keep row buttons outline so inactive actions never take primary fill.
  const hasBulkPrimary = view.bulk !== null && view.bulk.kind !== "current";

  const failureReasonText = (failed: SkillRowFailure, isUpdate: boolean) => {
    if (isUpdate && (failed.reason === "npm" || failed.reason === "other" || failed.reason === "timeout")) {
      return t(`settings.skills.updateReason.${failed.reason}`);
    }
    return setup(`skills.reason.${failed.reason}`);
  };

  return <div ref={rootRef} data-settings-skills>
    <p className="mt-0 mb-3 text-sm text-muted [word-break:auto-phrase]">{setup("skills.lead")}</p>
    {install.phase === "failed" && <FailureLine
      text={view.requestFailedForUpdate ? t("settings.skills.updateFailedRequest") : setup("skills.failedRequest")}
      detail={problemText(install.error)} />}
    <div className="overflow-hidden rounded-lg border border-line">
      {view.bulk && <SkillsBulkBar bulk={view.bulk} onRun={startBulk} onJump={jumpToSkill} />}
      <ul className="m-0 list-none p-0">
        {view.rows.map(row => {
          const { offer, status, bundled, latestAt, version, isUpdateContext, failed, incompleteUpdate, action } = row;
          const isInteractiveAction = action.kind === "update" || action.kind === "install" || action.kind === "retry";
          const passiveMultiPartVersion = !isInteractiveAction && !bundled && !(version.kind === "current" && status.installedAt);
          return <li key={offer.name} data-settings-skill={offer.name} data-skill-state={version.kind}
            className={cn("border-b border-line py-4 last:border-b-0 narrow:py-3.5", PANEL_INSET)}>
            <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-6 narrow:flex narrow:flex-col">
              <div className="col-start-1 row-start-1 min-w-0">
                <SkillOfferText offer={offer} />
              </div>
              {failed && <FieldError className="col-span-2 row-start-3 mt-2.5 mb-0 [overflow-wrap:anywhere] [word-break:auto-phrase] narrow:mt-2">
                {isUpdateContext
                  ? t(incompleteUpdate ? "settings.skills.updateFailedIncomplete" : "settings.skills.updateFailed", { reason: failureReasonText(failed, true) })
                  : setup("skills.failed", { reason: failureReasonText(failed, false) })}
                {failed.reason === "other" && failed.detail && <span className="block text-xs text-soft">{failed.detail}</span>}
              </FieldError>}
              {/* On desktop, contents places version info under the skill metadata and the single control in the right rail;
                  on phones, interactive rows pair versions beside the button on one line while passive rows lead with status. */}
              <div className={cn(
                "contents narrow:mt-2.5 narrow:flex",
                isInteractiveAction
                  ? "narrow:flex-nowrap narrow:items-center narrow:justify-between narrow:gap-x-3"
                  : "narrow:flex-wrap narrow:items-baseline narrow:gap-x-2.5 narrow:gap-y-1",
              )}>
                <div className={cn(
                  "col-start-1 row-start-2 mt-1.5 min-w-0 narrow:mt-0",
                  isInteractiveAction && "narrow:flex-1",
                  passiveMultiPartVersion && "narrow:basis-full",
                )}>
                  {bundled ? <span className="block text-xs text-soft [word-break:auto-phrase]">{t("settings.skills.withApp")}</span>
                    : <Versions installed={status.installed} installedAt={status.installedAt} latestAt={latestAt}
                      current={version.kind === "current"} behind={version.kind === "behind"}
                      incomplete={incompleteUpdate} checking={latest.isPending} />}
                </div>
                <div className={cn(
                  "col-start-2 row-start-1 row-span-2 shrink-0 self-center justify-self-end",
                  !isInteractiveAction && "narrow:order-first narrow:self-auto",
                )}>
                  <RowControl action={action} demotePrimary={hasBulkPrimary} onPress={() => startSingle(offer.name)} />
                </div>
              </div>
            </div>
          </li>;
        })}
      </ul>
    </div>
    <p className="mt-3 mb-0 text-xs text-soft [overflow-wrap:anywhere] [word-break:auto-phrase]">{setup("skills.where", { place: skills.data.place })}</p>
  </div>;
}

/**
 * Integrated bulk-update header band at the top of the skill panel: shares the exact horizontal inset of the skill rows
 * beneath it, aligns mark/heading/details/action on one shared CSS Grid across every state, and uses the panel divider
 * itself as the progress track while updates run.
 */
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

  return <section data-skills-bulk={bulk.kind} role="status" aria-live="polite"
    className={cn(
      "relative border-b border-line",
      PANEL_INSET,
      bulk.kind === "current" ? "py-2.5" : "py-3 narrow:py-2.5",
      bulk.kind === "failed" ? "bg-strain" : "bg-side",
    )}>
    <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2.5 [grid-template-areas:'mark_head_press'_'._body_press'] narrow:grid-cols-1 narrow:[grid-template-areas:'head'_'body'_'press']">
      {/* On desktop the status mark anchors column 1 aligned with the heading's cap-box; on phones it sits inline via TextMark. */}
      <span aria-hidden="true" className={cn("grid size-6 shrink-0 place-items-center rounded-full [grid-area:mark] narrow:hidden", mark.className)}>
        {icon}
      </span>
      <h4 className={cn(
        "cap-box m-0 min-w-0 text-sm tabular-nums [grid-area:head] [word-break:auto-phrase] narrow:[text-box:normal]",
        bulk.kind === "current" ? "font-medium text-ink" : "font-semibold",
        bulk.kind === "failed" ? "text-warn" : "text-ink",
      )}>
        <TextMark className="me-2 hidden narrow:inline-grid">
          <span className={cn("grid size-6 place-items-center rounded-full", mark.className)}>{icon}</span>
        </TextMark>
        {title}
      </h4>
      {bulk.kind === "available" && <div className="ms-3.5 justify-self-end [grid-area:press] narrow:ms-0 narrow:mt-2.5 narrow:w-full narrow:justify-self-stretch">
        <Button data-skills-update-all className="min-w-28 shrink-0 px-3 narrow:min-h-11 narrow:w-full" disabled={bulk.disabled}
          onClick={() => onRun(bulk.names)}>{t("settings.skills.updateAll")}</Button>
      </div>}
      {bulk.kind === "busy" && <p className="m-0 ms-3.5 min-w-0 justify-self-end text-xs text-muted [grid-area:press] [word-break:auto-phrase] narrow:ms-0 narrow:mt-1 narrow:justify-self-start narrow:[grid-area:body]">
        {setup(`skills.items.${bulk.currentName}.title`)}
      </p>}
      {bulk.kind === "failed" && <>
        <div className="mt-1.5 min-w-0 [grid-area:body] narrow:mt-2">
          <div data-skills-bulk-failed-list className="flex flex-wrap items-center gap-1.5">
            {bulk.failedNames.map(name => <Button key={name} variant="outline" type="button" data-skills-bulk-jump={name}
              className="min-h-0 gap-1 px-2 py-0.5 text-left text-xs font-medium whitespace-normal text-ink [overflow-wrap:anywhere] narrow:min-h-8"
              onClick={() => onJump(name)}>
              <span>{setup(`skills.items.${name}.title`)}</span>
              <TextMark className="text-muted"><Icon name="arrowDown" className="size-3" /></TextMark>
            </Button>)}
          </div>
          <p className="m-0 mt-1.5 text-xs text-muted [word-break:auto-phrase]">
            {t(`settings.skills.bulk.retryHint.${bulk.retryHint}`)}
          </p>
        </div>
        <div className="ms-3.5 justify-self-end [grid-area:press] narrow:ms-0 narrow:mt-2.5 narrow:w-full narrow:justify-self-stretch">
          <Button data-skills-update-all className="min-w-28 shrink-0 px-3 narrow:min-h-11 narrow:w-full" disabled={bulk.disabled}
            onClick={() => onRun(bulk.failedNames)}>{t("settings.skills.bulk.retryFailed", { count: bulk.failedNames.length })}</Button>
        </div>
      </>}
    </div>
    {bulk.kind === "busy" && <div aria-hidden="true" className="absolute inset-x-0 bottom-0 h-0.5 text-working bg-progress-track">
      <div className="h-full origin-left bg-working transition-transform duration-300 ease-out"
        style={{ transform: `scaleX(${bulk.progress})` }} />
    </div>}
  </section>;
}

function RowControl({ action, demotePrimary, onPress }: { action: SkillRowAction; demotePrimary: boolean; onPress: () => void }) {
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
  const variant = action.kind === "retry" || demotePrimary ? "outline" : "default";
  const label = action.kind === "retry"
    ? t("settings.skills.retry")
    : action.kind === "install"
      ? t("settings.skills.install")
      : t("settings.skills.update");
  return <Button data-skill-action variant={variant} className="min-w-24 shrink-0 px-3 narrow:min-h-11" disabled={action.disabled}
    onClick={onPress}>{label}</Button>;
}

/**
 * A GitHub skill's version status line, kept in the row's metadata flow: up-to-date skills show their single date without
 * repeating it; updatable skills pair the installed state with the latest date inline so the action column stays a
 * single control.
 */
function Versions({ installed, installedAt, latestAt, current, behind, incomplete, checking }: {
  installed: boolean; installedAt: string | null; latestAt: string | null; current: boolean; behind: boolean; incomplete: boolean; checking: boolean;
}) {
  const { t, i18n } = useTranslation("panels");
  const day = (iso: string) => t("settings.skills.versions.day", { date: formatCalendarDate(Date.parse(iso), Date.now(), i18n.language) });
  if (current && installedAt) {
    return <span className="block text-xs text-soft tabular-nums">{day(installedAt)}</span>;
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
  return <span className={cn(
    "flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-xs text-soft tabular-nums",
    installedLine && !showArrow && "narrow:flex-col",
  )}>
    {installedLine && <span className={cn("[word-break:auto-phrase]", incomplete && "font-medium text-warn")}>{installedLine}</span>}
    {installedLine && !showArrow && <span aria-hidden="true" className="text-soft narrow:hidden">·</span>}
    <span className={cn(showArrow && "inline-flex items-baseline gap-1.5", behind && latestAt && "font-semibold text-ink")}>
      {showArrow && <TextMark className="text-soft"><Icon name="arrowRight" className="size-3" /></TextMark>}
      <span>{latestLine}</span>
    </span>
  </span>;
}
