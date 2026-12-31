import { useTranslation } from "react-i18next";
import { ExampleList, type Example } from "@/components/ui/example-list";
import { exampleInDraft } from "@/features/coordinator/editor/draft";
import { cn } from "@/lib/utils";

/** The requests a settings page suggests, over what it sets: written a step smaller than the settings, which the page is for. */
export function SettingsExamples({ examples, className }: { examples: Example[]; className?: string }) {
  const { t } = useTranslation("panels");
  return <div data-settings-examples className={cn("mb-6", className)}>
    <p className="m-0 mb-2 text-xs font-medium text-soft">{t("settings.ask.label")}</p>
    <ExampleList examples={examples} onPick={exampleInDraft} className="text-sm" />
  </div>;
}
