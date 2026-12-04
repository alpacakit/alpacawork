import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import type { GuideRole } from "./guide-definition";

/**
 * Who does what: you, over the coordinator (the AI you chat with) → two Tasks. Each Task holds its owner; the first also a
 * member, drawn dashed since a Task may have none; the second a child Task, which holds an owner of its own. The role
 * `lit` (filled) is the one the guide's balloon points at, so what is on the screen there and its place in the whole are
 * seen together. The same picture stands in the guide's balloon (`tone` "balloon", drawn in its inverted colours) and in
 * the card the bar's How it works opens ("page"). The words beside it say the same, so the picture is hidden from a
 * screen reader. The names are the ones the detail's history shows (reader's party tags).
 */
export function RolesPicture({ lit, tone = "balloon" }: { lit?: GuideRole; tone?: "balloon" | "page" }) {
  const { t } = useTranslation(["tree", "reader"]);
  const name = (role: "you" | "coordinator" | "self" | "member" | "child") => t(`reader:reportFeed.row.tag.${role}`);
  const c = TONES[tone];
  const owner = <Box c={c} lit={lit === "owner"} title={name("self")} />;
  return <div aria-hidden="true" data-roles-picture={tone} data-guide-roles={lit} className="flex items-center gap-1.5 py-1.5 pr-2 text-xs">
    <div className="flex flex-col items-center">
      <Box c={c} title={name("you")} />
      <span className={cn("h-3 border-l", c.line)} />
      <Box c={c} lit={lit === "coordinator"} title={name("coordinator")} under={t("tree:guide.roles.where")} />
    </div>
    <Branch c={c} />
    <div className="flex flex-col gap-2">
      <Frame c={c} title={t("tree:guide.roles.task")}>
        <div className="flex items-center gap-1.5">{owner}<Line c={c} dashed /><Box c={c} dashed title={name("member")} under={t("tree:guide.roles.optional")} /></div>
      </Frame>
      <Frame c={c} title={t("tree:guide.roles.task")}>
        <div className="flex flex-col items-start gap-1.5">
          {owner}
          <Frame c={c} title={name("child")}>{owner}</Frame>
        </div>
      </Frame>
    </div>
  </div>;
}

type Tone = { line: string; box: string; lit: string; under: string; litUnder: string; frame: string; frameTitle: string; stroke: string };
const TONES: Record<"balloon" | "page", Tone> = {
  // The balloon is ink on which the page's colour is the ink.
  balloon: { line: "border-bg/50", box: "border-bg/40 text-bg/85", lit: "border-bg bg-bg text-ink", under: "text-bg/60", litUnder: "text-muted",
    frame: "border-bg/25 bg-bg/5", frameTitle: "text-bg/60", stroke: "stroke-bg/50" },
  page: { line: "border-soft", box: "border-soft text-ink", lit: "border-ink bg-ink text-bg", under: "text-muted", litUnder: "text-bg/70",
    frame: "border-line bg-well", frameTitle: "text-muted", stroke: "stroke-soft" },
};

function Box({ c, title, under, lit = false, dashed = false }: { c: Tone; title: string; under?: string; lit?: boolean; dashed?: boolean }) {
  return <span className={cn("flex flex-none flex-col items-center rounded-md border px-2 py-0.5 text-center", dashed && "border-dashed",
    lit ? c.lit : c.box)}>
    <span className="text-sm font-semibold whitespace-nowrap">{title}</span>
    {under && <span className={cn("max-w-[7em] text-balance", lit ? c.litUnder : c.under)}>{under}</span>}
  </span>;
}

/** A Task as the box that holds who works in it, its kind named at its top. */
function Frame({ c, title, children }: { c: Tone; title: string; children: React.ReactNode }) {
  return <div className={cn("rounded-lg border px-2 pt-0.5 pb-2", c.frame)}>
    <div className={cn("mb-1", c.frameTitle)}>{title}</div>
    {children}
  </div>;
}

/** A short line on to the next box; dashed to one that may not be there. */
function Line({ c, dashed = false }: { c: Tone; dashed?: boolean }) {
  return <span className={cn("w-3 flex-none border-t", dashed && "w-2 border-dashed", c.line)} />;
}

/** One line splitting in two, up and down, to the two Tasks. */
function Branch({ c }: { c: Tone }) {
  // As tall as the two Tasks beside it, its ends near the middle of each: the second Task is the taller.
  return <svg viewBox="0 0 16 100" preserveAspectRatio="none" className={cn("w-4 flex-none self-stretch", c.stroke)} fill="none" strokeWidth={1}>
    <path d="M0 50h6M6 50V18h10M6 50v42h10" vectorEffect="non-scaling-stroke" />
  </svg>;
}
