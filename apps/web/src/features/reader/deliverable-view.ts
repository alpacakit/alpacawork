export type DeliverableMode = "whole" | "change" | "compare";

export function deliverableView(requested: DeliverableMode, version: { number: number; change: string | null } | null | undefined,
  parts: readonly { role: string }[], base: number | null | undefined) {
  const available = {
    whole: true,
    change: !!version && (!!version.change || parts.some(part => part.role === "change")),
    compare: !!version && !!base && base !== version.number,
  };
  return { available, mode: available[requested] ? requested : "whole" as const };
}
