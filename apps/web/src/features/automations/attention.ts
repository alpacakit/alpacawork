import type { Automation } from "./shape";

const failed = { label: "runs.state.failed", tone: "error", icon: "error", color: "text-error",
  next: "band.checkProgram", action: "history" } as const;
const off = { label: "mark.off", tone: "info", icon: "info", color: "text-muted",
  next: "band.checkProgram", action: "history" } as const;
const offAfterFailures = { ...off, label: "attention.failedOff", tone: failed.tone, icon: failed.icon, color: failed.color,
  reason: "reason.consecutive_failures" } as const;
const recovery = {
  failed,
  disabled: off,
  consecutive_failures: offAfterFailures,
  program_contract_changed: { ...off, reason: "reason.program_contract_changed", next: "band.updateProgram", action: null },
  program_timeout: { ...failed, next: "band.checkTimeout" },
  destination: { ...failed, next: "band.checkDestination" },
  unknown_result: { ...failed, next: "band.checkDelivery" },
  ai_unavailable: { ...failed, next: "band.checkAi", action: "ai" },
  stopping: { label: "attention.stopping", tone: "info", icon: "stopped", color: "text-muted" },
  // A new version waiting to be turned on is the person's turn, not a failure.
  awaiting_enable: { label: "mark.awaiting", tone: "info", icon: "review", color: "text-turn" },
} as const;

/** One status for the table, home, and reader, with recovery tied to the failed run. */
export function automationAttention(automation: Pick<Automation, "attention" | "disabledReason" | "enabled">) {
  const find = (kind: Automation["attention"][number]["kind"]) => automation.attention.find(item => item.kind === kind);
  const disabled = find("disabled");
  const run = find("failed");
  if (disabled && !automation.enabled) {
    if (automation.disabledReason === "consecutive_failures")
      return { at: disabled.at, display: offAfterFailures, band: offAfterFailures, run };
    const display = automation.disabledReason === "program_contract_changed" ? recovery.program_contract_changed : off;
    return { at: disabled.at, display, band: display };
  }
  if (run) {
    const display = failureRecovery(run);
    return { at: run.at, display, band: display, run };
  }
  const stopping = find("stopping");
  if (stopping) return { at: stopping.at, display: recovery.stopping };
  const awaiting = find("awaiting_enable");
  return awaiting ? { at: awaiting.at, display: recovery.awaiting_enable } : null;
}

/** Whether it failed and still asks for a look, turned off for it or not: what a list puts first and says in red. */
export function isFailing(automation: Parameters<typeof automationAttention>[0]): boolean {
  return automationAttention(automation)?.display.tone === "error";
}

export function failureRecovery(run: { reasonKind: string | null; httpStatus?: number | null; destinationFailed?: boolean }) {
  if (run.reasonKind === "ai_unavailable") return recovery.ai_unavailable;
  if (run.reasonKind === "program_timeout" || run.reasonKind === "timeout") return recovery.program_timeout;
  if (run.reasonKind === "unknown_result") return recovery.unknown_result;
  if (run.reasonKind === "destination_missing" || run.httpStatus || run.destinationFailed) return recovery.destination;
  return failed;
}
