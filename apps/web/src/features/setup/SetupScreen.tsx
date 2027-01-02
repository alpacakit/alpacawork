import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { installSetupTexts } from "@alpacawork/i18n/setup";
import type { SetupStep } from "@alpacawork/contract";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { WORDMARK } from "@/components/ui/wordmark";
import { cn } from "@/lib/utils";
import { desktopShell } from "@/lib/desktop-shell";
import type { DesktopAppearance } from "@alpacawork/contract/desktop-workspace";
import { usePersonalSettings } from "@/data/personal-settings";
import { FieldError } from "@/components/ui/field";
import { usePersonalSaveCheck } from "@/features/panels/PersonalSaveCheck";
import { useFirstRun, useFirstRunChange } from "@/data/first-run";
import { useFrameSelector } from "@/data/workspace-store";
import { useInputMode } from "@/state/input-mode";
import { Loading, PanelBody } from "./parts";
import { leaveSetup } from "./entrance";
import { initialSetupAppearance, setupProgress } from "./progress";
import { DisplayStep } from "./DisplayStep";
import { AgentsStep } from "./AgentsStep";
import { SkillsStep } from "./SkillsStep";
import logo from "../../../public/icons/icon-192-x3.png?inline";

/**
 * Each step of a new workspace's setup saves when left forward, and the step reached is recorded for reloads.
 * The desktop app has already asked for display settings. The last step finishes it, which opens the page on the project
 * the workspace came with, in the same document.
 */
export function SetupScreen() {
  installSetupTexts();
  // The shell is not mounted here, and focus rings show only once the keyboard is known to be in use.
  useInputMode();
  const ready = useFrameSelector(data => data !== null);
  return ready ? <Setup /> : <StatusFrame><Loading /></StatusFrame>;
}

function Setup() {
  const { t } = useTranslation("setup");
  const read = useFirstRun();
  const change = useFirstRunChange();
  const state = read.data?.state;
  const desktop = desktopShell();
  const { steps, resume } = setupProgress(!!desktop, state?.finishedAt === null ? state.step : "display");
  const appearance = initialSetupAppearance(state, desktop?.setupAppearance);
  const [step, setStep] = useState<SetupStep | null>(null);
  // Finishing here records it too: the read then says finished, and this screen, not the read, decides where to go.
  const finishing = useRef(false);
  useEffect(() => {
    if (!read.data) return;
    // Nothing to set up (made before setup existed, or finished on another screen): the page.
    if (finishing.current) return;
    if (!state || state.finishedAt) { leaveSetup(new URL("/", location.href)); return; }
    if (!appearance) setStep(was => was ?? resume);
  }, [read.data, appearance, resume]);
  // A step opens at its heading: its buttons are at the end of a long page, whose scroll the next step would keep.
  useLayoutEffect(() => { if (step) window.scrollTo(0, 0); }, [step]);
  if (read.isError) return <StatusFrame><ReadFailure size="region" what={t("title")} error={read.error} retry={() => void read.refetch()} /></StatusFrame>;
  if (!step && appearance) return <SaveAppearance appearance={appearance} onSaved={async () => {
    await change.mutateAsync({ kind: "step", step: resume });
    setStep(resume);
  }} />;
  if (!state || !step) return <StatusFrame><Loading /></StatusFrame>;
  /** Where to reopen is only remembered: a failure to note it is not said, and the step is shown all the same. */
  const go = (next: SetupStep) => {
    setStep(next);
    change.mutate({ kind: "step", step: next });
  };
  const finish = async () => {
    finishing.current = true;
    try { await change.mutateAsync({ kind: "finish" }); } catch (error) { finishing.current = false; throw error; }
    const url = new URL("/", location.href);
    url.searchParams.set("project", state.project);
    leaveSetup(url);
  };
  const index = steps.indexOf(step);
  const previous = steps[index - 1], next = steps[index + 1];
  const back = previous ? () => go(previous) : undefined;
  const forward = () => { if (next) go(next); };
  const lead = { display: t("display.lead"), agents: t("agents.lead"), skills: t("skills.lead") }[step];
  // The step's name is the page's heading: it rises in again whenever the step changes, so a move is seen at once.
  return <Frame aside={<>
    <Steps steps={steps} current={step} onPick={go} />
    <Heading key={step} title={{ display: t("display.title"), agents: t("agents.title"), skills: t("skills.title") }[step]} lead={lead} />
  </>}>
    {step === "display" && <DisplayStep onNext={forward} />}
    {step === "agents" && <AgentsStep onBack={back} onNext={forward} />}
    {step === "skills" && <SkillsStep onBack={back} onFinish={finish} />}
  </Frame>;
}

/** Persist both choices before recording that the display step has been passed. */
function SaveAppearance({ appearance, onSaved }: { appearance: DesktopAppearance; onSaved: () => Promise<void> }) {
  const { t } = useTranslation("setup");
  const settings = usePersonalSettings();
  const ready = settings.status === "ready" && settings.fresh;
  const check = usePersonalSaveCheck(["language", "theme"]);
  const started = useRef(false);
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);

  const save = async () => {
    setFailure(null);
    try {
      if (!await settings.save("language", appearance.language) || !await settings.save("theme", appearance.theme)) {
        throw new Error("Desktop appearance was not saved");
      }
      await onSaved();
    } catch (error) {
      setFailure({ error });
    }
  };
  useEffect(() => {
    if (!ready || started.current) return;
    started.current = true;
    void save();
  }, [ready]);
  if (settings.status === "error") return <StatusFrame>
    <ReadFailure size="region" what={t("display.title")} error={settings.loadError}
      retry={() => { if (settings.root) void settings.load(settings.root, true); }} />
  </StatusFrame>;
  if (failure) return <StatusFrame>
    <ReadFailure size="region" what={t("display.title")} error={failure.error} retry={() => void save()} disabled={!ready} />
    {check && <FieldError className="mt-3">{check}</FieldError>}
  </StatusFrame>;
  return <StatusFrame><Loading /></StatusFrame>;
}

/**
 * Where the person is, as a bar of one part per step under "Step 2 of 3": the parts up to this step filled, each named under
 * its part. A step done can be gone back to from its name; the ones ahead wait.
 */
function Steps({ steps, current, onPick }: { steps: readonly SetupStep[]; current: SetupStep; onPick: (step: SetupStep) => void }) {
  const { t } = useTranslation("setup");
  const at = steps.indexOf(current);
  const names = { display: t("steps.display"), agents: t("steps.agents"), skills: t("steps.skills") };
  return <nav aria-label={t("steps.label")}>
    <p className="m-0 mb-2 text-sm font-semibold text-muted" data-setup-step-count>{t("steps.of", { at: at + 1, total: steps.length })}</p>
    <ol className="m-0 flex list-none gap-1.5 p-0 text-sm" data-setup-steps>
      {steps.map((step, index) => {
        const complete = index < at;
        const label = <><Icon name="check" className={cn("size-3.5 shrink-0", !complete && "invisible")} />{names[step]}</>;
        const face = "col-start-1 row-start-1 flex min-h-8 items-center gap-1 text-start wrap-anywhere pointer-coarse:min-h-11";
        return <li key={step} data-setup-step={step} aria-current={index === at ? "step" : undefined} className="min-w-0 flex-[1_1_auto]">
          <span aria-hidden className={cn("block h-1 rounded-full", index <= at ? "bg-ink" : "bg-line")} />
          {/* Size the track with the check and the heaviest label, regardless of the current step. */}
          <div className="mt-1 grid">
            <span aria-hidden className={cn(face, "invisible font-semibold")}>{label}</span>
            {complete
              ? <button type="button" onClick={() => onPick(step)} className={cn(face, "text-muted hover:text-ink")}>{label}</button>
              : <span className={cn(face, complete ? "text-muted" : index === at ? "font-semibold text-ink" : "text-soft")}>{label}</span>}
          </div>
        </li>;
      })}
    </ol>
  </nav>;
}

/** The page's heading over its description, rising in as it appears. */
function Heading({ title, lead }: { title: string; lead?: string }) {
  return <div className="flex animate-welcome flex-col gap-3">
    {/* Beside the settings the column is narrow: a step down keeps a short name on one line. */}
    <h1 className="m-0 text-display font-semibold [word-break:auto-phrase] @min-[60rem]/setup:text-display-compact">{title}</h1>
    {/* Phrase breaks with lines of even length: filled line by line, the narrow column left a run of short lines. A
        phrase longer than the line still breaks inside it: the column's width (the settings take 37rem) avoids that beside
        the settings, and a phone, whose full-width lines are long enough, fills them instead of narrowing them to balance. */}
    {lead && <p className="m-0 text-md text-muted text-balance [word-break:auto-phrase] narrow:text-wrap">{lead}</p>}
  </div>;
}

/** What stands in the settings' place before a step can be shown: the wait, or the read or save that failed. */
function StatusFrame({ children }: { children: ReactNode }) {
  return <Frame><PanelBody>{children}</PanelBody></Frame>;
}

/** The header, then the step's description on the left and its settings on the right. With room for both (`setup-beside`)
 * the page stands still and the settings scroll inside their panel; without it they are one column, and the page scrolls. */
function Frame({ aside, children }: { aside?: ReactNode; children: ReactNode }) {
  // It stands in the workbench's place (main.tsx), so it keeps clear of the screen's edges itself.
  return <div data-setup-screen className="@container/setup screen-cover surface-page text-ink">
    <div className="flex min-h-(--screen-height) flex-col setup-beside:h-(--screen-height)">
      <header className="flex flex-none flex-wrap items-center justify-between gap-3 px-8 py-4 narrow:px-4 narrow:py-3">
        <span className="inline-flex items-center gap-2">
          <img src={logo} alt="" className="size-7" />
          <svg role="img" aria-label={WORDMARK.name} viewBox={`${WORDMARK.left} 0 ${WORDMARK.right - WORDMARK.left} ${WORDMARK.side}`} className="h-7">
            <path d={WORDMARK.d} fill="currentColor" /></svg></span>
      </header>
      <main className="mx-auto grid w-full max-w-272 grid-cols-[minmax(16rem,1fr)_minmax(0,37rem)] items-start gap-8 px-8 py-8 @max-[60rem]/setup:grid-cols-1 @max-[60rem]/setup:gap-6 setup-beside:min-h-0 setup-beside:flex-1 setup-beside:grid-rows-[minmax(0,1fr)] narrow:px-4 narrow:pt-4">
        <div className="flex min-w-0 flex-col gap-8 narrow:gap-6">{aside}</div>
        <section className="pane-dialog flex min-w-0 flex-col rounded-surface border-hairline border-lit-line surface-raised setup-beside:max-h-full setup-beside:overflow-hidden">{children}</section>
      </main>
    </div>
  </div>;
}
