import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { SKILL_OFFERS, canSelectSkill, type SkillJob, type SkillName } from "@alpacawork/contract";
import { Button } from "@/components/ui/button";
import { FieldError, FieldHint } from "@/components/ui/field";
import { ReadFailure } from "@/components/ui/loadable";
import { Bar } from "@/components/ui/skeleton";
import { CapCentred } from "@/components/ui/text-mark";
import { cn } from "@/lib/utils";
import { notify } from "@/lib/notify";
import { problemText } from "@/features/forms/problem-text";
import { useSkillInstall, useSkills } from "@/data/skills";
import { isUsable, skillState, type SkillOfferEntry } from "@/domain/skill-version";
import { FailureLine, StepAction, StepButtons } from "./parts";
import { SkillOfferText } from "./SkillOfferRow";

/**
 * Step 3: the offered skills, each by what it changes, those the contract ticks ticked at first, the recommended ones marked, a beta one marked. The button names what it installs, and pressing it is the
 * approval; once every ticked skill is installed the setup finishes by itself. A skill that failed says why on its row
 * and stays ticked, so the same button tries it again, also when its files were already placed. Listing never contacts where a skill comes from.
 */
export function SkillsStep({ onBack, onFinish }: { onBack?: () => void; onFinish: () => Promise<void> }) {
  const { t } = useTranslation("setup");
  const skills = useSkills();
  const { install, start, follow } = useSkillInstall();
  const [ticked, setTicked] = useState(() => new Set<SkillName>(SKILL_OFFERS.filter(offer => offer.ticked).map(offer => offer.name)));
  const [finishing, setFinishing] = useState(false);
  const [unfinished, setUnfinished] = useState<{ error: unknown } | null>(null);
  const finish = async () => {
    setFinishing(true); setUnfinished(null);
    try { await onFinish(); }
    catch (error) { setUnfinished({ error }); setFinishing(false); }
  };
  // Opening the step reads the current install state before any choices can be made.
  const catalog = skills.isFetchedAfterMount && !skills.isError ? skills.data : undefined;
  const readFailed = skills.isError && !skills.isFetching;
  const loading = !catalog && !readFailed;
  // An install still running when the step opens (left and come back to, or reloaded) is followed, not offered again.
  const running = catalog?.job && !catalog.job.finished ? catalog.job : null;
  useEffect(() => { if (running && install.phase === "idle") void follow(running); }, [running?.id]);
  // The rows' install state: the job running or just finished here, else the server's last one (a failure outlives a reload).
  const job: SkillJob | null = install.phase === "running" || install.phase === "finished" ? install.job : catalog?.job ?? null;
  const installing = install.phase === "running" || install.phase === "sending" || !!running;
  // Every chosen skill went in: said once, as the setup finishes (a failure stays here, on its row).
  useEffect(() => {
    if (install.phase !== "finished" || !install.job.items.every(item => item.state === "done")) return;
    notify.success(t("skills.done", { count: install.job.items.length }));
    void finish();
  }, [install]);
  const statusOf = (name: SkillName) => catalog?.skills.find(each => each.name === name);
  const selectable = (name: SkillName) => { const status = statusOf(name); return !!status && canSelectSkill(status); };
  // This step only puts skills in place, so it never asks GitHub how new they are.
  const stateOf = (offer: SkillOfferEntry) => { const status = statusOf(offer.name); return status ? skillState(status, offer, null) : null; };
  // A row the last job did not finish (waiting, installing or failed) is not done, even when its files are already there.
  // Nor is one that Claude Code cannot see: installing it again links it.
  const done = (offer: SkillOfferEntry) => { const state = stateOf(offer); return state !== null && isUsable(state)
    && (job?.items.find(each => each.name === offer.name)?.state ?? "done") === "done"; };
  const toInstall = SKILL_OFFERS.filter(offer => ticked.has(offer.name) && !done(offer) && selectable(offer.name)).map(offer => offer.name);
  const showInstall = toInstall.length > 0 || installing, busy = installing || finishing;
  const loadingText = t("loading", { ns: "ui" });
  const toggle = (name: SkillName, on: boolean) => setTicked(before => { const next = new Set(before); if (on) next.add(name); else next.delete(name); return next; });
  return <div data-setup-panel="skills">
    <span role="status" className="sr-only">{loading && loadingText}</span>
    <ul className="m-0 list-none p-0">
      {SKILL_OFFERS.map(offer => {
        const item = job?.items.find(each => each.name === offer.name);
        const finished = done(offer), state = stateOf(offer);
        const standing = state === "conflict" || state === "unlinked" ? state : null;
        return <li key={offer.name} data-setup-skill={offer.name} className="group grid grid-cols-[22px_minmax(0,1fr)] gap-x-3 border-b border-line">
          <label className={cn("col-span-2 grid grid-cols-subgrid items-baseline py-3 group-first:pt-0",
            catalog && !finished && !installing && selectable(offer.name) && "cursor-pointer")}>
            {/* The box centres on the capitals of the skill's name (CapCentred), on its first line when it wraps. */}
            <CapCentred>{catalog
              ? <input type="checkbox" name="skill" checked={finished || ticked.has(offer.name)} disabled={finished || installing || !selectable(offer.name)}
                onChange={event => toggle(offer.name, event.target.checked)} className="size-4 cursor-pointer accent-ink disabled:cursor-default" />
              : <span aria-hidden="true">{loading ? <Bar className="size-4 animate-placeholder" /> : null}</span>}
            </CapCentred>
            <SkillOfferText offer={offer} marked
              state={finished ? <span className="ml-auto text-sm whitespace-nowrap text-done">{t("skills.installed")}</span>
                : item?.state === "installing" && installing ? <span className="ml-auto text-sm whitespace-nowrap text-muted">{t("skills.installing")}</span> : null} />
          </label>
          {/* Under the row's words, outside its label: a failure is read, not part of what the checkbox names. */}
          {standing && item?.state !== "failed" && !installing && <FieldHint className="col-start-2 mt-0 mb-3 text-warn [word-break:auto-phrase]">
            {t(`settings.skills.standing.${standing}`, { ns: "panels" })}</FieldHint>}
          {item?.state === "failed" && <FieldError className="col-start-2 mb-3 [overflow-wrap:anywhere]">
            {t("skills.failed", { reason: t(`skills.reason.${item.reason}`) })}
            {/* Only a cause without words of its own carries the installer's (English) detail. */}
            {item.reason === "other" && item.detail && <span className="block text-xs text-soft">{item.detail}</span>}</FieldError>}
        </li>;
      })}
    </ul>
    {!readFailed && <p className="mt-4 mb-0 min-h-[2lh] text-sm text-muted [overflow-wrap:anywhere] [word-break:auto-phrase] narrow:min-h-[4lh]">
      {t("skills.where", { place: catalog?.place ?? loadingText })}
    </p>}
    <StepButtons back={onBack && { onClick: onBack, disabled: busy }}
      notice={readFailed ? <ReadFailure className="mb-3" what={t("skills.title")} error={skills.error} retry={() => void skills.refetch()} />
        : install.phase === "failed" ? <FailureLine text={t("skills.failedRequest")} detail={problemText(install.error)} />
        : unfinished ? <FailureLine text={t("finishFailed")} detail={problemText(unfinished.error)} /> : null}
      other={loading || toInstall.length > 0
        ? <Button variant="outline" size="touch" data-setup-skip disabled={!catalog || busy} className="narrow:ms-auto" onClick={() => void finish()}>{t("skills.skip")}</Button> : null}>
      {!readFailed && <StepAction data-setup-install={showInstall ? "" : undefined} data-setup-finish={catalog && !showInstall ? "" : undefined}
        className={cn((loading || showInstall) && "min-w-55 narrow:min-w-0")}
        disabled={!catalog || busy} onClick={showInstall ? () => void start({ press: "install", names: toInstall }) : () => void finish()}>
        {loading ? loadingText : installing ? t("skills.installing") : showInstall ? t("skills.install", { count: toInstall.length }) : t("finish")}
      </StepAction>}
    </StepButtons>
  </div>;
}
