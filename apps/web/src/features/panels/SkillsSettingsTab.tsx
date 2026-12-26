import { useEffect, useRef, useState, type ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { SKILL_OFFERS, type SkillJob, type SkillName, type SkillPress } from "@alpacawork/contract";
import { Button } from "@/components/ui/button";
import { ConsequenceNote } from "@/components/ui/consequence-note";
import { Dialog, DialogBody, DialogClose, DialogContent, DialogFooter, DialogHeading } from "@/components/ui/dialog";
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
import { asksToReplace, deriveSkillsSettingsView, type SkillBulkView, type SkillGroup, type SkillRowView } from "@/domain/skill-version";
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
 * for; a group with nothing in it is not shown. A press runs at once, except one that replaces files which
 * may be the person's own, which asks first; nothing waits for a save.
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
  const started = useRef(false);
  const notifiedJobId = useRef<string | null>(null);
  const [kept, setKept] = useState<ReadonlyMap<SkillName, SkillGroup>>(new Map());
  const [replacing, setReplacing] = useState<Replacing | null>(null);

  // An install still running when the page opens (started elsewhere, or before it was closed) is followed, not offered again.
  const server = skills.data?.job && !skills.data.job.finished ? skills.data.job : null;
  useEffect(() => { if (server && install.phase === "idle") void follow(server); }, [server?.id]);

  // Announce once that what was started here finished with no failures: an installed skill's row moves to another group, out of sight on a phone.
  useEffect(() => {
    if (install.phase !== "finished" || !started.current) return;
    const { press, items } = install.job;
    started.current = false;
    if (notifiedJobId.current === install.job.id) return;
    if (!items.every(item => item.state === "done")) return;
    notifiedJobId.current = install.job.id;
    notify.success(items.length === 1
      ? t(`settings.skills.press.${press}.finished`, { name: setup(`skills.items.${items[0]!.name}.title`) })
      : t("settings.skills.bulk.updated", { count: items.length }));
  }, [install, t, setup]);

  if (!skills.data && skillsFailure.failed) return <ReadFailure what={t("settings.skills.loadError")} error={skillsFailure.error} retry={skillsFailure.retry} />;
  if (!skills.data) return <SettingPlaceholder><RegionSkeleton shape="settingRows" rows={3} /></SettingPlaceholder>;

  const { place } = skills.data;
  // The server's last job, finished too: a failure outlives reopening the page.
  const job: SkillJob | null = install.phase === "running" || install.phase === "finished" ? install.job : skills.data.job ?? null;
  const view = deriveSkillsSettingsView({
    offers: SKILL_OFFERS,
    statuses: skills.data.skills,
    latest: latest.data?.skills ?? null,
    job,
    sending: install.phase === "sending" ? install.asked : null,
    busy: install.phase === "running" || install.phase === "sending" || !!server,
    kept,
  });

  const run = (names: SkillName[], press: SkillPress) => {
    started.current = true;
    setKept(before => new Map([...before, ...view.rows.filter(row => row.status.installed && names.includes(row.offer.name))
      .map(row => [row.offer.name, row.group] as const)]));
    void start({ press, names });
  };
  const press = (row: SkillRowView) => {
    if (asksToReplace(row)) setReplacing({ name: row.offer.name, press: row.press });
    else if (row.press) run([row.offer.name], row.press);
  };
  const update = (names: SkillName[]) => run(names, "update");

  return <div data-settings-skills>
    {install.phase === "failed" && <FailureLine
      text={t(`settings.skills.press.${install.press}.notStarted`)}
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
        {rows.map(row => <SkillRow key={row.offer.name} row={row} place={place} checking={latest.isPending} onPress={() => press(row)} />)}
      </SettingSection>;
    })}
    <p className="mt-3 mb-0 text-xs text-soft [overflow-wrap:anywhere] [word-break:auto-phrase]">{setup("skills.where", { place })}</p>
    {replacing && <ReplaceDialog press={replacing.press} folder={`${place}/${replacing.name}`} title={setup(`skills.items.${replacing.name}.title`)}
      onClose={() => setReplacing(null)} onConfirm={() => { setReplacing(null); run([replacing.name], replacing.press); }} />}
  </div>;
}

type Replacing = { name: SkillName; press: "takeOver" | "update" };

/** Asks before files that may be the person's own are replaced: which folder's content goes, and what follows from it. */
function ReplaceDialog({ press, folder, title, onClose, onConfirm }: { press: Replacing["press"]; folder: string; title: string; onClose: () => void; onConfirm: () => void }) {
  const { t } = useTranslation("panels");
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent data-skill-replace={press}>
      <DialogHeading title={<span className="[word-break:auto-phrase]">{t(`settings.skills.replace.${press}.title`, { name: title })}</span>} />
      <DialogBody>
        <p className="m-0 text-sm text-muted [word-break:auto-phrase]">{t(`settings.skills.replace.${press}.body`)}</p>
        <ConsequenceNote><Trans t={t} i18nKey={`settings.skills.replace.${press}.replaces`} values={{ folder }}
          components={{ folder: <code className="font-mono [overflow-wrap:anywhere]" /> }} /></ConsequenceNote>
        <DialogFooter>
          <DialogClose asChild><Button variant="outline">{t("settings.skills.replace.cancel")}</Button></DialogClose>
          <Button data-skill-replace-confirm onClick={onConfirm}>{t(`settings.skills.replace.${press}.confirm`)}</Button>
        </DialogFooter>
      </DialogBody>
    </DialogContent>
  </Dialog>;
}

/**
 * One skill: its name, one line of what its group is read for (what it does, to choose it; which skill and how it
 * stands, once it is in) and its press. The rest opens under it.
 */
function SkillRow({ row, place, checking, onPress }: { row: SkillRowView; place: string; checking: boolean; onPress: () => void }) {
  const { t } = useTranslation("panels");
  const { t: setup } = useTranslation("setup");
  const [open, setOpen] = useState(false);
  const { offer, group, state, press, failed, incompleteUpdate } = row;
  const title = setup(`skills.items.${offer.name}.title`), body = `skill-${offer.name}-details`;
  const reason = failed && (press !== "install" && (failed.reason === "npm" || failed.reason === "other" || failed.reason === "timeout")
    ? t(`settings.skills.updateReason.${failed.reason}`) : setup(`skills.reason.${failed.reason}`));
  const standing = <Standing row={row} checking={checking} />;
  return <div data-settings-skill={offer.name} data-skill-state={state}>
    <SettingOpenRow drop={row.action.kind !== "none"} control={<RowControl row={row} onPress={onPress} />}
      toggle={{ open, onToggle: () => setOpen(value => !value), controls: body,
        label: t(open ? "settings.skills.details.close" : "settings.skills.details.open", { name: title }) }}
      note={<>
        <FieldHint className="mt-type-close">{group === "install" ? setup(`skills.items.${offer.name}.what`)
          : <span className={PARTS}>
            <code className="font-mono [overflow-wrap:anywhere]">{offer.name}</code>
            {standing}
          </span>}</FieldHint>
        {group === "install" && state === "conflict" && <FieldHint className="mt-type-close">{standing}</FieldHint>}
        {/* Installing runs at once, so what else it puts on the PC is said before the press. */}
        {group === "install" && "tool" in offer && <FieldHint className="mt-type-close text-xs text-soft"><SkillToolNote offer={offer} /></FieldHint>}
        {failed && <FieldError className="mt-type-close"><span className="block [overflow-wrap:anywhere] [word-break:auto-phrase]">
          {incompleteUpdate ? t("settings.skills.updateFailedIncomplete", { reason }) : t(`settings.skills.press.${press}.failed`, { reason })}
          {failed.reason === "other" && failed.detail && <span className="block text-xs text-soft">{failed.detail}</span>}
        </span></FieldError>}
      </>}>
      <SkillOfferTitle offer={offer} />
    </SettingOpenRow>
    <DisclosureBody id={body} open={open} release>
      <SkillDetails row={row} place={place} />
    </DisclosureBody>
  </div>;
}

/** What an opened skill says beyond its row: the rest of what it does, then which skill, where from, its version and how to remove it. */
function SkillDetails({ row: { offer, group, status, state, latestAt }, place }: { row: SkillRowView; place: string }) {
  const { t } = useTranslation("panels");
  const { t: setup } = useTranslation("setup");
  const day = useDay(), described = group === "install";
  const words = [!described && setup(`skills.items.${offer.name}.what`), hasMore(offer.name) && setup(`skills.items.${offer.name}.more`)];
  return <div className="row-inset pb-3 text-sm text-muted">
    {words.map((text, at) => text && <p key={at} className="m-0 mb-2 max-w-prose [word-break:auto-phrase]">{text}</p>)}
    <SummaryGrid stackOnNarrow className="my-0 gap-y-1.5">
      {described && <><dt>{t("settings.skills.details.name")}</dt><dd><code className="font-mono [overflow-wrap:anywhere]">{offer.name}</code></dd></>}
      {offer.from.kind === "repo" && <>
        <dt>{t("settings.skills.details.source")}</dt>
        <dd>GitHub <a className="inline-link [overflow-wrap:anywhere]" href={`https://github.com/${offer.from.repo}`} target="_blank" rel="noreferrer">{offer.from.repo}</a></dd>
        {/* A row that is behind says both days itself. */}
        {(latestAt || status.installedAt) && state !== "behind" && <><dt>{t("settings.skills.details.version")}</dt>
          <dd><span className={PARTS}>
            {status.installedAt && state !== "current" && <span className="tabular-nums">{t("settings.skills.versions.installed", { version: day(status.installedAt) })}</span>}
            {latestAt && <span className={cn(status.installedAt && state !== "current" && PARTED)}><LatestLink offer={offer} latestAt={latestAt} /></span>}
          </span></dd></>}
      </>}
      {offer.from.kind === "bundled" && state === "absent" && <><dt>{t("settings.skills.details.update")}</dt><dd>{t("settings.skills.standing.withApp")}</dd></>}
      {!described && "tool" in offer && <><dt>{t("settings.skills.details.tool")}</dt><dd><SkillToolNote offer={offer} /></dd></>}
      {(status.installed || offer.from.kind === "bundled") && <><dt>{t("settings.skills.details.remove")}</dt>
        <dd className="[word-break:auto-phrase]"><Removal row={{ offer, status }} place={place} /></dd></>}
    </SummaryGrid>
  </div>;
}

/** How to take a skill away: by its folders, unless an update of alpacawork puts it back. */
function Removal({ row: { offer, status }, place }: { row: Pick<SkillRowView, "offer" | "status">; place: string }) {
  const { t } = useTranslation("panels");
  if (!status.installed) return t("settings.skills.remove.notAlone");
  if (status.updatesWithApp) return t("settings.skills.remove.putBack");
  const folders = [`${place}/${offer.name}`, ...(status.claudeLink === "ok" ? [`~/.claude/skills/${offer.name}`] : [])];
  return <>{t("settings.skills.remove.folders")}
    {folders.map(folder => <code key={folder} className="block font-mono [overflow-wrap:anywhere]">{folder}</code>)}</>;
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
    {bulk.kind === "failed" && bulk.failedCount > 1 && <Button data-skills-update-all className="min-w-28 narrow:w-full" onClick={() => onRun(bulk.failedNames)}>{t("settings.skills.bulk.retryFailed", { count: bulk.failedCount })}</Button>}
    {bulk.kind === "busy" && <div aria-hidden="true" className="absolute inset-x-0 bottom-0 h-0.5 text-working bg-progress-track">
      <div className="h-full origin-left bg-working transition-transform duration-(--motion-slow) ease-out"
        style={{ transform: `scaleX(${bulk.progress})` }} />
    </div>}
  </div>;
}

/** A row's press, or what runs on it. Its button is outlined: only the bulk update is filled. */
function RowControl({ row: { action, press, state }, onPress }: { row: SkillRowView; onPress: () => void }) {
  const { t } = useTranslation("panels");
  if (action.kind === "none") {
    return state === "current" && <span className="inline-flex shrink-0 items-baseline gap-1 text-sm font-medium whitespace-nowrap text-done">
      <TextMark><Icon name="check" className="size-4" /></TextMark>
      {t("settings.skills.upToDate")}
    </span>;
  }
  if (action.kind === "waiting") {
    return <span data-skill-waiting className="inline-flex shrink-0 items-baseline text-sm whitespace-nowrap text-soft">
      {t("settings.skills.waiting")}
    </span>;
  }
  if (action.kind === "running") {
    return <span data-skill-working className="inline-flex shrink-0 items-baseline gap-1.5 text-sm font-medium whitespace-nowrap text-working">
      <TextMark><Icon name="pending" className="size-4 animate-spin-slow" /></TextMark>
      {t(`settings.skills.press.${press}.running`)}
    </span>;
  }
  return <Button data-skill-action variant="outline" className="min-w-28 shrink-0 px-3" disabled={action.disabled}
    onClick={onPress}>{action.kind === "retry" ? t("settings.skills.retry") : t(`settings.skills.press.${press}.label`)}</Button>;
}

const useDay = () => {
  const { i18n } = useTranslation();
  return (iso: string) => formatCalendarDate(Date.parse(iso), Date.now(), i18n.language);
};

/** The day a GitHub skill last changed, opening the list of its changes there: what an update would bring. */
function LatestLink({ offer, latestAt, className }: { offer: SkillRowView["offer"]; latestAt: string; className?: string }) {
  const { t } = useTranslation("panels");
  const day = useDay();
  return offer.from.kind === "repo" && <a data-skill-changes className={cn("inline-link tabular-nums", className)} target="_blank" rel="noreferrer"
    href={`https://github.com/${offer.from.repo}/commits/HEAD/skills/${offer.name}`} title={t("settings.skills.versions.changes")}>
    {t("settings.skills.versions.latest", { version: day(latestAt) })}</a>;
}

/** How an installed skill stands, beside its name in the row. One that is up to date says so at the row's end instead. */
function Standing({ row: { offer, status, state, latestAt, incompleteUpdate, action }, checking }: { row: SkillRowView; checking: boolean }): ReactNode {
  const { t } = useTranslation("panels");
  const day = useDay();
  // The files are being replaced, so neither the day nor the link read meanwhile says how it stands.
  if (action.kind === "running") return null;
  if (incompleteUpdate) return <span className={cn(PARTED, "font-medium text-warn")}>{t("settings.skills.versions.incomplete")}</span>;
  switch (state) {
    case "absent": case "current": return null;
    case "conflict": case "unlinked":
      return <span className={cn(status.installed && PARTED, "text-warn [word-break:auto-phrase]")}>{t(`settings.skills.standing.${state}`)}</span>;
    case "behind":
      // The two days stand as one part; the arrow ends the first, so a line never starts with it.
      return <span className={cn(PARTED, "flex min-w-0 flex-wrap items-baseline gap-x-1")}>
        <span className="tabular-nums">{t("settings.skills.versions.installed", { version: day(status.installedAt!) })}
          <TextMark className="ms-1 text-soft"><Icon name="arrowRight" className="size-3" /></TextMark></span>
        <LatestLink offer={offer} latestAt={latestAt!} className="font-semibold" />
      </span>;
    case "unread":
      return <span className={PARTED}>{checking ? t("settings.skills.versions.checking") : t("settings.skills.standing.unread")}</span>;
    case "undated": case "apart": case "withApp":
      return <span className={cn(PARTED, "[word-break:auto-phrase]")}>{t(`settings.skills.standing.${state}`)}</span>;
  }
}
