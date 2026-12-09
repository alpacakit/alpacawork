import { useTranslation } from "react-i18next";
import { Tag } from "@/components/ui/tag";
import { nameMark } from "@/domain/automations";
import type { Automation } from "./shape";

export function AutomationMark({ automation }: { automation: Automation }) {
  const { t } = useTranslation("automations");
  const mark = nameMark(automation);
  return mark && <Tag data-automation-mark={mark}>{t(`mark.${mark}`)}</Tag>;
}
