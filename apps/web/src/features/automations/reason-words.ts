import type { TFunction } from "i18next";

/** Why a run did not go through, for the screens that stand without the automations' own (words.ts): the start loads this. */
type T = TFunction<"automations">;
/** The same words by a key made at run time (i18next.config.ts keeps these keys). */
export const say = (t: T, key: string, options?: Record<string, unknown>): string => (t as unknown as (key: string, options?: Record<string, unknown>) => string)(key, options);

/** The screen's words for a server's reason kind: `limit:tasks.create` says the operation whose limit it met. Words that name the task a run waited on take it from the recorded `reason`. */
export function reasonWords(t: T, kind: string, reason?: string | null): string | null {
  if (kind === "limit:agent.run" || kind === "limit:coordinator.run") return t("runs.reason.limitAsk");
  if (kind === "limit:tasks.create" || kind === "limit:tasks.createAndRequest" || kind === "limit:tasks.request") return t("runs.reason.limitTasks");
  if (kind.startsWith("limit:")) return t("runs.reason.limit", { name: kind.slice("limit:".length) });
  switch (kind) {
    case "destination_missing": return t("runs.reason.destination_missing");
    case "timeout": return t("runs.reason.program_timeout");
    case "unavailable": return t("runs.reason.ai_unavailable");
    case "skipped": return t("runs.state.skipped");
    default: return knownWords(t, `runs.reason.${kind}`, { reason });
  }
}

/** The screen's words for a key made from a server's kind, or null when it has none (a kind newer than the screen). */
export function knownWords(t: T, key: string, options?: Record<string, unknown>): string | null {
  const words = say(t, key, options);
  return words && words !== key && !words.endsWith(key) ? words : null;
}
