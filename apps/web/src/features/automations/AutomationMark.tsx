import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { ProjectTile } from "@/components/ui/project-tile";
import { Tag } from "@/components/ui/tag";
import { CapCentred } from "@/components/ui/text-mark";
import { Tip } from "@/components/ui/tip";
import { useProjectMarks } from "@/data/project-marks";
import { nameMarks, type NameMark } from "@/domain/automations";
import { cn } from "@/lib/utils";
import { formatLogTime } from "@/domain/time";
import type { automationAttention } from "./attention";
import type { Automation } from "./shape";

/** A row's button stretched over the whole row, shared across the automation list, its runs and the home rows. */
export const ROW_COVER = "focus-cover";

const RULE = "before:absolute before:top-0 before:h-px before:bg-line before:content-[''] first:before:hidden";
/** What is pressed of a row of the automations screen: a rounded box hanging past the text rail, clear of the rules between rows (`row-ground`). */
export const LIST_GROUND = "hang row-ground hover:[--row-ground:var(--hover)]";
/** Below this (phones and narrow split panes) a row's status and tags go under its name, so the name keeps the width. */
export const isCompact = (width: number) => width < 544;
/** A row of the automations screen pressed as a whole (the table, all runs). */
export const LIST_ROW = `${LIST_GROUND} before:inset-x-(--hang) ${RULE}`;
/** The box of a row that holds more than what is pressed (a run and what it opens), with `LIST_GROUND` on the press inside. */
export const LIST_BOX = `relative before:inset-x-0 ${RULE}`;

/** Shows the owning project's tile (matching task rows) or a globe icon for a global automation. */
export function AutomationScopeTile({ project }: { project: string | null }) {
  const { t } = useTranslation("automations");
  const marks = useProjectMarks();
  if (project === null) {
    return <CapCentred><span role="img" aria-label={t("scope.global")} title={t("scope.global")} className="flex">
      <Icon name="globe" className="size-3.5 text-muted" />
    </span></CapCentred>;
  }
  const mark = marks.get(project);
  if (!mark) return null;
  return <CapCentred><ProjectTile name={mark.name} color={mark.color} size={16} label={mark.name} /></CapCentred>;
}

type Attention = ReturnType<typeof automationAttention>;
type Marked = Pick<Automation, "enabled" | "everEnabled" | "awaitingEnable" | "disabledReason" | "builtin">;

/**
 * The tags beside a name, less what stands around them already says: the status next to it, or, on a row with a switch
 * (`switched`), the switch that says it is off.
 */
export function shownMarks(automation: Marked, attention: Attention, switched = false): NameMark[] {
  const said: Record<NameMark, boolean> = { draft: false, off: switched || !!attention, awaiting: attention?.display.label === "mark.awaiting" };
  return nameMarks(automation).filter(mark => !said[mark]);
}

/** `awaitingSaid`: a band below already says a new version waits. */
export function AutomationMark({ automation, attention = null, switched, awaitingSaid }: { automation: Marked; attention?: Attention; switched?: boolean; awaitingSaid?: boolean }) {
  const { t } = useTranslation("automations");
  return shownMarks(automation, attention, switched).filter(mark => !(awaitingSaid && mark === "awaiting")).map(mark =>
    <Tag key={mark} data-automation-mark={mark} className={mark === "awaiting" ? "text-turn" : undefined}>{t(`mark.${mark}`)}</Tag>);
}

export function BuiltinMark() {
  const { t } = useTranslation("automations");
  return <Tip hover body={t("builtin.about")}>
    <button type="button" data-automation-mark="builtin"
      className="touch-target relative z-1 inline-flex flex-none cursor-pointer rounded-full hover:bg-hover [--touch-room-y:--spacing(3)]">
      <Tag>{t("builtin.badge")}</Tag>
    </button>
  </Tip>;
}

/** What asks for a look, by a shape and a colour as well as a word, and when it arose. */
export function AttentionLabel({ attention }: { attention: NonNullable<Attention> }) {
  const { t, i18n } = useTranslation("automations");
  const { display } = attention;
  return <span data-automation-attention={display.label} className="min-w-0 truncate tabular-nums">
    <span className={cn(display.color, display.color === "text-error" && "font-semibold")}>
      <Icon name={display.icon} aria-hidden="true" className="me-1 inline size-3 align-[-0.125em]" />{t(display.label)}</span>
    {" "}{formatLogTime(attention.at, i18n.language)}
  </span>;
}
