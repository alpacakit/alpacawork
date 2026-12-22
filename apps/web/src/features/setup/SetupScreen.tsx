import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { installSetupTexts } from "@alpacawork/i18n/setup";
import type { SetupStep } from "@alpacawork/contract";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { cn } from "@/lib/utils";
import { desktopApp, useDesktopApp } from "@/lib/desktop-app";
import { desktopShell } from "@/lib/desktop-shell";
import type { DesktopAppearance } from "@alpacawork/contract/desktop-workspace";
import { usePersonalSettings } from "@/data/personal-settings";
import { useFirstRun, useFirstRunChange } from "@/data/first-run";
import { useFrameSelector } from "@/data/workspace-store";
import { useInputMode } from "@/state/input-mode";
import { Loading, RecommendedMark, StepAction, StepButtons } from "./parts";
import { leaveSetup } from "./entrance";
import { initialSetupAppearance, setupProgress } from "./progress";
import { DisplayStep } from "./DisplayStep";
import { AgentsStep } from "./AgentsStep";
import { SkillsStep } from "./SkillsStep";
import { ProjectStep } from "./ProjectStep";
import logo from "../../../public/icons/icon-192-2c.png?inline";

/**
 * Each step of a new workspace's setup saves when left forward, and the step reached is recorded for reloads.
 * The desktop app has already asked for display settings. Finishing opens the page on
 * the project, in the same document; on a computer whose browser can make the page a desktop app, it first asks once
 * whether to (DesktopAppOffer).
 */
export function SetupScreen() {
  installSetupTexts();
  // The shell is not mounted here, and focus rings show only once the keyboard is known to be in use.
  useInputMode();
  const ready = useFrameSelector(data => data !== null);
  return ready ? <Setup /> : <Frame><Loading /></Frame>;
}

function Setup() {
  const { t } = useTranslation("setup");
  const read = useFirstRun();
  const change = useFirstRunChange();
  const state = read.data?.state;
  const desktop = desktopShell();
  const { steps, resume } = setupProgress(!!desktop, state?.step ?? "display");
  const appearance = initialSetupAppearance(state, desktop?.setupAppearance);
  const [step, setStep] = useState<SetupStep | null>(null);
  // The project step keeps what was typed while the person goes back to an earlier step.
  const [projectSeen, setProjectSeen] = useState(false);
  // Where finishing goes, once it is recorded and the person is asked about the desktop app on the way.
  const [finished, setFinished] = useState<{ to: URL; way: "prompt" | "menu" } | null>(null);
  // Finishing here records it too: the read then says finished, and this screen, not the read, decides where to go.
  const finishing = useRef(false);
  useEffect(() => {
    if (!read.data) return;
    // Nothing to set up (made before setup existed, or finished on another screen): the page.
    if (finishing.current) return;
    if (!state || state.finishedAt) { leaveSetup(new URL("/", location.href)); return; }
    if (!appearance) setStep(was => was ?? resume);
  }, [read.data, appearance, resume]);
  useEffect(() => { if (step === "project") setProjectSeen(true); }, [step]);
  if (read.isError) return <Frame><ReadFailure what={t("title")} error={read.error} retry={() => void read.refetch()} /></Frame>;
  if (!step && appearance) return <SaveAppearance appearance={appearance} onSaved={async () => {
    await change.mutateAsync({ kind: "step", step: resume });
    setStep(resume);
  }} />;
  if (!state || !step) return <Frame><Loading /></Frame>;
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
    const app = desktopApp();
    if (app?.kind === "prompt" || app?.kind === "menu") setFinished({ to: url, way: app.kind });
    else leaveSetup(url);
  };
  if (finished) return <DesktopAppOffer {...finished} steps={steps} />;
  const index = steps.indexOf(step);
  const previous = steps[index - 1], next = steps[index + 1];
  const back = previous ? () => go(previous) : undefined;
  const forward = () => { if (next) go(next); };
  const lead = { display: t("display.lead"), agents: t("agents.lead"), skills: t("skills.lead"), project: t("project.lead") }[step];
  // The step's name is the page's heading: it rises in again whenever the step changes, so a move is seen at once.
  return <Frame aside={<>
    <Steps steps={steps} current={step} onPick={go} />
    <Heading key={step} title={{ display: t("display.title"), agents: t("agents.title"), skills: t("skills.title"), project: t("project.title") }[step]} lead={lead} />
  </>}>
    {step === "display" && <DisplayStep onNext={forward} />}
    {step === "agents" && <AgentsStep onBack={back} onNext={forward} />}
    {step === "skills" && <SkillsStep onBack={back} onNext={forward} />}
    {(step === "project" || projectSeen) && <div hidden={step !== "project"}>
      <ProjectStep projectId={state.project} onBack={back} onFinish={finish} />
    </div>}
  </Frame>;
}

/** Persist both choices before recording that the display step has been passed. */
function SaveAppearance({ appearance, onSaved }: { appearance: DesktopAppearance; onSaved: () => Promise<void> }) {
  const { t } = useTranslation("setup");
  const settings = usePersonalSettings();
  const ready = settings.status === "ready" && settings.fresh;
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
  if (settings.status === "error") return <Frame>
    <ReadFailure what={t("display.title")} error={settings.loadError}
      retry={() => { if (settings.root) void settings.load(settings.root, true); }} />
  </Frame>;
  if (failure) return <Frame>
    <ReadFailure what={t("display.title")} error={failure.error} retry={() => void save()} disabled={!ready} />
  </Frame>;
  return <Frame><Loading /></Frame>;
}

/**
 * Where the person is, as a bar of one part per step under "Step 2 of 4": the parts up to this step filled, each named under
 * its part. A step done can be gone back to from its name; the ones ahead wait.
 */
function Steps({ steps, current, onPick }: { steps: readonly SetupStep[]; current: SetupStep | "done"; onPick?: (step: SetupStep) => void }) {
  const { t } = useTranslation("setup");
  const at = current === "done" ? steps.length : steps.indexOf(current);
  const names = { display: t("steps.display"), agents: t("steps.agents"), skills: t("steps.skills"), project: t("steps.project") };
  return <nav aria-label={t("steps.label")}>
    {current !== "done" && <p className="m-0 mb-2 text-sm font-semibold text-muted" data-setup-step-count>{t("steps.of", { at: at + 1, total: steps.length })}</p>}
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
            {complete && onPick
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
    {/* Beside the settings the column is narrow: a step down keeps a short name such as "First project" on one line. */}
    <h1 className="m-0 text-display font-semibold [word-break:auto-phrase] min-[60rem]:text-display-compact">{title}</h1>
    {/* Phrase breaks with lines of even length: filled line by line, the narrow column left a run of short lines. A
        phrase longer than the line still breaks inside it: the column's width (the settings take 37rem) avoids that beside
        the settings, and a phone, whose full-width lines are long enough, fills them instead of narrowing them to balance. */}
    {lead && <p className="m-0 text-md text-muted text-balance [word-break:auto-phrase] narrow:text-wrap">{lead}</p>}
  </div>;
}

/**
 * Once, right after setup is finished (it is already recorded, so a reload opens the page): how to make the page a
 * desktop app, while the browser has a way. Every way on opens the page on the project; asking the browser is the
 * only thing this screen does, and declining is not asked again (Settings keeps the way). The screen says the way
 * there was when setup finished; asking uses the browser's offer up, so the words stay while it asks. Should the way
 * go otherwise (the app was installed from the browser's own button), there is nothing left to ask and the page opens.
 */
function DesktopAppOffer({ to, way, steps }: { to: URL; way: "prompt" | "menu"; steps: readonly SetupStep[] }) {
  const { t } = useTranslation("setup");
  const app = useDesktopApp();
  const asks = way === "prompt";
  const [asking, setAsking] = useState(false);
  const markId = useId();
  const open = () => leaveSetup(to);
  useEffect(() => { if (!asking && app?.kind !== way) open(); }, [app, asking]);
  const install = async () => {
    if (app?.kind !== "prompt") return;
    setAsking(true);
    try { await app.install(); } finally { open(); }
  };
  return <Frame aside={<>
    <Steps steps={steps} current="done" />
    <Heading title={t("done.title")} />
  </>}>
    <div data-setup-desktop-app>
      <h2 className="m-0 text-lg font-semibold">{t("done.appTitle")}</h2>
      <p className="m-0 mt-2 text-muted [word-break:auto-phrase]">{asks ? t("done.appBody")
        : <Trans t={t} i18nKey="done.menuBody" components={{ ui: <b className="font-semibold text-ink" /> }} />}</p>
      {asks && <p className="m-0 mt-2 text-sm text-soft [word-break:auto-phrase]">
        {t("done.later", { settings: t("settings.title", { ns: "panels" }), apps: t("settings.tabs.apps", { ns: "panels" }) })}</p>}
      {asks
        ? <StepButtons other={<Button variant="outline" size="touch" className="narrow:w-full" disabled={asking} onClick={open}>{t("done.browser")}</Button>}>
          <span className="relative inline-flex narrow:w-full">
            <RecommendedMark id={markId} className="pointer-events-none absolute -top-2.5 left-2" />
            <StepAction aria-describedby={markId} disabled={asking} onClick={() => void install()}>{t("done.install")}</StepAction>
          </span>
        </StepButtons>
        : <StepButtons><StepAction onClick={open}>{t("done.start")}</StepAction></StepButtons>}
    </div>
  </Frame>;
}

/** The header, then the step's description on the left and its settings on the right. */
function Frame({ aside, children }: { aside?: ReactNode; children: ReactNode }) {
  // It stands in the workbench's place (main.tsx), so it keeps clear of the screen's edges itself.
  return <div data-setup-screen className="screen-cover min-h-dvh surface-page text-ink">
    <header className="flex flex-wrap items-center justify-between gap-3 px-8 py-4 narrow:px-4 narrow:py-3">
      <span className="inline-flex items-center gap-2 text-lg font-semibold">
        <img src={logo} alt="" className="size-7 rounded-full" />alpacawork</span>
    </header>
    <main className="mx-auto grid w-full max-w-272 grid-cols-[minmax(16rem,1fr)_minmax(0,37rem)] items-start gap-8 px-8 py-8 max-[60rem]:grid-cols-1 max-[60rem]:gap-6 narrow:px-4 narrow:pt-4">
      <div className="flex min-w-0 flex-col gap-8 narrow:gap-6">{aside}</div>
      <section className="pane-dialog min-w-0 rounded-surface border-hairline border-lit-line surface-raised p-pane">{children}</section>
    </main>
  </div>;
}
