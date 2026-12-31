import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { DetailBar } from "@/components/ui/detail-bar";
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

/**
 * Over a run, wherever it stands: back to its automation, by its name, which run it is, and on to the one after or
 * before it. A step to another run takes the place of the one read, so Back leaves the runs in one go.
 */
export function RunBar({ id, name, run, show, onBack, children }: {
  id: string; name: string | undefined; run: number; show: (view: AutomationView) => void; onBack: () => void; children?: ReactNode;
}) {
  const { t } = useTranslation("automations");
  const { newer, older } = useRunDetail(id, run).data ?? {};
  // Until the run stepped to is read, the button stays on, so pressing it again and again keeps the focus.
  const step = (to: number | null | undefined, icon: "up" | "down", label: string) => <Button variant="quiet" size="icon" disabled={to === null} aria-label={label} title={label}
    data-run-step={icon} onClick={() => { if (to) navigate(() => show(runView(to)), { write: "over" }); }}><Icon name={icon} className="size-4" /></Button>;
  return <DetailBar back={name ?? id} narrowNote={t("runs.number", { number: run })} onBack={onBack}>
    <span className="flex flex-none items-center gap-1">
      <span data-run-number className="me-1 narrow:hidden text-sm font-semibold text-ink tabular-nums">{t("runs.number", { number: run })}</span>
      {step(newer, "up", t("runs.newer"))}{step(older, "down", t("runs.older"))}
      <InsertAutomation id={id} name={name} />
      {children}
    </span>
  </DetailBar>;
}
