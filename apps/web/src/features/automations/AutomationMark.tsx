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

export function AutomationMark({ automation, showingAttention }: { automation: Pick<Automation, "enabled" | "everEnabled" | "awaitingEnable" | "disabledReason">; showingAttention?: boolean }) {
  const { t } = useTranslation("automations");
  const mark = nameMark(automation);
  return mark && !(mark === "off" && showingAttention) ? <Tag data-automation-mark={mark}>{t(`mark.${mark}`)}</Tag> : null;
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

export function AttentionLabel({ attention }: { attention: NonNullable<ReturnType<typeof automationAttention>> }) {
  const { t, i18n } = useTranslation("automations");
  return <span data-automation-attention={attention.display.label} className="min-w-0 truncate tabular-nums">
    <span className={cn(attention.display.color, attention.display.color === "text-error" && "font-semibold")}>{t(attention.display.label)}</span>
    {" "}{formatLogTime(attention.at, i18n.language)}
  </span>;
}
