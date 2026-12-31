import { useId } from "react";
import { useTranslation } from "react-i18next";
import { activateLocale } from "@alpacawork/i18n";
import { isUiLocale, uiLocaleOrDefault } from "@alpacawork/core/ui-language";
import { uiLanguageOptions } from "@alpacawork/contract";
import { Icon } from "@/components/ui/icon";
import { NativeSelect } from "@/components/ui/native-select";
import { FieldError } from "@/components/ui/field";
import { usePersonalSaveCheck } from "@/features/panels/PersonalSaveCheck";
import { ThemeOptions } from "@/components/settings/ThemeOptions";
import { cn } from "@/lib/utils";
import { useWriteDisabled } from "@/data/queries";
import { useSteadySend } from "@/data/send-wait";
import { resources } from "@/data/resources";
import { usePersonalSettings, visibleSettingValue } from "@/data/personal-settings";
import { intentKey, useWriteIntent } from "@/data/write-intent";
import { StepAction, StepButtons } from "./parts";

/**
 * Step 1: the screen's language, picked from a list, and its theme, each shown with a picture. A choice applies at once and is saved to the
 * person's own setting as Settings saves it, so it stays after setup; Next only moves on. The language comes first, so
 * that the rest of the setup is read in the language chosen.
 */
export function DisplayStep({ onNext }: { onNext: () => void }) {
  const { t } = useTranslation("setup");
  return <div data-setup-panel="display">
    <LanguageChoice />
    <ThemeChoice />
    <StepButtons>
      <StepAction data-setup-next onClick={onNext}>{t("next")}</StepAction>
    </StepButtons>
  </div>;
}

/**
 * A personal setting chosen here: usable once the workspace is read (greyed until then; a choice made while the
 * connection is opened again is saved once that is there), shown as chosen while it saves, and put back to the saved value when it is not saved (which
 * the save itself says).
 */
function usePersonalChoice(key: string) {
  const settings = usePersonalSettings();
  const denied = useWriteDisabled(resources.personalSettings(settings.root ?? "").queryKey);
  const { disabled: waiting } = useSteadySend(denied || settings.status !== "ready");
  const intent = useWriteIntent(intentKey(settings.root ?? "", `personal-setting:${key}`, null));
  const value = visibleSettingValue(key, settings);
  /** `show` puts what is shown in step with the setting when the choice did not stay (the language, applied before it saves). */
  const choose = async (next: string, show?: (value: unknown) => void) => {
    if (!await settings.save(key, next)) show?.(usePersonalSettings.getState().values[key]);
  };
  const check = usePersonalSaveCheck([key]);
  return { value, locked: waiting || intent.status === "unconfirmed", choose,
    check: check && <FieldError className="mt-3">{check}</FieldError> };
}

/**
 * The language as a list to pick from, each under its own name, so a person who cannot read the current one still finds
 * theirs; the globe beside the label marks it in any language.
 */
function LanguageChoice() {
  const { t, i18n } = useTranslation("setup");
  const id = useId();
  const { locked, choose, check } = usePersonalChoice("language");
  const current = uiLocaleOrDefault(i18n.language);
  const pick = (next: string) => {
    if (!isUiLocale(next) || next === current) return;
    activateLocale(next);
    void choose(next, value => activateLocale(isUiLocale(value) ? value : current));
  };
  return <div data-setup-choices="setup-language" className="min-w-0"><div className={cn(locked && "opacity-60")}>
    <label htmlFor={id} className="flex items-center gap-1.5 font-semibold"><Icon name="globe" className="size-4 text-muted" />{t("language")}</label>
    <NativeSelect id={id} variant="field" data-setup-language value={current} disabled={locked} onChange={event => pick(event.target.value)}
      className="mt-3 w-full max-w-80 narrow:max-w-none">
      {uiLanguageOptions.map(({ value, labelKey }) => <option key={value} value={value} lang={value}>{t(labelKey, { ns: "panels" })}</option>)}
    </NativeSelect>
    </div>{check}
  </div>;
}

/** The theme, each with a small picture of the page in it, as Settings offers it; the page takes the one chosen at once. */
function ThemeChoice() {
  const { t } = useTranslation("setup");
  const id = useId();
  const { value, locked, choose, check } = usePersonalChoice("theme");
  return <div data-setup-choices="setup-theme" className="mt-6 min-w-0">
    <p id={id} className="m-0 font-semibold">{t("theme")}</p>
    <ThemeOptions labelledBy={id} value={value} disabled={locked} onPick={next => void choose(next)} className="mt-3" />
    {check}
  </div>;
}
