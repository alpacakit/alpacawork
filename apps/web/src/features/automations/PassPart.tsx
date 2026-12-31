import { useTranslation } from "react-i18next";
import { MoreLine } from "@/components/ui/disclosure";
import { useKeptReading } from "@/features/reader/viewer/reading";
import { ValueDiff, wordsOf } from "./PassCompare";
import { SectionHead } from "./RunParts";
import type { RunDetail } from "./shape";

/** Words past their first lines are folded. */
const isLong = (words: string) => words.length > 160 || words.split("\n").length > 4;

/** What a run did with the words it was given on their way: what it changed in them, or the words it left or sent back. */
export function PassPart({ run: { passed, received, returned } }: { run: RunDetail }) {
  const { t } = useTranslation("automations");
  const [whole, setWhole] = useKeptReading("passed", false);
  if (passed === null || received === undefined) return null;
  const words = wordsOf(received), changed = passed === "changed" && returned !== undefined;
  const reason = returned && typeof returned === "object" && "rejected" in returned ? String(returned.rejected) : null;
  return <section data-run-pass={passed} className="mb-5">
    <SectionHead first>{t(changed ? "pass.head.changed" : passed === "unchanged" ? "pass.head.unchanged" : passed === "rejected" ? "pass.head.rejected" : "pass.head.asWritten")}</SectionHead>
    <div className="mt-3">
      {changed ? <ValueDiff before={received} after={returned} /> : <>
        {reason && <p data-run-rejected className="m-0 mb-3 text-sm">{t("pass.sentBack", { reason })}</p>}
        <p dir="auto" className={`m-0 text-sm whitespace-pre-wrap [overflow-wrap:anywhere] ${whole ? "" : "line-clamp-4"}`}>{words}</p>
        {isLong(words) && <MoreLine label={t(whole ? "try.hideText" : "try.fullText")} open={whole} onClick={() => setWhole(!whole)} />}
      </>}
    </div>
  </section>;
}
