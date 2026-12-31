import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { PendingRegion, ReadFailure } from "@/components/ui/loadable";
import { buildTextDiff } from "@/features/reader/diff/text-diff";
import { TextDiff } from "@/features/reader/diff/TextDiff";
import { usePassView } from "./home-data";

/** The words of a value in the order they are read: a text, or a report's or a question's title, body and items. */
export function wordsOf(value: unknown): string {
  const parts = (each: unknown): string[] => typeof each === "string" ? [each]
    : each && typeof each === "object" ? Object.entries(each).flatMap(([key, part]) => key === "kind" ? [] : parts(part)) : [];
  return parts(value).filter(Boolean).join("\n\n");
}

/** Two readings of one value, with what changed between them marked. */
export function ValueDiff({ before, after }: { before: unknown; after: unknown }) {
  const { t } = useTranslation("automations");
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const model = useMemo(() => buildTextDiff(wordsOf(before), wordsOf(after)), [before, after]);
  return <div role="group" aria-label={t("pass.compare")} data-pass-diff className="overflow-clip rounded-control border border-line bg-surface p-2 text-ink">
    <TextDiff model={model} compact showFullInline openedFolds={opened} onOpenFold={id => setOpened(folds => new Set(folds).add(id))} />
  </div>;
}

/** One value as it was written against as it arrived. */
export function PassCompare({ pass }: { pass: string }) {
  const { t } = useTranslation("automations");
  const { data, error, refetch } = usePassView(pass);
  if (data) return <ValueDiff before={data.written} after={data.arrived} />;
  return error ? <ReadFailure what={t("pass.failed")} error={error} retry={() => refetch()} /> : <PendingRegion pending shape="rows" />;
}
