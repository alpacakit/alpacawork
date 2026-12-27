import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { ScanRow } from "@/features/inbox/ScanRow";
import { useNow } from "@/state/clock";
import { automationAttention, isFailing } from "./attention";
import { AutomationMark } from "./AutomationMark";
import { AutomationToggle } from "./AutomationToggle";
import { useUpcoming } from "./data";
import { describeAutomation } from "./filters";
import { useFocusBeforeOn } from "./open";
import type { ListedAutomation } from "./shape";
import { nextText } from "./words";

/** A row's second line: a failure in red first, as what does not fit is cut at the end. */
function Said({ failure, children }: { failure?: string | false | null; children: ReactNode }) {
  const { t } = useTranslation("automations");
  return <>{failure && <span className="font-semibold text-error">{failure}</span>}{failure && children && t("join")}{children}</>;
}

/**
 * An automation listed beside a task: its name over how it stands (a failure, when it runs next, what starts it), and
 * whether it is on, which `switched` lets be changed.
 */
export function AutomationLine({ automation, switched, active, onOpen }: {
  automation: ListedAutomation; switched?: boolean; active?: boolean; onOpen: () => void;
}) {
  const { t, i18n } = useTranslation("automations");
  const next = useUpcoming(automation, automation.enabled), now = useNow();
  const attention = automationAttention(automation), failure = isFailing(automation) && attention ? attention.display : null;
  return <li data-automation-row={automation.id} data-motion-key={automation.id} data-motion-row="" className="flex items-center">
    <ScanRow className="flex-1" active={active} onOpen={onOpen} title={automation.name} hint={automation.name}
      mark={failure ? <Icon name={failure.icon} className="size-4 text-error" /> : <Icon name="automation" className="size-4 text-soft" />}
      second={<Said failure={failure && t(failure.label)}>
        {automation.enabled && next && `${t("list.nextAt", { time: nextText(t, next, new Date(now), i18n.language) })}${t("join")}`}{describeAutomation(t, automation).label}
      </Said>}
      end={<AutomationMark automation={automation} attention={failure && !automation.enabled ? attention : null} switched={switched} />} />
    {switched && <div className="flex w-10 flex-none justify-end"><AutomationToggle automation={automation} variant="row"
      onNeedSetup={() => { onOpen(); useFocusBeforeOn.setState(automation.id, true); }} /></div>}
  </li>;
}
