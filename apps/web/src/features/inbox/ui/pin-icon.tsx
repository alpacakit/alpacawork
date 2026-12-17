import { cn } from "@/lib/utils";

/** A push pin, drawn like the shared `Icon` (24 grid, current colour, 1.5 stroke); the shared set has no pin. */
export function PinIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      data-icon="pin"
      className={cn("size-(--inbox-sp-4) flex-none", className)}
    >
      <path d="M12 17v5M9 10.76V6h6v4.76l2.5 2.74a1 1 0 0 1-.74 1.67H7.24a1 1 0 0 1-.74-1.67z" />
      <path d="M8 2h8" />
    </svg>
  );
}
