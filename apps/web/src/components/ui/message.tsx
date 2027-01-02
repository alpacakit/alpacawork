import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "./button";
import { Icon, type IconName } from "./icon";
import { cn } from "@/lib/utils";
import { TextMark } from "./text-mark";
import { Words } from "./words";

/**
 * What a message is about, said by one icon and colour everywhere:
 *   error    something failed (a read, a save): the warning colour, a ring with "!"
 *   caution  something to heed before going on, or a part of the screen that cannot work: the warning colour, a triangle
 *   info     something to know, nothing failed (the version changed, not kept on this device): muted, a ring with "i"
 *   empty    nothing to show here yet: muted, the place's own icon (an open tray by default)
 *   waiting  under way, it comes back by itself: muted, a turning ring
 */
export type MessageTone = "error" | "caution" | "info" | "empty" | "waiting";
const LOOK: Record<MessageTone, { icon: IconName; color: string }> = {
  error: { icon: "error", color: "text-warn" },
  caution: { icon: "caution", color: "text-warn" },
  info: { icon: "info", color: "text-muted" },
  empty: { icon: "empty", color: "text-muted" },
  waiting: { icon: "pending", color: "text-muted" },
};

/**
 * Where it stands; the words and the press are the same in each, only their arrangement changes:
 *   page    the whole page is this message, centred (the workspace could not be shown)
 *   region  in place of a panel's or a list's content, centred in it (nothing found, a panel that could not be read)
 *   list    in place of a list's rows, centred near their top, with its press as quiet words that lead to another list
 *   section in place of a framed list's rows, centred in the frame, with its presses filled and outlined
 *   pane    a panel with its own gutters, with the action below the words on their leading edge
 *   line    one row among other content (the end of a list whose next page failed, what is not kept on this device)
 *   band    a note set apart in a well beside what it is about (what a final button will do, a notice over the list)
 */
export type MessageSize = "page" | "region" | "list" | "section" | "pane" | "line" | "band";
/** The centred arrangements: their box, the disc round the mark, the mark, the title, and the press that leads on. */
const BLOCK = {
  page: { box: "max-w-md gap-4", disc: "size-14 bg-surface", mark: "size-7", title: "text-lg font-semibold", press: "primary" },
  region: { box: "max-w-sm gap-4 py-8", disc: "size-10 bg-surface", mark: "size-5", title: "text-md font-medium", press: "primary" },
  list: { box: "gap-1 px-pane pt-8 pb-6", disc: "mt-2 mb-3 size-11 border-hairline border-lit-line bg-raised", mark: "size-5", title: "text-md font-semibold text-balance", press: "quiet" },
  section: { box: "max-w-lg gap-4 px-4 pt-5 pb-6", disc: "-mb-1 size-11 border-hairline border-lit-line bg-raised", mark: "size-5", title: "text-md font-semibold text-balance", press: "primary" },
} as const;
/** A press; what it returns, if a promise, keeps the button turning until it settles (else a moment, so the press is felt). */
export type MessageAction = { label: string; run: () => unknown; icon?: IconName; disabled?: boolean;
  /** What it started is still under way elsewhere (an update's answer being sent): turning and not pressed, focus kept. */
  busy?: boolean;
  /** The press's own marks, for what finds it (`data-archive-restore`). */
  data?: { [key: `data-${string}`]: string } };

/** Words that lead on, with their chevron: folded, the lines are of even length, no line breaks at a hyphen, and the chevron stays with the last word (U+2060 holds both). */
function LeadingOn({ words }: { words: string }) {
  return <Words said={words} className="text-balance">{words.replaceAll("-", "-\u2060")}{"\u2060"}<TextMark className="ms-1.5"><Icon name="right" className="size-3.5" /></TextMark></Words>;
}

const FELT_MS = 800;
/** A press, turning while what it started runs, and not pressed again meanwhile. */
function ActionButton({ action, size, variant }: { action: MessageAction; size: MessageSize; variant: "primary" | "outline" | "quiet" }) {
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const press = () => {
    if (busy || action.busy) return;
    setBusy(true);
    const started = Date.now();
    // Run in the press itself (a dialog it opens opens now); only its settling is waited for.
    let result: unknown;
    try { result = action.run(); } catch (error) { setBusy(false); throw error; }
    void Promise.resolve(result).catch(() => undefined).then(() =>
      setTimeout(() => { if (alive.current) setBusy(false); }, Math.max(0, FELT_MS - (Date.now() - started))));
  };
  return <Button type="button" {...action.data} data-message-action={variant === "primary" ? "main" : "second"} variant={variant} disabled={action.disabled}
    aria-disabled={busy || action.busy || undefined} onClick={press}
    className={cn("max-w-full whitespace-normal text-center [overflow-wrap:anywhere] aria-disabled:cursor-default", (size === "page" || size === "region") && "px-4 text-base")}>
    {busy || action.busy ? <Icon name="pending" className="size-3.5 animate-spin" /> : action.icon && <Icon name={action.icon} className="size-3.5" />}{variant === "quiet" ? <LeadingOn words={action.label} /> : action.label}
  </Button>;
}

/**
 * The one way the screen says what happened in a place and what to do next: a heading (what happened), a description
 * (why, or what comes next), and at most one main press with an optional second. Every full-page state, failed read,
 * empty list, notice and caution draws through this, so they look and line up alike; a place gives its words, never its
 * own look. A failure is an alert; a state that comes and goes (`live`) is said politely; a band or line that only stands
 * there is read in place.
 */
export function Message({ tone, size = "region", title, description, action, secondary, icon, className, live, quiet, ...data }: {
  tone: MessageTone; size?: MessageSize; title: ReactNode; description?: ReactNode;
  action?: MessageAction; secondary?: MessageAction; icon?: IconName; className?: string;
  /** Said to a screen reader as it changes (a state that comes and goes), rather than once as an alert. */
  live?: boolean;
  /** Read in place, never announced: one of a list of facts shown as a dialog opens (diagnostics' unreadable files). */
  quiet?: boolean;
} & { [key: `data-${string}`]: string | boolean | undefined }) {
  const look = LOOK[tone];
  const role = quiet ? undefined : live ? "status" : tone === "error" ? "alert" : size === "page" || size === "region" ? "status" : undefined;
  const block = size === "page" || size === "region" || size === "list" || size === "section" ? BLOCK[size] : undefined;
  const mark = <Icon name={icon ?? look.icon} aria-hidden="true"
    className={cn("flex-none", look.color, tone === "waiting" && "animate-spin-slow", block?.mark ?? "size-4")} />;
  // Narrow band actions stack below the text, indented by the icon (size-4) and the gap beside it (gap-x-2), 6 in all, to align with the text column.
  const buttons = (action || secondary) && <div data-message-actions className={cn("flex flex-wrap gap-2", block && "justify-center", size === "pane" && "col-start-2", size === "band" && "narrow:ps-6")}>
    {action && <ActionButton action={action} size={size} variant={block?.press ?? "outline"} />}
    {secondary && <ActionButton action={secondary} size={size} variant="outline" />}
  </div>;
  const common = { ...data, role, "aria-live": live ? "polite" as const : undefined, "data-message": tone, "data-message-size": size };
  if (size === "pane") return <div {...common} className={cn("grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-2 gap-y-3 py-4 text-sm", className)}>
    <TextMark>{mark}</TextMark>
    <div className="[overflow-wrap:anywhere] [word-break:auto-phrase]">
      <div className="font-medium text-ink">{title}</div>
      {description && <div className="mt-1 text-balance text-muted">{description}</div>}
    </div>
    {buttons}
  </div>;
  // The mark stands on the words' first line. On wide viewports (and line messages), presses sit beside and centered on the words; on narrow bands they stack below the text.
  if (!block) return <div {...common} className={cn("flex min-w-0 flex-wrap items-center gap-x-2 gap-y-2 text-sm",
      size === "band" && "rounded-box border border-line bg-well px-3 py-2 narrow:flex-col narrow:items-stretch", className)}>
    <div className={cn("flex min-w-0 flex-1 basis-54 items-baseline gap-x-2", size === "band" && "narrow:basis-auto")}>
      <TextMark>{mark}</TextMark>
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <span className="text-ink">{title}</span>
        {description && (typeof description === "string" ? <span className="text-muted"> {description}</span> : <div className="mt-1 text-muted">{description}</div>)}
      </div>
    </div>
    {buttons}
  </div>;
  const words = cn("m-0 text-ink [overflow-wrap:anywhere] [word-break:auto-phrase]", block.title);
  return <div {...common} className={cn("mx-auto flex w-full min-w-0 flex-col items-center text-center", block.box, className)}>
    <span className={cn("grid place-items-center rounded-full", block.disc)}>{mark}</span>
    <div className="flex min-w-0 flex-col gap-1">
      {size === "page" ? <h2 className={words}>{title}</h2>
        : <p className={words}>{title}</p>}
      {description && <div className={cn("m-0 text-muted [overflow-wrap:anywhere] [word-break:auto-phrase]", size === "page" ? "text-base" : "text-sm")}>{description}</div>}
    </div>
    {buttons}
  </div>;
}
