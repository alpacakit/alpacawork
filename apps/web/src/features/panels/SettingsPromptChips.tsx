import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { exampleInDraft } from "@/features/coordinator/editor/draft";
import { cn } from "@/lib/utils";
import { useSettingsGuidance } from "./settings-guidance";

export function SettingsPromptChips({ ruled = false }: { ruled?: boolean }) {
  const { t } = useTranslation("panels");
  const guidance = useSettingsGuidance();
  if (!guidance || !guidance.examples.length) return null;
  return <div data-settings-prompts className={cn("mt-2.5 mb-4", ruled && "border-b border-line pb-4")}>
    <p className="m-0 mb-1.5 text-xs font-medium text-soft">{t("settings.ask.label")}</p>
    <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
      {guidance.examples.map(({ label, words }) => <li key={words} className="min-w-0 max-w-full">
        <button type="button" title={label === words ? undefined : words} className="inline-flex min-h-7 max-w-full cursor-pointer items-center gap-1.5 rounded-lg border border-line bg-raised px-2.5 py-0.5 text-start text-xs text-ink hover:bg-hover"
          onClick={() => exampleInDraft(words)}>
          <span dir="auto" className="min-w-0 truncate">{label}</span>
          <Icon name="enter" aria-hidden className="size-3 flex-none text-soft" />
        </button>
      </li>)}
    </ul>
  </div>;
}
