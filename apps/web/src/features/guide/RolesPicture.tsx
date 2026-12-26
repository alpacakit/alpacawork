import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import type { GuideRole } from "./guide-definition";

/**
 * Who does what: you, over the coordinator (the AI you chat with) → two Tasks. Each Task holds its owner; beside it, in the
 * first a member, drawn dashed since a Task may have none, and in the second a child Task, which holds an owner of its own. The role
 * `lit` (filled) is the one the guide's balloon points at, so what is on the screen there and its place in the whole are
 * seen together. The same picture stands in the guide's balloon (`tone` "balloon", drawn in its inverted colours) and in
 * the card the bar's How it works opens ("page"). The words beside it say the same, so the picture is hidden from a
 * screen reader. The names are the ones the detail's history shows (reader's party tags).
 *
 * `lit` "sent" lights no one role but the way what you send goes, played over and over: you light, a dot runs down the
 * line to the coordinator, which lights, then on along the lines to the first Task's owner, which lights; each part
 * stays lit as the dot leaves it, then all go out together (styles/parts.css). With motion reduced the whole way stands
 * lit, with no dot.
 */
export function RolesPicture({ lit, tone = "balloon" }: { lit?: GuideRole; tone?: "balloon" | "page" }) {
  const { t } = useTranslation(["tree", "reader"]);
  const name = (role: "you" | "coordinator" | "self" | "member" | "child") => t(`reader:reportFeed.row.tag.${role}`);
  const c = TONES[tone];
  const sent = lit === "sent";
  // Where what is sent has got to, in order (1 first), on the way it goes; none when it is not played.
  const at = (step: number) => sent ? step : undefined;
  const owner = (step?: number) => <Box c={c} lit={lit === "owner"} title={name("self")} flow={step} owner />;
  // You over the coordinator, with an unseen copy under it, so the line on to the Tasks leaves the coordinator's middle.
  const you = (hidden: boolean) => <div className={cn("flex flex-col items-center", hidden && "invisible")}>
    {hidden && <span className={cn("h-3 border-l", c.line)} />}
    <Box c={c} title={name("you")} flow={hidden ? undefined : at(1)} />
    {!hidden && <span data-roles-flow-line={at(2)} data-roles-flow-way="down" className={cn("relative h-3 border-l", c.line)}>{flowDot(at(2))}</span>}
  </div>;
  return <div aria-hidden="true" data-roles-picture={tone} data-guide-roles={lit} className="flex items-center justify-center py-1.5 text-xs">
    <div className="flex flex-none flex-col items-center">
      {you(false)}
      <Box c={c} lit={lit === "coordinator"} title={name("coordinator")} under={t("tree:guide.roles.where")} flow={at(3)} />
      {you(true)}
    </div>
    {/* The two Tasks share one height, so the middle, where the coordinator's line comes in, always falls between them,
        whatever each holds in any language or width: the lit upright to the first Task ends exactly there. The line stands
        in this box, not beside it, so both are measured from the same edges; it reaches over the upright to close the
        corner. */}
    <div className="relative grid min-w-0 auto-rows-fr gap-2 ps-3 @max-[24rem]/roles:ps-2">
      <Line c={c} flow={at(4)} className="absolute top-[calc(50%-1px)] start-0 w-[calc(0.75rem+1px)] @max-[24rem]/roles:w-[calc(0.5rem+1px)]" />
      <Branch c={c} at="first" flow={at(5)}>
        <Frame c={c} title={t("tree:guide.roles.task")}>
          <div className="flex items-center gap-1.5">{owner(at(7))}<Line c={c} dashed grow /><Box c={c} dashed title={name("member")} under={t("tree:guide.roles.optional")} /></div>
        </Frame>
      </Branch>
      <Branch c={c} at="last">
        <Frame c={c} title={t("tree:guide.roles.task")}>
          {/* The owner level with the child's owner: as far up from the bottom as the child Task's padding and edge. In a
              narrow card (a phone's sheet) the child Task stands under the owner instead, so the longer names still fit. */}
          <div className="flex items-end gap-1.5 @max-[24rem]/roles:flex-col @max-[24rem]/roles:items-start">
            <div className="mb-[calc(0.5rem+1px)] flex flex-1 items-center gap-1.5 @max-[24rem]/roles:mb-0">
              {owner()}<Line c={c} grow className="@max-[24rem]/roles:hidden" />
            </div>
            <Frame c={c} title={name("child")}>{owner()}</Frame>
          </div>
        </Frame>
      </Branch>
    </div>
  </div>;
}

export type Tone = { line: string; box: string; lit: string; under: string; litUnder: string; frame: string; frameTitle: string };
export const TONES: Record<"balloon" | "page", Tone> = {
  // The balloon is ink on which the page's colour is the ink.
  balloon: { line: "border-raised/50", box: "border-raised/40 text-raised/85", lit: "border-raised bg-raised text-ink", under: "text-raised/60", litUnder: "text-muted",
    frame: "border-raised/25 bg-raised/5", frameTitle: "text-raised/60" },
  page: { line: "border-soft", box: "border-soft text-ink", lit: "border-ink bg-ink text-raised", under: "text-muted", litUnder: "text-raised/70",
    frame: "border-line bg-well", frameTitle: "text-muted" },
};

/** A role's box; with `flow`, a lit copy over it lights at that step of the way what is sent goes (RolesPicture). */
export function Box({ c, title, under, lit = false, dashed = false, flow, owner = false, className }: { c: Tone; title: string; under?: string; lit?: boolean; dashed?: boolean; flow?: number; owner?: boolean; className?: string }) {
  const shape = "flex flex-none flex-col items-center rounded-control border px-2 py-0.5 text-center";
  const words = (on: boolean) => <>
    <span className="text-sm font-semibold whitespace-nowrap">{title}</span>
    {under && <span className={cn("max-w-[7em] text-balance", on ? c.litUnder : c.under)}>{under}</span>}
  </>;
  return <span data-roles-owner={owner || undefined} className={cn(shape, "relative", dashed && "border-dashed", lit ? c.lit : c.box, className)}>
    {words(lit)}
    {flow !== undefined && <span data-roles-flow={flow} className={cn(shape, "absolute -inset-px", c.lit)}>{words(true)}</span>}
  </span>;
}

/** A Task as the box that holds who works in it, its kind named at its top. */
function Frame({ c, title, children }: { c: Tone; title: string; children: React.ReactNode }) {
  return <div className={cn("flex flex-col rounded-box border px-2 pt-0.5 pb-2 @max-[24rem]/roles:px-1.5", c.frame)}>
    <div className={cn("mb-1", c.frameTitle)}>{title}</div>
    <div className="my-auto">{children}</div>
  </div>;
}

function flowDot(step?: number) {
  return step !== undefined ? <span data-roles-flow-dot={step} className="pointer-events-none absolute z-1" /> : null;
}

/**
 * A short line on to the next box; dashed to one that may not be there. Inside a Task it may `grow`, so what it leads to
 * stands at the Task's end and both Tasks end alike.
 */
function Line({ c, dashed = false, grow = false, flow, className }: { c: Tone; dashed?: boolean; grow?: boolean; flow?: number; className?: string }) {
  return <span data-roles-flow-line={flow} data-roles-flow-way="right" className={cn("relative border-t", grow ? "min-w-3 flex-1" : "w-3 flex-none", dashed && "border-dashed", c.line, className)}>{flowDot(flow)}</span>;
}

/**
 * A Task on the line the coordinator's splits into: a tick level with the middle of its owner's box (the first one in
 * it), and the upright from the first Task's tick to the last's (each draws its half, across half the gap between them).
 */
function Branch({ c, at, flow, children }: { c: Tone; at: "first" | "last"; flow?: number; children: React.ReactNode }) {
  const across = flow !== undefined ? flow + 1 : undefined;
  const branch = useRef<HTMLDivElement>(null);
  const [tick, setTick] = useState<number>();
  // Measured, so it holds wherever a Task comes to hold its owner, in any language and width.
  useLayoutEffect(() => {
    const outer = branch.current, owner = outer?.querySelector<HTMLElement>("[data-roles-owner]");
    if (!outer || !owner) return;
    const measure = () => {
      const whole = outer.getBoundingClientRect(), box = owner.getBoundingClientRect();
      // In the branch's own pixels: the card it stands in may be drawn scaled while it opens.
      if (whole.height) setTick((box.top + box.height / 2 - whole.top) * outer.offsetHeight / whole.height);
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(outer);
    watch.observe(owner);
    return () => watch.disconnect();
  });
  return <div ref={branch} className="relative grid ps-3" style={tick === undefined ? undefined : { "--tick": `${tick}px` } as CSSProperties}>
    <span data-roles-flow-line={across} data-roles-flow-way="right" className={cn("absolute start-0 top-[calc(var(--tick,50%)-0.5px)] w-3 border-t", c.line)}>{flowDot(across)}</span>
    <span data-roles-flow-line={flow} data-roles-flow-way="up" className={cn("absolute start-0 border-s",
      at === "first" ? "top-[calc(var(--tick,50%)-0.5px)] -bottom-1" : "-top-1 bottom-[calc(100%-var(--tick,50%)-0.5px)]", c.line)}>{flowDot(flow)}</span>
    {children}
  </div>;
}
