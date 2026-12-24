import { useId } from "react";
import { useTranslation } from "react-i18next";
import { personalSettings, type SettingDefinition } from "@alpacawork/contract";
import { cn } from "@/lib/utils";

const theme = personalSettings.find(setting => setting.key === "theme") as Extract<SettingDefinition, { kind: "select" }>;

/**
 * The theme as three boxes, each a page in miniature in that theme, pressed whole: a native radio inside each, so the
 * keys move between them as usual; the radio is unseen but covers its box, so the keyboard's ring goes round the box.
 * The first step of setup and Settings both offer it, so it reads the same in both.
 */
export function ThemeOptions({ value, disabled, onPick, labelledBy, describedBy, className }: {
  value: unknown; disabled: boolean; onPick: (value: string) => void; labelledBy: string; describedBy?: string; className?: string;
}) {
  const { t } = useTranslation("panels");
  const name = useId();
  const current = theme.options.some(option => option.value === value) ? value : theme.defaultValue;
  return <div role="radiogroup" aria-labelledby={labelledBy} aria-describedby={describedBy}
    className={cn("@container grid min-w-0 grid-cols-3 gap-2", disabled && "opacity-60", className)}>
    {theme.options.map(option => {
      const checked = current === option.value;
      return <label key={option.value} data-theme-option={option.value} className={cn("relative flex min-w-0 cursor-pointer flex-col gap-2 rounded-control border-hairline border-line bg-surface p-2 text-base hover:border-muted @max-[22rem]:px-1",
        checked && "border-ink outline outline-1 -outline-offset-2 outline-ink hover:border-ink", disabled && "cursor-default")}>
        <input type="radio" name={name} value={option.value} checked={checked} disabled={disabled}
          onChange={() => { if (!checked) onPick(option.value); }} className="pointer-events-none absolute inset-0 appearance-none rounded-control" />
        <ThemePicture theme={option.value} />
        <span className="flex min-w-0 items-center gap-2 px-1 font-semibold @max-[22rem]:gap-1 @max-[22rem]:px-0 @max-[22rem]:text-sm"><Dot on={checked} />{option.labelKey ? t(option.labelKey) : option.value}</span>
      </label>;
    })}
  </div>;
}

/** A page in miniature, in the theme's own ground, panel and text; the system theme shows light and dark side by side. */
function ThemePicture({ theme }: { theme: string }) {
  const page = (dark: boolean) => <span className={cn("flex flex-1 items-end p-1.5", dark ? "bg-[#07090c]" : "bg-[#ebeff7]")}>
    <span className={cn("flex h-3/4 w-full flex-col gap-1 rounded-t-control p-1.5", dark ? "bg-[oklch(24.5%_0.007_260)]" : "bg-[oklch(100%_0_0)]")}>
      <span className={cn("block h-1 w-3/5 rounded-full", dark ? "bg-[oklch(95%_0.005_260)]" : "bg-[oklch(18%_0.015_265)]")} />
      <span className={cn("block h-1 w-4/5 rounded-full", dark ? "bg-[oklch(50%_0.006_260)]" : "bg-[oklch(80%_0.006_260)]")} />
    </span>
  </span>;
  return <span aria-hidden className="flex h-14 overflow-hidden rounded-control border-hairline border-line">
    {theme !== "dark" && page(false)}{theme !== "light" && page(true)}
  </span>;
}

/** The mark a chosen box carries, as the agents step of setup marks its default agent. */
function Dot({ on }: { on: boolean }) {
  return <span aria-hidden className={cn("size-4 flex-none rounded-full border-[1.5px] border-muted", on && "border-[5px] border-ink")} />;
}
