import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

/** What tells an embed from the words round it: its ground, hairline and corners (a report's video wears it too). */
export const embedFrame = "overflow-hidden rounded-box border border-line bg-surface";

/**
 * The frame an embed stands in among the words (a deliverable, an HTML page): a hairline-delimited header for its
 * name, how it opens (`actions`) and how it is looked at (`modes`), over a quiet body, so media and prose never
 * compete with chrome.
 */
export function EmbedFrame({ caption, actions, modes, body, className, children, ...props }: Omit<ComponentProps<"section">, "aria-label"> & {
  "aria-label": string; caption?: string; actions?: ReactNode; modes?: ReactNode;
  body?: ComponentProps<"div"> & { [data: `data-${string}`]: unknown };
}) {
  return <section {...props} className={cn("flex min-w-0 flex-col", embedFrame, className)}>
    {(caption || actions || modes) && <header data-frame-header="" className="flex flex-col gap-2 border-b border-line px-3 py-2">
      <div className="flex min-w-0 items-center gap-2">
        <p data-frame-caption="" className="m-0 min-w-0 flex-1 text-sm font-semibold wrap-anywhere text-ink">{caption}</p>
        {actions && <div className="ms-auto flex shrink-0 items-center gap-1">{actions}</div>}
      </div>
      {modes}
    </header>}
    <div data-frame-body="" {...body} className={cn("flex min-w-0 flex-col gap-3 p-3", body?.className)}>{children}</div>
  </section>;
}
