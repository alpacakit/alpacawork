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

const BULK_MARK: Record<SkillBulkView["kind"], { icon: IconName; className: string }> = {
  available: { icon: "arrowDown", className: "bg-[color:color-mix(in_oklab,var(--new)_14%,transparent)] text-new" },
  busy: { icon: "pending", className: "bg-[color:color-mix(in_oklab,var(--ink)_6%,transparent)] text-muted" },
  failed: { icon: "warn", className: "bg-[color:color-mix(in_oklab,var(--warn)_14%,transparent)] text-warn" },
  current: { icon: "check", className: "bg-[color:color-mix(in_oklab,var(--done)_14%,transparent)] text-done" },
};

/**
 * The skills setup offers, here to install one or bring them up to date at any time: a bulk-update bar appears above
 * the list whenever installed GitHub skills can be updated, are updating, or need failed updates retried, sharing the
 * same eligibility and install path as each row's individual action. One that comes with alpacawork has no version of
 * its own: it is replaced with alpacawork at each update, and stays outside bulk updates. A press runs at once;
 * nothing waits for a save.
 */
export function SkillsSettingsTab() {
  const { t } = useTranslation("panels");
  const { t: setup } = useTranslation("setup");
  const skills = useSkills();
  const latest = useSkillLatest();
  const { install, start, follow } = useSkillInstall();
  const bulkStarted = useRef(false);
  const notifiedJobId = useRef<string | null>(null);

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

  // While the bulk bar leads updates or progress, keep row buttons outline so inactive actions never take primary fill.
  const hasBulkPrimary = view.bulk !== null && view.bulk.kind !== "current";

  const failureReasonText = (failed: SkillRowFailure, isUpdate: boolean) => {
    if (isUpdate && (failed.reason === "npm" || failed.reason === "other" || failed.reason === "timeout")) {
      return t(`settings.skills.updateReason.${failed.reason}`);
    }
    return setup(`skills.reason.${failed.reason}`);
  };

  return <div data-settings-skills>
    <p className={cn("mt-0 text-sm text-muted [word-break:auto-phrase]", view.bulk ? "mb-4" : "mb-2")}>{setup("skills.lead")}</p>
    {view.bulk && <SkillsBulkBar bulk={view.bulk} onRun={startBulk} />}
    {install.phase === "failed" && <FailureLine
      text={view.requestFailedForUpdate ? t("settings.skills.updateFailedRequest") : setup("skills.failedRequest")}
      detail={problemText(install.error)} />}
    <ul className="m-0 list-none p-0">
      {view.rows.map(row => {
        const { offer, status, bundled, latestAt, version, isUpdateContext, failed, incompleteUpdate, action } = row;
        return <li key={offer.name} data-settings-skill={offer.name} data-skill-state={version.kind} className="border-b border-line py-5 last:border-b-0">
          <div className="grid grid-cols-[minmax(0,1fr)_10rem] items-start gap-x-6 narrow:grid-cols-1 narrow:gap-y-3">
            <div className="min-w-0">
              <SkillOfferText offer={offer} />
              {failed && <FieldError className="mt-2 mb-0 [overflow-wrap:anywhere]">
                {isUpdateContext
                  ? t(incompleteUpdate ? "settings.skills.updateFailedIncomplete" : "settings.skills.updateFailed", { reason: failureReasonText(failed, true) })
                  : setup("skills.failed", { reason: failureReasonText(failed, false) })}
                {failed.reason === "other" && failed.detail && <span className="block text-xs text-soft">{failed.detail}</span>}
              </FieldError>}
            </div>
            <div className="flex flex-col items-end gap-2 narrow:min-h-11 narrow:flex-row-reverse narrow:flex-nowrap narrow:items-center narrow:justify-between narrow:gap-x-4">
              <RowControl action={action} demotePrimary={hasBulkPrimary} onPress={() => startSingle(offer.name)} />
              {bundled ? <span className="min-w-0 text-end text-xs text-soft narrow:flex-1 narrow:text-start">{t("settings.skills.withApp")}</span>
                : <Versions installed={status.installed} installedAt={status.installedAt} latestAt={latestAt}
                  current={version.kind === "current"} behind={version.kind === "behind"}
                  incomplete={incompleteUpdate} checking={latest.isPending} />}
            </div>
          </div>
        </li>;
      })}
    </ul>
    <p className="mt-4 mb-0 text-xs text-soft [overflow-wrap:anywhere] [word-break:auto-phrase]">{setup("skills.where", { place: skills.data.place })}</p>
  </div>;
}

/**
 * Bulk-update summary card above the skill list, matching UpdateCardShell's visual language: circular tone mark on
 * desktop (inline TextMark on phones), concise status, a hairline compositor progress bar while running, failed skill
 * names on partial or full failure, and one primary action.
 */
function SkillsBulkBar({ bulk, onRun }: { bulk: SkillBulkView; onRun: (names: SkillName[]) => void }) {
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
  const action = bulk.kind === "available"
    ? { label: t("settings.skills.updateAll"), names: bulk.names, disabled: bulk.disabled }
    : bulk.kind === "failed"
      ? { label: t("settings.skills.bulk.retryFailed", { count: bulk.failedNames.length }), names: bulk.failedNames, disabled: bulk.disabled }
      : null;

  return <section data-skills-bulk={bulk.kind} role="status" aria-live="polite"
    className="relative mb-2 grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-4 overflow-hidden rounded-lg border border-line px-5 py-4 [grid-template-areas:'mark_head_press'] narrow:grid-cols-1 narrow:[grid-template-areas:'head'_'press']">
    <span aria-hidden="true" className={cn("grid size-9 place-items-center rounded-full [grid-area:mark] narrow:hidden", mark.className)}>
      <Icon name={mark.icon} className={cn("size-4.5", spinning && "animate-spin [animation-duration:1.4s]")} strokeWidth={2.25} />
    </span>
    <div className={cn("min-w-0 [grid-area:head]", bulk.kind !== "failed" && "cap-box narrow:[text-box:normal]")}>
      <h4 className={cn("m-0 text-base font-semibold tabular-nums [word-break:auto-phrase]", bulk.kind === "failed" && "text-warn")}>
        <TextMark className="me-2 hidden narrow:inline-grid">
          <span className={cn("grid size-6 place-items-center rounded-full", mark.className)}>
            <Icon name={mark.icon} className={cn("size-3.5", spinning && "animate-spin [animation-duration:1.4s]")} strokeWidth={2.5} />
          </span>
        </TextMark>
        {title}
      </h4>
      {bulk.kind === "busy" && <p className="m-0 mt-0.5 text-xs text-muted [word-break:auto-phrase]">
        {setup(`skills.items.${bulk.currentName}.title`)}
      </p>}
      {bulk.kind === "failed" && <>
        <div data-skills-bulk-failed-list className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {bulk.failedNames.map(name => <span key={name} className="rounded-sm bg-hover px-2 py-0.5 text-xs font-medium text-ink [overflow-wrap:anywhere]">
            {setup(`skills.items.${name}.title`)}
          </span>)}
        </div>
        <p className="m-0 mt-1.5 text-xs text-muted [word-break:auto-phrase]">
          {t(`settings.skills.bulk.retryHint.${bulk.retryHint}`)}
        </p>
      </>}
    </div>
    {action && <div className="[grid-area:press] narrow:mt-3 narrow:[&>*]:w-full">
      <Button data-skills-update-all className="min-w-28 narrow:min-h-11" disabled={action.disabled}
        onClick={() => onRun(action.names)}>{action.label}</Button>
    </div>}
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
    return <span className="inline-flex h-9 shrink-0 items-center gap-1 text-sm whitespace-nowrap text-done">
      <Icon name="check" className="size-4" />
      {action.label === "upToDate" ? t("settings.skills.upToDate") : setup("skills.installed")}
    </span>;
  }
  if (action.kind === "waiting") {
    return <span data-skill-waiting className="inline-flex h-9 shrink-0 items-center text-sm whitespace-nowrap text-soft">
      {t("settings.skills.waiting")}
    </span>;
  }
  if (action.kind === "installing") {
    return <span data-skill-working className="inline-flex h-9 shrink-0 items-center gap-1.5 text-sm font-medium whitespace-nowrap text-working">
      <Icon name="pending" className="size-4 animate-spin [animation-duration:1.4s]" />
      {action.mode === "update" ? t("settings.skills.updating") : t("settings.skills.installing")}
    </span>;
  }
  const variant = action.kind === "retry" || demotePrimary ? "outline" : "default";
  const label = action.kind === "retry"
    ? t("settings.skills.retry")
    : action.kind === "install"
      ? t("settings.skills.install")
      : t("settings.skills.update");
  return <Button data-skill-action variant={variant} className="min-w-24 shrink-0 narrow:min-h-11" disabled={action.disabled}
    onClick={onPress}>{label}</Button>;
}

/**
 * A GitHub skill's days, under its action: an up-to-date row shows its single date without repeating it; an updatable
 * row contrasts the installed day (or why it is unrecorded / incomplete) against the latest in ink; while the latest is
 * read or unavailable, that is shown instead.
 */
function Versions({ installed, installedAt, latestAt, current, behind, incomplete, checking }: {
  installed: boolean; installedAt: string | null; latestAt: string | null; current: boolean; behind: boolean; incomplete: boolean; checking: boolean;
}) {
  const { t, i18n } = useTranslation("panels");
  const day = (iso: string) => t("settings.skills.versions.day", { date: formatCalendarDate(Date.parse(iso), Date.now(), i18n.language) });
  if (current && installedAt) {
    return <span className="flex min-w-0 flex-col items-end gap-0.5 text-end text-xs text-soft tabular-nums narrow:flex-1 narrow:items-start narrow:text-start">
      <span>{day(installedAt)}</span>
    </span>;
  }
  const installedLine = !installed ? null
    : incomplete ? t("settings.skills.versions.incomplete")
    : installedAt ? t("settings.skills.versions.installed", { version: day(installedAt) })
    : latestAt ? t("settings.skills.versions.unknownInstalled")
    : null;
  return <span className="flex min-w-0 flex-col items-end gap-0.5 text-end text-xs text-soft tabular-nums narrow:flex-1 narrow:items-start narrow:text-start">
    {installedLine && <span className="text-balance [word-break:auto-phrase]">{installedLine}</span>}
    {latestAt ? <span className={cn(behind && "font-semibold text-ink")}>{t("settings.skills.versions.latest", { version: day(latestAt) })}</span>
      : <span>{checking ? t("settings.skills.versions.checking") : t("settings.skills.versions.unchecked")}</span>}
  </span>;
}
