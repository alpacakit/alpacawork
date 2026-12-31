import type { TFunction } from "i18next";
import type { RunAvailability } from "@alpacawork/contract/run-failure";
import { resetWords } from "./limits";

/** What the backend observed when a Run failed: the cause, for a limit when it lifts, and for a missing sign-in its command. */
export type ErrorCause = RunAvailability;
type CauseKind = ErrorCause["cause"];
/** The one place a failure's known cause has words. */
export const runCauseKey = {
  model_capacity: "modelCapacity",
  weekly_limit: "weeklyLimit",
  session_limit: "sessionLimit",
  model_limit: "modelLimit",
  usage_limit: "usageLimit",
  agent_unavailable: "agentUnavailable",
  signed_out: "signedOut",
} as const satisfies Record<CauseKind, string>;
/** A cause that lifts with time on the same AI: a stop on it may continue by itself once it lifts. */
export const isUsageLimit = (cause: CauseKind) =>
  cause === "weekly_limit" || cause === "session_limit" || cause === "model_limit" || cause === "usage_limit";
/**
 * The sentence said for the user's turn on that failure. While a limit's reset is still ahead it says when, so the
 * person can tell whether waiting for the same AI is worth it; a reset already past is not said. A missing sign-in says
 * the command that signs in.
 */
export const causeSentence = (error: ErrorCause, t: TFunction<"ui">, now: number, locale: string) => {
  if (error.cause === "signed_out") return causeReason(error, t);
  const reset = resetWords(error.resetsAt ?? null, now, locale, t as (key: string, options?: Record<string, unknown>) => string);
  return reset ? t("ui:run.causeWithReset", { reason: causeReason(error, t), reset }) : t(`ui:run.cause.${runCauseKey[error.cause]}`);
};
/** The same cause as a short reason, said where a failure's line already says that it failed (the coordinator's turn). */
export const causeReason = ({ cause, signIn }: ErrorCause, t: TFunction<"ui">) => {
  const reason = t(`ui:run.causeReason.${runCauseKey[cause]}`);
  return signIn ? t("ui:run.causeWithSignIn", { reason, command: signIn }) : reason;
};
/** The same cause as a short name, said where the AI stack carried the work on ("stopped on <name>") and on a stopped row. */
export const limitName = (cause: CauseKind, t: TFunction<"ui">) => t(`ui:run.limitName.${runCauseKey[cause]}`);
