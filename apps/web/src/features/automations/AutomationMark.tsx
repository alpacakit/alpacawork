import { useTranslation } from "react-i18next";
import { Tag } from "@/components/ui/tag";
import { Tip } from "@/components/ui/tip";
import { nameMark } from "@/domain/automations";
import { cn } from "@/lib/utils";
import { formatLogTime } from "@/domain/time";
import type { automationAttention } from "./attention";
import type { Automation } from "./shape";

export function AutomationMark({ automation, showingAttention }: { automation: Automation; showingAttention?: boolean }) {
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
