import { deviceValue, jsonCodec } from "@/lib/device-storage";

const KEPT = 3;
/** The checks whose detail was last opened on this device, the last first: what the choices of a check begin with. */
export const seenChecks = deviceValue<readonly string[]>("alpacawork.analysis-seen-checks",
  jsonCodec<readonly string[]>(value => Array.isArray(value) && value.every(key => typeof key === "string") ? value.slice(0, KEPT) : null), []);
export const rememberCheck = (check: string) => {
  const before = seenChecks.get();
  if (before[0] !== check) seenChecks.set([check, ...before.filter(key => key !== check)].slice(0, KEPT));
};
