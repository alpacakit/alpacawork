import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { AutomationResultChoice } from "@alpacawork/contract/automation-program";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { MenuTick, menuRow } from "@/components/ui/menu-rows";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useWriteDisabled } from "@/data/queries";
import { moveMenuFocus } from "@/components/ui/menu-move";
import { notify } from "@/lib/notify";
import { cn } from "@/lib/utils";
import { useResultChoice } from "./data";
import type { Automation } from "./shape";

/** How this automation tells its results: the choice in effect, and what each choice does. */
export function ResultChoice({ automation }: { automation: Pick<Automation, "id" | "results"> }) {
  const { t } = useTranslation("automations");
  const [open, setOpen] = useState(false);
  const save = useResultChoice(automation.id);
  const writeDisabled = useWriteDisabled();
  const { choice } = automation.results;
  const choices: { value: AutomationResultChoice; name: string; hint: string }[] = [
    { value: "urgent", name: t("results.choice.urgent"), hint: t("results.choice.urgentHint") },
    { value: "list", name: t("results.choice.list"), hint: t("results.choice.listHint") },
    { value: "history", name: t("results.choice.history"), hint: t("results.choice.historyHint") },
  ];
  const name = choices.find(({ value }) => value === choice)!.name;
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <Button type="button" variant="quiet" size="note" aria-haspopup="menu" data-automation-result-choice={choice} disabled={writeDisabled || save.isPending}
        aria-label={`${t("results.choice.button")} ${name}`} title={`${t("results.choice.label")}: ${name}`} className="min-w-0 pe-1">
        {/* The choice in effect is what is read here: a narrow line gives up the word before it, not the choice. */}
        <span className="flex-none @max-[24rem]:hidden">{t("results.choice.button")}</span>
        <span className="truncate">{name}</span>
        <Icon name="down" aria-hidden className="size-3 flex-none" />
      </Button>
    </PopoverTrigger>
    <PopoverContent align="start" collisionPadding={8} role="menu" aria-label={t("results.choice.label")} onKeyDown={moveMenuFocus}
      pad="menu" className="w-80 max-w-[calc(100vw-16px)]">
      {choices.map(({ value, name, hint }) => <button key={value} type="button" role="menuitemradio" aria-checked={value === choice}
        data-automation-result-pick={value} className={cn(menuRow(value === choice), "items-start text-sm narrow:py-2")}
        onClick={() => { setOpen(false); if (value !== choice) save.mutate(value, { onSuccess: () => notify.success(t("results.choice.saved", { choice: name })) }); }}>
        <MenuTick checked={value === choice} className="mt-0.5" />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span>{name}</span>
          <span className="text-xs font-normal text-muted">{hint}</span>
        </span>
      </button>)}
      <p className="m-0 border-t border-line px-2 pt-2 pb-1 text-xs text-muted">{t("results.choice.always")}</p>
    </PopoverContent>
  </Popover>;
}
