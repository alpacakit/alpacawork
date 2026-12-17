import { setupSteps, type FirstRun, type SetupStep } from "@alpacawork/contract";
import type { DesktopAppearance } from "@alpacawork/contract/desktop-workspace";

export function setupProgress(desktop: boolean, recorded: FirstRun["step"]) {
  const steps: readonly SetupStep[] = desktop ? setupSteps.filter(step => step !== "display") : setupSteps;
  return { steps, resume: steps.includes(recorded) ? recorded : steps[0]! };
}

export function initialSetupAppearance(
  state: FirstRun | null | undefined,
  appearance: DesktopAppearance | undefined,
) {
  return state && !state.finishedAt && state.step === "display" ? appearance : undefined;
}
