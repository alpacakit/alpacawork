import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { FieldHint } from "@/components/ui/field";
import { Words } from "@/components/ui/words";
import { useOfflineShown } from "@/data/reach";

/** What the save row names before it counts the rest: this many changed parts, in about this many letters. */
const NAMED = 4, NAMED_LETTERS = 48;

/**
 * How a settings draft stands, in the words every save row uses. `changed` names what Discard takes back, each name said
 * once; `silent`: the row says something else instead (why a save did not happen), or there is nothing to say yet.
 */
export function useDraftStatus() {
  const { t } = useTranslation("panels");
  return ({ saving, silent = false, changed }: { saving: boolean; silent?: boolean; changed: readonly string[] }): string => {
    if (saving) return t("settings.personal.saving");
    if (silent) return "";
    if (!changed.length) return t("settings.status.saved");
    const names = [...new Set(changed)];
    let letters = 0;
    const named = names.slice(0, NAMED).filter((name, at) => (letters += name.length) <= NAMED_LETTERS || at === 0);
    const places = named.join(t("settings.status.placeSeparator")), count = names.length - named.length;
    return count > 0 ? t("settings.status.dirtyMore", { places, count }) : t("settings.status.dirty", { places });
  };
}

/**
 * A settings editor's actions sit outside the fields' scroll area, on both widths. `status` says beside them how the
 * draft stands, or what to correct before it can be saved; out of reach, that nothing can be until it is back.
 */
export function SettingsActions({ status, issues, children }: {
  status: ReactNode;
  issues?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation("panels");
  const offline = useOfflineShown(), said = offline ? t("settings.status.offline") : status;
  return <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
    {issues && <div className="max-h-[23dvh] w-full space-y-2 overflow-y-auto">{issues}</div>}
    <FieldHint role="status" className="my-0 min-w-0 flex-1 basis-28">{typeof said === "string" ? <Words className="block">{said}</Words> : said}</FieldHint>
    <div className="ms-auto flex max-w-full flex-wrap justify-end gap-2">{children}</div>
  </div>;
}
