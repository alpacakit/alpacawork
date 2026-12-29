import { useMemo, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { Tag } from "@/components/ui/tag";
import { CHANGE_INK } from "@/components/ui/tone";
import { cn } from "@/lib/utils";
import { lineMatchesEvidence } from "../deliverable-data";
import { DiffCode, LineRows, paint, SideRows, type Band, type DiffSigns, type Half, type Line, type SideLine } from "../viewer/LineRows";
import { codeRows, codeRowText, diffLineText, folderOf, sideBySide, type CodeRow, type DiffEntry } from "./diff-files";
import type { DiffColours, StructuredDiffDocument } from "./diff-types";
import { DIFF_FILE_HEAD } from "@/components/ui/diff-look";

export type DiffHeadingFile = Pick<DiffEntry, "path" | "oldPath" | "change" | "binary" | "added" | "deleted">;

export function DiffLineCounts({ added, deleted }: Pick<DiffHeadingFile, "added" | "deleted">) {
  return <span className="tabular-nums">
    {!!added && <span className={CHANGE_INK.added}>+{added}</span>}{!!added && !!deleted && " "}{!!deleted && <span className={CHANGE_INK.removed}>−{deleted}</span>}
  </span>;
}

export function DiffFileStats({ file }: { file: DiffHeadingFile }) {
  const { t } = useTranslation("reader");
  if (!file.binary && !file.added && !file.deleted) return null;
  return <span data-diff-file-stats="" className="shrink-0 text-right text-xs font-medium tabular-nums">
    {file.binary ? <span className="font-normal text-muted">{t("diffCard.binary")}</span> : <DiffLineCounts added={file.added} deleted={file.deleted} />}
  </span>;
}

function DiffFileBadge({ change }: Pick<DiffHeadingFile, "change">) {
  const { t } = useTranslation("reader");
  if (change === "change") return null;
  const label = change === "new" ? t("diff.new") : change === "deleted" ? t("diff.deleted")
    : change === "rename" ? t("diff.renamed") : t("diff.copied");
  return <span className={cn("inline-flex shrink-0 items-center rounded-mark border px-1.5 text-xs font-medium",
    change === "new" ? cn("border-diff-add-line bg-diff-add", CHANGE_INK.added)
      : change === "deleted" ? cn("border-diff-del-line bg-diff-del", CHANGE_INK.removed)
        : "border-line bg-transparent text-muted")}>{label}<span className="sr-only"> </span></span>;
}

const CONTROL: Record<string, string> = { "\t": "\\t", "\n": "\\n", "\r": "\\r" };
function visible(path: string) {
  return path.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, character => {
    const code = character.charCodeAt(0);
    return CONTROL[character] ?? (code < 0x80 ? "\\x" + code.toString(16).padStart(2, "0") : "\\u" + code.toString(16).padStart(4, "0"));
  });
}

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const folded = (path: string) => visible(path).split("/").flatMap((part, index, all) =>
  index < all.length - 1 ? [part + "/", <wbr key={index} />] : [part]);

export function DiffFileName({ file, line, from }: { file: DiffHeadingFile; line: boolean; from?: string }) {
  return <span data-diff-file-name={file.path} title={visible(file.path)} className={cn("flex min-w-0 gap-1.5", line ? "items-center" : "items-baseline")}>
    <DiffFileBadge change={file.change} />
    <span className={cn("min-w-0 font-semibold", line ? "truncate" : "[overflow-wrap:anywhere]")}>
      {from && <>{folded(from)} → </>}{folded(nameOf(file.path))}
    </span>
  </span>;
}

type Heading =
  | { layout: "inline"; name: ReactNode; place: string; stats?: ReactNode }
  | { layout: "stacked"; file: DiffHeadingFile; trailing?: ReactNode };

/** A viewer's one-line heading (one box: the name and place, its counts at the end) or a patch's full file name and path. */
export function DiffFileHeading(heading: Heading) {
  if (heading.layout === "inline") {
    const { name, place, stats } = heading;
    return <span className="flex min-w-0 flex-1 items-center gap-3">
      <span className="flex min-w-0 flex-1 items-baseline gap-x-2">
        {name}
        {place && <span dir="rtl" title={visible(place)} className="min-w-0 flex-1 basis-0 truncate text-left text-xs text-soft"><bdi>{visible(place)}</bdi></span>}
      </span>
      {stats}
    </span>;
  }

  const { file, trailing } = heading;
  const folder = folderOf(file.path);
  const moved = file.oldPath && folderOf(file.oldPath) !== folder;
  const from = file.oldPath && !moved ? nameOf(file.oldPath) : undefined;
  return <div data-diff-file-head="" className={cn(DIFF_FILE_HEAD, "px-pane py-2 text-sm text-ink")}>
    <div className="flex min-h-6 items-baseline gap-2">
      <span className="min-w-0 flex-1"><DiffFileName file={file} line={false} from={from} /></span>
      <DiffFileStats file={file} />
      {trailing && <span className="-my-0.5 shrink-0 self-start">{trailing}</span>}
    </div>
    {(moved || folder) && <div className="text-xs text-aside [overflow-wrap:anywhere]">
      {moved ? <>{folded(file.oldPath!)} → {folded(file.path)}</> : folded(folder)}
    </div>}
  </div>;
}

export type DiffTextHighlight = {
  excerptUrl: string;
  label?: string;
  tone: "ng" | "ok";
};

/** A check's verdict after the flagged words of a diff line, a step smaller so it sits within the line. */
export function DiffFlagTag({ tone, label }: Pick<DiffTextHighlight, "tone" | "label">) {
  const { t } = useTranslation("reader");
  return <Tag tone={tone} className="ms-2 align-middle font-sans text-micro">{label || t("deliverable.verdictNg")}</Tag>;
}

const WORD = { add: "rounded-mark bg-diff-add-word", del: "rounded-mark bg-diff-del-word", ctx: "" } as const;
const NO_NEEDLES: readonly string[] = [];
type BodyRow = Extract<CodeRow, { words: unknown }>;

/** The same numbered, syntax-coloured rows in a read-only patch, a file viewer, and a deliverable. */
export function StructuredDiffRows({
  doc, fileId, includeRaw, colours, frame, split = false, signs = "gutter", wrap = true, textHighlight, needles = NO_NEEDLES, className,
}: {
  doc: StructuredDiffDocument;
  fileId?: number;
  includeRaw?: boolean;
  colours: DiffColours | null;
  frame?: Ref<HTMLDivElement>;
  split?: boolean;
  signs?: DiffSigns;
  wrap?: boolean;
  textHighlight?: DiffTextHighlight | null;
  needles?: readonly string[];
  className?: string;
}) {
  const { t } = useTranslation("reader");
  const read = useMemo(() => codeRows(doc, { fileId, includeRaw }), [doc, fileId, includeRaw]);
  const rows = useMemo(() => {
    const band = (row: CodeRow): Band[] => row.kind !== "hunk" || row.atStart ? [] : [{
      kind: "band", id: `h${row.line}`, content: <span className="flex min-w-0 items-baseline gap-2">
        <span className="shrink-0 font-sans">⋯ {t("diff.line", { line: row.displayLine })}</span>
        {row.context && <>{" "}<code title={row.context} className="min-w-0 truncate">{row.context}</code></>}
      </span>,
    }];
    const flagOf = (row: BodyRow) => textHighlight && row.kind !== "del" && lineMatchesEvidence(codeRowText(doc, row), needles)
      ? textHighlight.tone : undefined;
    const letters = (row: BodyRow, flag: Half["flag"], from: 0 | 1 = 1) => <>
      {paint(diffLineText(doc, row.line), colours?.[row.line] ?? null, row.words, WORD[row.kind], from)}
      {flag && <DiffFlagTag tone={flag} label={textHighlight?.label} />}
    </>;
    const toneOf = (row: BodyRow) => row.kind === "ctx" ? undefined : row.kind;

    if (split && !includeRaw) {
      const steps = sideBySide(read.map(row => ({ kind: row.kind, text: codeRowText(doc, row) })));
      const half = (index: number | null, side: "left" | "right"): Half | null => {
        const row = index === null ? undefined : read[index];
        if (!row || row.kind === "hunk" || row.kind === "raw") return null;
        const flag = side === "right" ? flagOf(row) : undefined;
        return { number: side === "left" ? row.old : row.next, tone: toneOf(row), flag, text: letters(row, flag) };
      };
      return { kind: "split", rows: steps.flatMap((step, at): (SideLine | Band)[] => step.kind === "band" ? band(read[step.row]!)
        : [{ kind: "side", id: `s${at}`, left: half(step.left, "left"), right: half(step.right, "right") }]) } as const;
    }

    return { kind: "unified", rows: read.flatMap((row): (Line | Band)[] => {
      if (row.kind === "hunk") return band(row);
      if (row.kind === "raw") return [{ kind: "line", id: `l${row.line}`, numbers: [null, null], tone: "raw", text: codeRowText(doc, row) }];
      const flag = flagOf(row);
      const from = signs === "patch" && row.kind === "ctx" ? 0 : 1;
      return [{ kind: "line", id: `l${row.line}`, numbers: [row.old, row.next], tone: toneOf(row), flag, text: letters(row, flag, from) }];
    }) } as const;
  }, [read, doc, colours, split, includeRaw, signs, textHighlight, needles, t]);
  if (!rows.rows.length) return null;
  return rows.kind === "split" ? <SideRows frame={frame} rows={rows.rows} wrap={wrap} className={className} />
    : <DiffCode wrap={wrap}><LineRows frame={frame} rows={rows.rows} signs={signs} wrap={wrap} className={className} /></DiffCode>;
}
