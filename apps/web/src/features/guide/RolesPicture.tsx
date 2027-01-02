import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import type { GuideRole } from "./guide-definition";

/**
 * Who does what, in a balloon: you, over the coordinator (the AI you chat with) → two Tasks. Each Task holds its owner;
 * beside it, in the first a member, drawn dashed since a Task may have none, and in the second a child Task, which holds
 * an owner of its own. The words beside it say the same, so the picture is hidden from a screen reader. The names are
 * the ones the detail's history shows (reader's party tags).
 *
 * `lit` "owner" fills the owners: who is at work on the row the balloon points at. "sent" lights the way what you send
 * goes, played over and over: you light, a dot runs down the line to the coordinator, which lights, then on along the
 * lines to the first Task's owner, which lights; each part stays lit as the dot leaves it, then all go out together
 * (styles/parts.css). With motion reduced the whole way stands lit, with no dot.
 */
export function RolesPicture({ lit }: { lit: GuideRole }) {
  const { t } = useTranslation(["tree", "reader"]);
  const name = (role: "you" | "coordinator" | "self" | "member" | "child") => t(`reader:reportFeed.row.tag.${role}`);
  const sent = lit === "sent";
  // Where what is sent has got to, in order (1 first), on the way it goes; none when it is not played.
  const at = (step: number) => sent ? step : undefined;
  const owner = (step?: number) => <Box lit={lit === "owner"} title={name("self")} flow={step} owner />;
  // You over the coordinator, with an unseen copy under it, so the line on to the Tasks leaves the coordinator's middle.
  const you = (hidden: boolean) => <div className={cn("flex flex-col items-center", hidden && "invisible")}>
    {hidden && <span className={cn("h-3 border-l", LINE)} />}
    <Box title={name("you")} flow={hidden ? undefined : at(1)} />
    {!hidden && <span data-roles-flow-line={at(2)} data-roles-flow-way="down" className={cn("relative h-3 border-l", LINE)}>{flowDot(at(2))}</span>}
  </div>;
  return <div aria-hidden="true" data-guide-roles={lit} className="flex items-center justify-center py-1.5 text-xs">
    <div className="flex flex-none flex-col items-center">
      {you(false)}
      <Box title={name("coordinator")} under={t("tree:guide.roles.where")} flow={at(3)} />
      {you(true)}
    </div>
    {/* The two Tasks share one height, so the middle, where the coordinator's line comes in, always falls between them,
        whatever each holds in any language or width: the lit upright to the first Task ends exactly there. The line stands
        in this box, not beside it, so both are measured from the same edges; it reaches over the upright to close the
        corner. */}
    <div className="relative grid min-w-0 auto-rows-fr gap-2 ps-3">
      <Line flow={at(4)} className="absolute top-[calc(50%-1px)] start-0 w-[calc(0.75rem+1px)]" />
      <Branch at="first" flow={at(5)}>
        <Frame title={t("tree:guide.roles.task")}>
          <div className="flex items-center gap-1.5">{owner(at(7))}<Line dashed grow /><Box dashed title={name("member")} under={t("tree:guide.roles.optional")} /></div>
        </Frame>
      </Branch>
      <Branch at="last">
        <Frame title={t("tree:guide.roles.task")}>
          {/* The owner level with the child's owner: as far up from the bottom as the child Task's padding and edge. */}
          <div className="flex items-end gap-1.5">
            <div className="mb-[calc(0.5rem+1px)] flex flex-1 items-center gap-1.5">
              {owner()}<Line grow />
            </div>
            <Frame title={name("child")}>{owner()}</Frame>
          </div>
        </Frame>
      </Branch>
    </div>
  </div>;
}

/** The balloon is ink on which the page's colour is the ink. */
const LINE = "border-raised/50", BOX = "border-raised/40 text-raised/85", LIT = "border-raised bg-raised text-ink";

/** A role's box; with `flow`, a lit copy over it lights at that step of the way what is sent goes (RolesPicture). */
function Box({ title, under, lit = false, dashed = false, flow, owner = false }: { title: string; under?: string; lit?: boolean; dashed?: boolean; flow?: number; owner?: boolean }) {
  const shape = "flex flex-none flex-col items-center rounded-control border px-2 py-0.5 text-center";
  const words = (on: boolean) => <>
    <span className="text-sm font-semibold whitespace-nowrap">{title}</span>
    {under && <span className={cn("max-w-[7em] text-balance", on ? "text-muted" : "text-raised/60")}>{under}</span>}
  </>;
  return <span data-roles-owner={owner || undefined} className={cn(shape, "relative", dashed && "border-dashed", lit ? LIT : BOX)}>
    {words(lit)}
    {flow !== undefined && <span data-roles-flow={flow} className={cn(shape, "absolute -inset-px", LIT)}>{words(true)}</span>}
  </span>;
}

/** A Task as the box that holds who works in it, its kind named at its top. */
function Frame({ title, children }: { title: string; children: React.ReactNode }) {
  return <div className={"flex flex-col rounded-box border border-raised/25 bg-raised/5 px-2 pt-0.5 pb-2"}>
    <div className="mb-1 text-raised/60">{title}</div>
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
function Line({ dashed = false, grow = false, flow, className }: { dashed?: boolean; grow?: boolean; flow?: number; className?: string }) {
  return <span data-roles-flow-line={flow} data-roles-flow-way="right" className={cn("relative border-t", grow ? "min-w-3 flex-1" : "w-3 flex-none", dashed && "border-dashed", LINE, className)}>{flowDot(flow)}</span>;
}

/**
 * A Task on the line the coordinator's splits into: a tick level with the middle of its owner's box (the first one in
 * it), and the upright from the first Task's tick to the last's (each draws its half, across half the gap between them).
 */
function Branch({ at, flow, children }: { at: "first" | "last"; flow?: number; children: React.ReactNode }) {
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
    <span data-roles-flow-line={across} data-roles-flow-way="right" className={cn("absolute start-0 top-[calc(var(--tick,50%)-0.5px)] w-3 border-t", LINE)}>{flowDot(across)}</span>
    <span data-roles-flow-line={flow} data-roles-flow-way="up" className={cn("absolute start-0 border-s",
      at === "first" ? "top-[calc(var(--tick,50%)-0.5px)] -bottom-1" : "-top-1 bottom-[calc(100%-var(--tick,50%)-0.5px)]", LINE)}>{flowDot(flow)}</span>
    {children}
  </div>;
}
