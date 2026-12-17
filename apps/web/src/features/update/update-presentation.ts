import type { UpdatePhase, UpdateStatus } from "@alpacawork/contract";

export type UpdateMarkKind = "attention" | "busy" | "reload" | "available";
type Mark =
  | { kind: "attention"; label: "failed" | "attention" }
  | { kind: "busy"; label: "busy" }
  | { kind: "reload"; label: "done" }
  | { kind: "available"; label: "available"; version: string };
type CardState =
  | { kind: "current" }
  | { kind: "reload"; version: string | null }
  | Exclude<UpdatePhase, { kind: "current" | "available" | "ready" }>
  | (Extract<UpdatePhase, { kind: "available" | "ready" }> & {
    wait: "manual" | "away" | "runs" | "overdue" | "overdue-runs";
  });

export const isSwitchingUpdate = (phase: UpdatePhase["kind"] | undefined) => phase === "applying" || phase === "recovering";
export const holdsWorkspaceForUpdate = (status: UpdateStatus | undefined) =>
  status?.kind === "managed" && (isSwitchingUpdate(status.phase.kind) || status.phase.kind === "attention");

const PRIORITY: Record<UpdateMarkKind, number> = { attention: 4, busy: 3, reload: 2, available: 1 };

export function presentUpdates({ status, reloadRequired, desktop }: {
  status: UpdateStatus | undefined;
  reloadRequired: boolean;
  desktop?: { mark: Mark | null };
}): { mark: Mark | null; card: CardState; automatic: boolean | null; checkOverdue: boolean } {
  const managed = status?.kind === "managed" ? status : null;
  const phase = managed?.phase;
  const automatic = managed?.automatic ?? null;
  const checkOverdue = managed?.checkOverdue ?? false;
  let mark: Mark | null = null;
  let card: CardState = phase && phase.kind !== "available" && phase.kind !== "ready" ? phase : { kind: "current" };

  if (phase?.kind === "available" || phase?.kind === "ready") {
    const overdue = phase.kind === "ready" && phase.requiresNoRuns && phase.overdue;
    const runs = phase.requiresNoRuns && phase.runs > 0;
    const wait = !automatic ? "manual" : overdue ? (runs ? "overdue-runs" : "overdue") : runs ? "runs" : "away";
    card = { ...phase, wait };
    if (!automatic || overdue) mark = { kind: "available", label: "available", version: phase.version };
  }
  if (reloadRequired) {
    mark = { kind: "reload", label: "done" };
    card = { kind: "reload", version: managed?.completion?.version ?? null };
  }
  if (phase?.kind === "applying" || phase?.kind === "recovering") {
    mark = { kind: "busy", label: "busy" };
    card = phase;
  }
  if (phase?.kind === "failed" || phase?.kind === "attention") {
    mark = { kind: "attention", label: phase.kind };
    card = phase;
  }
  if (desktop?.mark && (!mark || PRIORITY[desktop.mark.kind] > PRIORITY[mark.kind])) mark = desktop.mark;
  return { mark, card, automatic, checkOverdue };
}
