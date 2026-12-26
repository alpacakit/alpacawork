import type { UpdatePhase, UpdateStatus } from "@alpacawork/contract";
import type { DesktopUpdateFailureCode, DesktopUpdatePhase, DesktopUpdateState } from "@alpacawork/contract/desktop-workspace";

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

type DesktopCardState =
  | { kind: "current"; checkOverdue: boolean }
  | Extract<DesktopUpdatePhase, { kind: "checking" | "downloading" }>
  | { kind: "ready"; version: string; wait: "download" | "manual" | "overdue" | "idle" }
  | { kind: "failed"; version: string | null; code: Exclude<DesktopUpdateFailureCode, "network"> };

export function presentDesktopUpdate(desktop: DesktopUpdateState): { mark: Mark | null; card: DesktopCardState } {
  const { phase, automatic, checkOverdue } = desktop;
  switch (phase.kind) {
    case "checking":
    case "downloading":
      return { mark: null, card: phase };
    case "ready": {
      const { version } = phase;
      const wait = phase.manualDownloadUrl !== null ? "download" : !automatic ? "manual" : phase.overdue ? "overdue" : "idle";
      return {
        mark: wait === "idle" ? null : { kind: "available", label: "available", version },
        card: { kind: "ready", version, wait },
      };
    }
    case "failed":
      if (phase.code !== "network") {
        return { mark: { kind: "attention", label: "failed" }, card: { ...phase, code: phase.code } };
      }
      return { mark: null, card: { kind: "current", checkOverdue } };
    case "current":
      return { mark: null, card: { kind: "current", checkOverdue } };
  }
}

const markPriority: Record<UpdateMarkKind, number> = { attention: 4, busy: 3, reload: 2, available: 1 };
const higherMark = (current: Mark | null, next: Mark | null) =>
  next && (!current || markPriority[next.kind] > markPriority[current.kind]) ? next : current;

export const isSwitchingUpdate = (phase: UpdatePhase["kind"] | undefined) => phase === "applying" || phase === "recovering";
export const holdsWorkspaceForUpdate = (status: UpdateStatus | undefined) =>
  status?.kind === "managed" && (isSwitchingUpdate(status.phase.kind) || status.phase.kind === "attention");

export function presentUpdates({ status, reloadRequired, desktop }: {
  status: UpdateStatus | undefined;
  reloadRequired: boolean;
  desktop?: DesktopUpdateState | null;
}): { mark: Mark | null; card: CardState; automatic: boolean | null; checkOverdue: boolean; checkedAt: string | null } {
  const managed = status?.kind === "managed" ? status : null;
  const phase = managed?.phase;
  const automatic = managed?.automatic ?? null;
  const checkOverdue = managed?.checkOverdue ?? false;
  const checkedAt = managed?.checkedAt ?? null;
  let mark: Mark | null = null;
  let card: CardState = phase && phase.kind !== "available" && phase.kind !== "ready" ? phase : { kind: "current" };

  if (phase?.kind === "available" || phase?.kind === "ready") {
    const overdue = phase.kind === "ready" && phase.requiresNoRuns && phase.overdue;
    const runs = phase.requiresNoRuns && phase.runs > 0;
    const wait = !automatic ? "manual" : overdue ? (runs ? "overdue-runs" : "overdue") : runs ? "runs" : "away";
    card = { ...phase, wait };
    if (!automatic || overdue) mark = { kind: "available", label: "available", version: phase.version };
  }
  if (phase?.kind === "applying" || phase?.kind === "recovering") {
    mark = { kind: "busy", label: "busy" };
    card = phase;
  }
  if (phase?.kind === "failed" || phase?.kind === "attention") {
    mark = { kind: "attention", label: phase.kind };
    card = phase;
  }
  if (reloadRequired) {
    mark = higherMark(mark, { kind: "reload", label: "done" });
    if (mark?.kind === "reload") card = { kind: "reload", version: managed?.completion?.version ?? null };
  }
  const desktopMark = desktop ? presentDesktopUpdate(desktop).mark : null;
  return { mark: higherMark(mark, desktopMark), card, automatic, checkOverdue, checkedAt };
}
