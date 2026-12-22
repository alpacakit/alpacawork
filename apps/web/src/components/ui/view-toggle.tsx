import { cn } from "@/lib/utils";
import { Icon, type IconName } from "./icon";

/**
 * A choice of how one thing is drawn (a preview or its source, a diff side by side or in one column): icons in a sunk
 * track, the chosen one on the tint. Each face stands 2px inside the track (28px high; 36 on a phone or under a
 * finger), and a finger's reach runs on past the face.
 */
export function ViewToggle<K extends string>({ label, items, value, onChange, ...data }: {
  label: string; items: readonly { key: K; icon: IconName; label: string }[]; value: K; onChange: (next: K) => void;
  [data: `data-${string}`]: unknown;
}) {
  return <div role="group" aria-label={label} {...data}
    className="frame-control-0.5 flex shrink-0 items-center gap-0.5 bg-well [--touch-room-x:1px]">
    {items.map(item => <button key={item.key} type="button" aria-label={item.label} aria-pressed={item.key === value}
      title={item.label} onClick={() => onChange(item.key)}
      className={cn("touch-target inline-flex size-6 shrink-0 cursor-pointer touch-manipulation items-center justify-center rounded-inner border-0 bg-transparent p-0 text-muted transition-colors duration-(--motion-fast) ease-out",
        "hover:bg-hover hover:text-ink active:bg-press aria-pressed:bg-tint aria-pressed:text-ink aria-pressed:hover:bg-tint aria-pressed:active:bg-tint-strong",
        "narrow:size-8 pointer-coarse:size-8")}>
      <Icon name={item.icon} className="size-3.5" />
    </button>)}
  </div>;
}
