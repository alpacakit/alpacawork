import type { FieldValues } from "react-hook-form";
import type { useWriteIntent } from "@/data/write-intent";
import type { ServerForm } from "@/features/forms/server-form";

type Intent<P, R> = ReturnType<typeof useWriteIntent<P, R>>;
type FormRecovery = Pick<ServerForm<FieldValues>, "retainCheckFailure" | "clearFailure">;

/** Settings check their existing writes in save order before accepting a new baseline. */
export function settingsWrites<P, R>(intents: readonly Intent<P, R>[], send: Parameters<Intent<P, R>["retrySame"]>[0]) {
  const pending = intents.some(intent => intent.status === "pending");
  const pendingChecks = intents.filter(intent => intent.status === "unconfirmed");
  const unconfirmed = pendingChecks.length > 0;
  return {
    pending, unconfirmed, checkKey: pendingChecks[0]?.key, busy: pending || unconfirmed,
    blocked: intents.some(intent => intent.blocked),
    unproven: intents.some(intent => intent.unproven),
    async check(form: FormRecovery, confirmed?: (payload: P, result: R) => void) {
      try {
        for (const intent of pendingChecks) {
          const replay = intent.retrySame(send);
          if (!replay) return "retained";
          const result = await replay;
          confirmed?.(intent.payload!, result);
        }
        return "complete";
      } catch (error) {
        return form.retainCheckFailure(error) ? "retained" : "refused";
      }
    },
    clear(form: FormRecovery) {
      for (const intent of intents) intent.reset();
      form.clearFailure();
    },
  };
}
