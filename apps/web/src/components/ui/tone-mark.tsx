import { Icon, type IconName } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

/** How something stands, as its mark tells it. */
export type Tone = "ok" | "info" | "new" | "busy" | "warn";

const MARK: Record<Tone, { icon: IconName; className: string }> = {
  ok: { icon: "check", className: "bg-[color:color-mix(in_oklab,var(--done)_14%,transparent)] text-done" },
  info: { icon: "info", className: "bg-[color:color-mix(in_oklab,var(--ink)_6%,transparent)] text-muted" },
  new: { icon: "arrowDown", className: "bg-[color:color-mix(in_oklab,var(--changed)_14%,transparent)] text-changed" },
  busy: { icon: "pending", className: "bg-[color:color-mix(in_oklab,var(--ink)_6%,transparent)] text-muted" },
  warn: { icon: "warn", className: "bg-[color:color-mix(in_oklab,var(--warn)_14%,transparent)] text-warn" },
};

/** The round mark that leads a state: `large` beside a title and its lines, `small` inside a title's own line (in a TextMark). */
export function ToneMark({ tone, size = "small", className }: { tone: Tone; size?: "small" | "large"; className?: string }) {
  const { icon, className: look } = MARK[tone], large = size === "large";
  return <span className={cn("grid place-items-center rounded-full", large ? "size-9" : "size-6", look, className)}>
    <Icon name={icon} className={cn(large ? "size-4.5" : "size-3.5", tone === "busy" && "animate-spin-slow")} strokeWidth={large ? 2.25 : 2.5} />
  </span>;
}
