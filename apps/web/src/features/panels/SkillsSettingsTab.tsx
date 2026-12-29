import { useEffect, useRef, useState, type ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { SKILL_OFFERS, type SkillJob, type SkillName, type SkillPress } from "@alpacawork/contract";
import { BlockedButton } from "@/components/ui/blocked-button";
import { Button } from "@/components/ui/button";
import { ConsequenceNote } from "@/components/ui/consequence-note";
import { Dialog, DialogBody, DialogClose, DialogContent, DialogFooter, DialogHeading } from "@/components/ui/dialog";
import { DisclosureBody } from "@/components/ui/disclosure";
import { FieldError, FieldHint } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { useReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton, useHoldsOpening } from "@/components/ui/skeleton";
import { SummaryGrid } from "@/components/ui/summary-grid";
import { TextMark } from "@/components/ui/text-mark";
import { notify } from "@/lib/notify";
import { cn } from "@/lib/utils";
import { useSkillInstall, useSkillLatest, useSkills, type SkillsMissed } from "@/data/skills";
import { formatCalendarDate } from "@/domain/time";
import { asksToReplace, deriveSkillsSettingsView, type SkillBulkView, type SkillRowView } from "@/domain/skill-version";
import { SettingOpenRow } from "@/components/settings/SettingOpenRow";
import { SettingFailure } from "@/components/settings/SettingReadFailure";
import { SettingPlaceholder } from "@/components/settings/SettingPlaceholder";
import { SettingSection } from "@/components/settings/SettingSection";
import { hasMore, PARTED, PARTS, SkillOfferTitle, SkillToolNote } from "@/features/setup/SkillOfferRow";
import { describeProblem, problemText } from "@/features/forms/problem-text";

/**
 * The skills setup offers, here to install one or bring them up to date at any time: alpacawork's own, which its updates
 * replace, then those others make, which are updated here. A row says the same things in the same place whatever its
 * state, and only its end changes, so nothing moves under the pointer while one is installed. A press runs at once,
 * except one that replaces files which may be the person's own, which asks first; nothing waits for a save.
 */
export function SkillsSettingsTab() {
  const { t, i18n } = useTranslation("panels");
  const { t: setup } = useTranslation("setup");
  const skills = useSkills();
  const skillsFailure = useReadFailure(skills);
  const latest = useSkillLatest();
  // The newest versions decide what the rows offer.
  useHoldsOpening(latest.isPending);
  const { install, missed, start, follow } = useSkillInstall();
  const notifiedJobId = useRef<string | null>(null);
  const [replacing, setReplacing] = useState<Replacing | null>(null);

  // An install still running when the page opens (started elsewhere, or before it was closed) is followed, not offered again.
  const server = skills.data?.job && !skills.data.job.finished ? skills.data.job : null;
  useEffect(() => { if (server && install.phase === "idle") void follow(server); }, [server?.id]);

  // Say once how what ran while the page was open ended: its row may be out of sight by then.
  useEffect(() => {
    if (install.phase !== "finished" || notifiedJobId.current === install.job.id) return;
    const { id, press, items } = install.job;
    notifiedJobId.current = id;
    const named = (state: "done" | "failed") => new Intl.ListFormat(i18n.language).format(items.filter(item => item.state === state).map(item => item.name));
    const done = named("done"), failed = named("failed"), finished = done && t(`settings.skills.press.${press}.finished`, { names: done });
    if (failed) notify.error(t(`settings.skills.press.${press}.failedFor`, { names: failed }), { id: TOAST, detail: finished || undefined });
    else notify.success(finished, { id: TOAST });
  }, [install, t, i18n]);

  if (!skills.data && skillsFailure.failed) return <SettingFailure what={t("settings.skills.loadError")} error={skillsFailure.error} retry={skillsFailure.retry} />;
  if (!skills.data) return <SettingPlaceholder><RegionSkeleton shape="settingRows" rows={3} /></SettingPlaceholder>;

  const { place } = skills.data;
  // The server's last job, finished too: a failure outlives reopening the page. The one followed here speaks while it
  // runs, and after it only when the server lost it by starting again: another screen may have run a later one.
  const job: SkillJob | null = install.phase === "running" ? install.job : skills.data.job ?? (install.phase === "finished" ? install.job : null);
  const busy = install.phase === "running" || install.phase === "sending" || !!server;
  const view = deriveSkillsSettingsView({
    offers: SKILL_OFFERS,
    statuses: skills.data.skills,
    latest: latest.data?.skills ?? null,
    job,
    sending: install.phase === "sending" ? install.asked : null,
    busy,
    checking: latest.isFetching,
    checked: latest.isFetched,
  });

  const run = (names: SkillName[], press: SkillPress) => {
    // What failed before is being tried again, or no longer the news.
    notify.dismiss(TOAST);
    void start({ press, names });
  };
  const press = (row: SkillRowView) => {
    if (asksToReplace(row)) setReplacing({ name: row.offer.name, press: row.press });
    else if (row.press) run([row.offer.name], row.press);
  };
  const recheck = () => { void skills.refetch(); void latest.refetch(); };
  const list = (rows: readonly SkillRowView[]) => rows.map(row => <SkillRow key={row.offer.name} row={row} place={place} checking={latest.isFetching} busy={busy}
    missed={missed[row.offer.name]}
    onPress={() => press(row)} onRecheck={recheck} />);

  return <div data-settings-skills>
    <SettingSection id="settings-skills-own" title={t("settings.skills.sections.own.title")} note={t("settings.skills.sections.own.note")}>
      {list(view.own)}
    </SettingSection>
    <SettingSection id="settings-skills-third-party" title={t("settings.skills.sections.thirdParty.title")}
      action={<BulkUpdate bulk={view.bulk} onRun={names => run(names, "update")} />}>
      {list(view.thirdParty)}
    </SettingSection>
    <FieldHint className="mt-3 [overflow-wrap:anywhere]">{setup("skills.where", { place })}</FieldHint>
    {replacing && <ReplaceDialog press={replacing.press} folder={`${place}/${replacing.name}`} name={replacing.name}
      onClose={() => setReplacing(null)} onConfirm={() => { setReplacing(null); run([replacing.name], replacing.press); }} />}
  </div>;
}

/** One slot: how a press ended takes the place of how the one before it did. */
const TOAST = "skills-press";

type Replacing = { name: SkillName; press: "takeOver" | "update" };

/** Asks before files that may be the person's own are replaced: which folder's content goes, and what follows from it. */
function ReplaceDialog({ press, folder, name, onClose, onConfirm }: { press: Replacing["press"]; folder: string; name: string; onClose: () => void; onConfirm: () => void }) {
  const { t } = useTranslation("panels");
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent data-skill-replace={press}>
      <DialogHeading title={<span className="[word-break:auto-phrase]">{t(`settings.skills.replace.${press}.title`, { name })}</span>} />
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

/** One skill: its name, which skill it is and how it stands, what it does, and its press or that it is in. The rest opens under it. */
function SkillRow({ row, place, checking, busy, missed, onPress, onRecheck }: { row: SkillRowView; place: string; checking: boolean; busy: boolean;
  missed: SkillsMissed[SkillName]; onPress: () => void; onRecheck: () => void }) {
  const { t } = useTranslation("panels");
  const { t: setup } = useTranslation("setup");
  const [open, setOpen] = useState(false);
  const { offer, state, action } = row;
  // While it runs or waits, neither the day nor the link read meanwhile says how the skill stands, and the press must not
  // move from under the finger, so what stood at the press stays, a failure tried again included.
  const active = action.kind === "running" || action.kind === "waiting";
  const held = useRef<SkillRowView | null>(null);
  if (!active) held.current = row;
  const stood = held.current, failed = stood?.failed;
  // A row that has said how it stands goes on saying it once there is nothing left to do, so it does not lose a line.
  const spoke = useRef(false);
  if (stood && standsApart(stood, checking)) spoke.current = true;
  // An answer that got lost may have been a press that worked: once the row no longer offers it, it is not missed.
  const unsent = missed?.press === row.press ? missed : undefined;
  const title = setup(`skills.items.${offer.name}.title`), body = `skill-${offer.name}-details`;
  const reason = failed && (failed.press !== "install" && (failed.reason === "npm" || failed.reason === "other" || failed.reason === "timeout")
    ? t(`settings.skills.updateReason.${failed.reason}`) : setup(`skills.reason.${failed.reason}`));
  return <div data-settings-skill={offer.name} data-skill-state={state}>
    <SettingOpenRow drop control={<RowControl row={row} busy={busy} onPress={onPress} onRecheck={onRecheck} />}
      toggle={{ open, onToggle: () => setOpen(value => !value), controls: body,
        label: t(open ? "settings.skills.details.close" : "settings.skills.details.open", { name: title }) }}
      note={<>
        <FieldHint className="mt-type-close"><span className={PARTS}>
          {/* In a line of the words' own type, so it is as high with how it stands beside it as without. */}
          <span><code className="font-mono [overflow-wrap:anywhere]">{offer.name}</code></span>
          {stood && <Standing row={stood} checking={checking} settled={spoke.current} />}
        </span></FieldHint>
        <FieldHint className="mt-type-close">{setup(`skills.items.${offer.name}.what`)}</FieldHint>
        {/* Installing runs at once, so what else it puts on the PC is said before the press. */}
        {"tool" in offer && <FieldHint className="mt-type-close"><SkillToolNote offer={offer} /></FieldHint>}
        {failed && <FieldError className="mt-type-close"><span className={cn("block [overflow-wrap:anywhere] [word-break:auto-phrase]", active && "text-soft")}>
          {stood!.incompleteUpdate ? t("settings.skills.updateFailedIncomplete", { reason }) : t(`settings.skills.press.${failed.press}.failed`, { reason })}
          {failed.reason === "other" && failed.detail && <span className="block text-muted">{failed.detail}</span>}
        </span></FieldError>}
        {unsent && <FieldError className="mt-type-close"><span className={cn("block [overflow-wrap:anywhere] [word-break:auto-phrase]", active && "text-soft")}>
          {t(`settings.skills.press.${unsent.press}.notStarted`)}
          {/* Only what the server said about it: no answer at all is the connection notice's to tell. */}
          {describeProblem(unsent.error).refusal && <span className="block text-muted">{problemText(unsent.error)}</span>}
        </span></FieldError>}
      </>}>
      <SkillOfferTitle offer={offer} />
    </SettingOpenRow>
    <DisclosureBody id={body} open={open} release>
      <SkillDetails row={row} place={place} />
    </DisclosureBody>
  </div>;
}

/** What an opened skill says beyond its row: the rest of what it does, then where from, its version and how to remove it. */
function SkillDetails({ row: { offer, status, state, latestAt }, place }: { row: SkillRowView; place: string }) {
  const { t } = useTranslation("panels");
  const { t: setup } = useTranslation("setup");
  const day = useDay();
  return <div className="row-inset pt-2 pb-3 text-sm text-muted">
    {hasMore(offer.name) && <p className="m-0 mb-2 [word-break:auto-phrase]">{setup(`skills.items.${offer.name}.more`)}</p>}
    <SummaryGrid stackOnNarrow className="my-0 gap-y-1.5">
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
      {offer.beta && <><dt>{t("ui:beta")}</dt><dd className="[word-break:auto-phrase]">{t("ui:betaNote")}</dd></>}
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

/** At the end of the heading, updating several at once: its press, how far it is, or the press that tries the failed ones again. */
function BulkUpdate({ bulk, onRun }: { bulk: SkillBulkView | null; onRun: (names: SkillName[]) => void }) {
  const { t } = useTranslation("panels");
  return <div data-skills-bulk={bulk?.kind} role="status" className="flex min-h-(--control) items-center">
    {bulk?.kind === "busy" && <Working>{t("settings.skills.bulk.updating", { done: bulk.done, total: bulk.total })}</Working>}
    {(bulk?.kind === "available" || bulk?.kind === "failed") && <BlockedButton data-skills-update-all
      blocked={bulk.disabled ? t("settings.skills.busy") : undefined} onClick={() => onRun(bulk.names)}>
      {bulk.kind === "failed" ? t("settings.skills.bulk.retryFailed", { count: bulk.names.length }) : t("settings.skills.updateAll")}</BlockedButton>}
  </div>;
}

function Working({ children }: { children: ReactNode }) {
  return <span data-skill-working className="inline-flex shrink-0 items-baseline gap-1.5 text-sm font-medium whitespace-nowrap tabular-nums text-accent">
    <TextMark><Icon name="pending" className="size-4 animate-spin-slow" /></TextMark>
    {children}
  </span>;
}

/**
 * A row's end: its press, what runs on it, or that it is in. All stand in one room as wide and as high as the usual
 * press, so the words beside it and the rows under it stay where they are when one takes another's place.
 */
function RowControl({ row, busy, onPress, onRecheck }: { row: SkillRowView; busy: boolean; onPress: () => void; onRecheck: () => void }) {
  return <div className="flex min-h-(--control) min-w-32 items-center justify-end @max-[32rem]/setting-list:grid @max-[32rem]/setting-list:justify-stretch">
    <RowState row={row} busy={busy} onPress={onPress} onRecheck={onRecheck} />
  </div>;
}

/** Its buttons are outlined: only the bulk update is filled. */
function RowState({ row: { action, press, state, status }, busy, onPress, onRecheck }: { row: SkillRowView; busy: boolean; onPress: () => void; onRecheck: () => void }) {
  const { t } = useTranslation("panels");
  const { t: setup } = useTranslation("setup");
  switch (action.kind) {
    case "none":
      return status.installed && <span className="inline-flex shrink-0 items-baseline gap-1 text-sm font-medium whitespace-nowrap text-done">
        <TextMark><Icon name="check" className="size-4" /></TextMark>
        {state === "current" ? t("settings.skills.upToDate") : setup("skills.installed")}
      </span>;
    case "waiting":
      return <span data-skill-waiting className="inline-flex shrink-0 items-baseline text-sm whitespace-nowrap text-soft">{t("settings.skills.waiting")}</span>;
    case "running":
      return <Working>{t(`settings.skills.press.${press!}.running`)}</Working>;
    case "recheck":
      return <Button data-skill-recheck variant="outline" className="shrink-0" disabled={action.disabled} onClick={onRecheck}>{t("settings.skills.recheck")}</Button>;
    case "retry": case "press":
      return <BlockedButton data-skill-action variant="outline" className="shrink-0" disabled={action.disabled}
        blocked={busy ? t("settings.skills.busy") : undefined}
        onClick={onPress}>{action.kind === "retry" ? t("settings.skills.retry") : t(`settings.skills.press.${press!}.label`)}</BlockedButton>;
  }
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

/** Whether how a skill stands calls for a word beside its name. Its latest version being read is no word on it yet. */
const standsApart = ({ state, incompleteUpdate }: SkillRowView, checking: boolean) =>
  incompleteUpdate || state !== "absent" && state !== "current" && state !== "withApp" && !(state === "unread" && checking);

/** On a phone it stands on a line of its own, so its length does not decide how high the row is. */
const STANDING = cn(PARTED, "@max-[32rem]/setting-list:basis-full");

/** How an installed skill stands, beside its name. One with nothing to do says so at the row's end, and here only once `settled` from what it said before. */
function Standing({ row: { offer, status, state, latestAt, incompleteUpdate }, checking, settled }: { row: SkillRowView; checking: boolean; settled: boolean }): ReactNode {
  const { t } = useTranslation("panels");
  const day = useDay();
  if (incompleteUpdate) return <span className={cn(STANDING, "font-medium text-warn")}>{t("settings.skills.versions.incomplete")}</span>;
  switch (state) {
    case "absent": return null;
    case "current":
      return settled && <span className={cn(STANDING, "tabular-nums")}>{t("settings.skills.versions.installed", { version: day(status.installedAt!) })}</span>;
    case "withApp":
      return settled && <span className={cn(STANDING, "[word-break:auto-phrase]")}>{t("settings.skills.standing.withApp")}</span>;
    case "conflict": case "unlinked":
      return <span className={cn(STANDING, "text-warn [word-break:auto-phrase]")}>{t(`settings.skills.standing.${state}`)}</span>;
    case "behind":
      // The two days stand as one part; the arrow ends the first, so a line never starts with it.
      return <span className={cn(STANDING, "flex min-w-0 flex-wrap items-baseline gap-x-1")}>
        <span className="tabular-nums">{t("settings.skills.versions.installed", { version: day(status.installedAt!) })}
          <TextMark className="ms-1 text-soft"><Icon name="arrowRight" className="size-3" /></TextMark></span>
        <LatestLink offer={offer} latestAt={latestAt!} className="font-semibold" />
      </span>;
    case "unread":
      return <span className={STANDING}>{checking ? t("settings.skills.versions.checking") : t("settings.skills.standing.unread")}</span>;
    case "undated": case "apart":
      return <span className={cn(STANDING, "[word-break:auto-phrase]")}>{t(`settings.skills.standing.${state}`)}</span>;
  }
}
