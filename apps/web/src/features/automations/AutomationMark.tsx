import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { ProjectTile } from "@/components/ui/project-tile";
import { Tag } from "@/components/ui/tag";
import { CapCentred } from "@/components/ui/text-mark";
import { Tip } from "@/components/ui/tip";
import { useProjectMarks } from "@/data/project-marks";
import { nameMark } from "@/domain/automations";
import { cn } from "@/lib/utils";
import { formatLogTime } from "@/domain/time";
import type { automationAttention } from "./attention";
import type { Automation } from "./shape";

/** Stretched row button overlay with inset focus ring, shared across automation list and home attention rows. */
export const ROW_COVER = "after:absolute after:inset-0 after:content-[''] focus-visible:outline-none! focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring";

/**
 * A row of the automations screen (the table, all runs, one automation's history): its ground is a rounded box hanging
 * past the text rail, and only a rule stands between rows. A picked (`aria-current`) or opened (`data-open`) row has no
 * rule against its ground.
 */
export const LIST_ROW = "relative -mx-2 rounded-lg px-2 before:absolute before:inset-x-2 before:top-0 before:h-px before:bg-rule before:content-[''] first:before:hidden aria-[current=true]:before:hidden [[aria-current=true]+&]:before:hidden data-open:before:hidden [[data-open]+&]:before:hidden";

/** Expands a phone tap target around an inline `ref` button without inflating its visual line height. */
export const REF_TOUCH = "relative narrow:after:absolute narrow:after:-inset-x-2 narrow:after:-inset-y-3 narrow:after:content-['']";

/** Shows the owning project's tile (matching task rows) or a globe icon for a global automation. */
export function AutomationScopeTile({ project }: { project: string | null }) {
  const { t } = useTranslation("automations");
  const marks = useProjectMarks();
  if (project === null) {
    return <CapCentred><Icon name="globe" className="size-3.5 text-muted" aria-label={t("scope.global")} /></CapCentred>;
  }
  const mark = marks.get(project);
  if (!mark) return null;
  return <CapCentred><ProjectTile name={mark.name} color={mark.color} size={16} label={mark.name} /></CapCentred>;
}

type Attention = ReturnType<typeof automationAttention>;
type Marked = Pick<Automation, "enabled" | "everEnabled" | "awaitingEnable" | "disabledReason">;

/**
 * The tag beside a name, unless what stands around it already says the same: the status next to it, or, on a `listed`
 * row, the switch and the group heading that say it is off.
 */
export function shownMark(automation: Marked, attention: Attention, listed = false) {
  const mark = nameMark(automation);
  const said = mark === "off" ? listed || !!attention : mark === "awaiting" && attention?.display.label === "mark.awaiting";
  return said ? null : mark;
}

export function AutomationMark({ automation, attention = null, listed }: { automation: Marked; attention?: Attention; listed?: boolean }) {
  const { t } = useTranslation("automations");
  const mark = shownMark(automation, attention, listed);
  return mark && <Tag data-automation-mark={mark}>{t(`mark.${mark}`)}</Tag>;
}

export function BuiltinMark() {
  const { t } = useTranslation("automations");
  return <Tip hover body={t("builtin.about")}>
    <button type="button" data-automation-mark="builtin"
      className="relative z-1 flex-none cursor-pointer rounded-full before:absolute before:-inset-y-2 before:inset-x-0 before:content-[''] hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring">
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
