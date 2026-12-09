import { useTranslation } from "react-i18next";
import { Tag } from "@/components/ui/tag";
import { nameMark } from "@/domain/automations";
import { cn } from "@/lib/utils";
import { formatLogTime } from "@/domain/time";
import type { automationAttention } from "./attention";
import type { Automation } from "./shape";

export function AutomationMark({ automation, showingAttention }: { automation: Automation; showingAttention?: boolean }) {
  const { t } = useTranslation("automations");
  const mark = nameMark(automation);
  return <>
    {automation.builtin && <Tag data-automation-mark="builtin" title={t("builtin.about")}>{t("builtin.badge")}</Tag>}
    {mark && !(mark === "off" && showingAttention) && <Tag data-automation-mark={mark}>{t(`mark.${mark}`)}</Tag>}
  </>;
}


export function AttentionLabel({ attention }: { attention: NonNullable<ReturnType<typeof automationAttention>> }) {
  const { t, i18n } = useTranslation("automations");
  return <span data-automation-attention={attention.display.label} className="min-w-0 truncate tabular-nums">
    <span className={cn(attention.display.color, attention.display.color === "text-error" && "font-semibold")}>{t(attention.display.label)}</span>
    {" "}{formatLogTime(attention.at, i18n.language)}
  </span>;
}
