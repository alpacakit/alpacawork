import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { automationInDraft } from "@/features/coordinator/editor/draft";
import { InsertButton } from "@/features/reader/ReaderHeader";
import { navigate } from "@/lib/history";
import { useRunDetail } from "./data";
import { useOpenedResult } from "./open";
import { runView, type AutomationView } from "./place";

/** The way to put an automation in a message, with the run of it being read. */
export function InsertAutomation({ id, name }: { id: string; name: string | undefined }) {
  const run = useOpenedResult(id);
  return <InsertButton key={id} id={id} disabled={name === undefined} onInsert={() => name !== undefined ? automationInDraft({ id, name, run }, { pressed: true }) : false} />;
}

/** On to the run after or before the one read. Each takes the place of the one before it, so one step back leaves the runs. */
export function RunSteps({ id, run, show }: { id: string; run: number; show: (view: AutomationView) => void }) {
  const { t } = useTranslation("automations");
  const { newer, older } = useRunDetail(id, run).data ?? {};
  // Until the run stepped to is read, the button stays on, so pressing it again and again keeps the focus.
  const step = (to: number | null | undefined, icon: "up" | "down", label: string) => <Button variant="quiet" size="icon" disabled={to === null} aria-label={label} title={label}
    data-run-step={icon} onClick={() => { if (to) navigate(() => show(runView(to)), { write: "over" }); }}><Icon name={icon} className="size-4" /></Button>;
  return <>{step(newer, "up", t("runs.newer"))}{step(older, "down", t("runs.older"))}</>;
}
