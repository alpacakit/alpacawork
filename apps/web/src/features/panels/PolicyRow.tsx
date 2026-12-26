import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SettingOpenRow } from "@/components/settings/SettingOpenRow";
import { DisclosureBody } from "@/components/ui/disclosure";

/**
 * A project's policy as a row of a settings list: its name and how long it is, opened to write in (`children`). It opens
 * by itself for a save that was not made (`problem`), so the reason is in sight.
 */
export function PolicyRow({ name, title = name, length, opened = false, problem, children }: {
  name: ReactNode; title?: ReactNode; length: number; opened?: boolean; problem?: unknown; children: ReactNode;
}) {
  const { t } = useTranslation("panels");
  const [open, setOpen] = useState(opened), [seen, setSeen] = useState<unknown>(null);
  if (problem && problem !== seen) { setSeen(problem); setOpen(true); }
  const id = useId();
  return <>
    <SettingOpenRow summary={<span className="tabular-nums">{length ? t("project.policyCount", { count: length }) : t("project.policyEmpty")}</span>}
      toggle={{ open, onToggle: () => setOpen(!open), controls: id, label: t(open ? "agentSettings.collapse" : "agentSettings.expand", { name: title }) }}>
      {name}
    </SettingOpenRow>
    <DisclosureBody id={id} open={open} release swap=""><div className="row-inset flex flex-col gap-2 pt-1 pb-3">{children}</div></DisclosureBody>
  </>;
}
