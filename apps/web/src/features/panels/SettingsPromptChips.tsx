import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { exampleInDraft } from "@/features/coordinator/editor/draft";
import { cn } from "@/lib/utils";
import { useSettingsGuidance } from "./settings-guidance";

export function SettingsPromptChips({ ruled = false, className }: { ruled?: boolean; className?: string }) {
  const { t } = useTranslation("panels");
  const guidance = useSettingsGuidance();
  if (!guidance || !guidance.examples.length) return null;
  return <div data-settings-prompts className={cn("mb-5 flex flex-wrap items-center gap-x-2.5 gap-y-2", ruled && "border-b border-line pb-4", className)}>
    <span className="inline-flex h-7 flex-none items-center text-xs font-medium text-soft">{t("settings.ask.label")}</span>
    <ul className="m-0 flex min-w-0 list-none flex-wrap items-center gap-1.5 p-0">
      {guidance.examples.map(({ label, words }) => <li key={words} className="min-w-0 max-w-full">
        <button type="button" title={label === words ? undefined : words}
          className="inline-flex h-7 max-w-full cursor-pointer items-center gap-1.5 rounded-full border border-line bg-raised px-3 text-start text-xs text-ink transition-colors hover:border-line-strong hover:bg-hover"
          onClick={() => exampleInDraft(words)}>
          <span dir="auto" className="min-w-0 truncate">{label}</span>
          <Icon name="enter" aria-hidden className="size-3 flex-none translate-y-[0.5px] text-soft" />
        </button>
      </li>)}
    </ul>
  </div>;
}
