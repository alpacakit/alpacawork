import { cn } from "@/lib/utils";

/** Filled rounded square verdict mark, distinct from circular report marks. */
export function VerdictSquare({
  kind,
  size = "md",
}: {
  kind: "ok" | "ng";
  size?: "sm" | "md";
}) {
  return (
    <span
      aria-hidden
      data-verdict-square={kind}
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-mark text-on-status",
        size === "sm" ? "size-3.5" : "size-4",
        kind === "ok" ? "bg-done" : "bg-(--sent-back)",
      )}
    >
      <svg
        viewBox="0 0 12 12"
        className={size === "sm" ? "size-2" : "size-2.5"}
        fill="none"
        stroke="currentColor"
        strokeWidth={2.2}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d={kind === "ok" ? "M2.5 6.25 5 8.5l4.5-5" : "M3 3l6 6M9 3 3 9"} />
      </svg>
    </span>
  );
}
