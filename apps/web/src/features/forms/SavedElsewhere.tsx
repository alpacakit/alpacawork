import { Button } from "@/components/ui/button";

/** What stands saved where someone else's save came first, under the box that keeps what was typed; `onTake` puts it there. */
export function SavedElsewhere({ id, text, label, empty, take, onTake }: {
  id: string; text: string; label: string; empty: string; take: string; onTake: () => void;
}) {
  return <>
    <p id={`${id}-saved`} className="m-0 text-sm text-muted">{label}</p>
    <div data-saved-elsewhere role="group" tabIndex={0} aria-labelledby={`${id}-saved`} dir="auto"
      className="max-h-[min(16rem,35dvh)] w-full overflow-y-auto rounded-box border border-line px-3 py-2 whitespace-pre-wrap [overflow-wrap:anywhere]">
      {text || <span className="text-muted">{empty}</span>}
    </div>
    <Button type="button" variant="outline" onClick={onTake}>{take}</Button>
  </>;
}
