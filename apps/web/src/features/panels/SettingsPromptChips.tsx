import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { exampleInDraft } from "@/features/coordinator/editor/draft";
import { cn } from "@/lib/utils";
import type { useSettingsGuidance } from "./settings-guidance";

export function SettingsPromptChips({ guidance, className }: { guidance: ReturnType<typeof useSettingsGuidance>; className?: string }) {
  const { t } = useTranslation("panels");
  if (!guidance || !guidance.examples.length) return null;
  return <div data-settings-prompts className={cn("mb-6 flex flex-wrap items-center gap-2", className)}>
    <span className="inline-flex h-7 flex-none items-center text-xs font-medium text-soft">{t("settings.ask.label")}</span>
    <ul className="m-0 flex min-w-0 list-none flex-wrap items-center gap-2 p-0 [--touch-room-y:4px]">
      {guidance.examples.map(({ label, words }) => <li key={words} className="min-w-0 max-w-full">
        <Button type="button" variant="outline" size="small" title={label === words ? undefined : words}
          className="max-w-full whitespace-normal text-start" onClick={() => exampleInDraft(words)}>
          <span dir="auto" className="min-w-0 wrap-anywhere [word-break:auto-phrase]">{label}</span>
          <Icon name="edit" aria-hidden className="size-3 flex-none translate-y-[0.5px] text-soft" />
        </Button>
      </li>)}
    </ul>
  </div>;
}
