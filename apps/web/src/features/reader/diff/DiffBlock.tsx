import { useMemo, useState, type ReactNode } from "react";
import { useScrollMore } from "@/lib/scroll-more";
import { cn } from "@/lib/utils";
import { CODE_CORNER, CODE_CORNERS, CodeCopy, CodeFrame } from "../CodeBlock";
import { LineRows, type DiffSigns, type Line } from "../viewer/LineRows";
import { WrapToggle } from "../WrapToggle";
import { DiffFileHeading, StructuredDiffRows } from "./DiffParts";
import { useDiffColours } from "./diff-colours";
import { diffLineText } from "./diff-files";
import { describeDiff } from "./diff-source";

/**
 * A fenced patch keeps its own wrap and original-copy controls, with scrolling limited to its code. `bare`: what stands
 * over it names its one file, so it is the wrapped lines alone.
 */
export function DiffBlock({ text, signs = "patch", bare = false, wrap = bare, className, codeClassName }: {
  text: string; signs?: DiffSigns; bare?: boolean; wrap?: boolean; className?: string; codeClassName?: string;
}) {
  const diff = useMemo(() => describeDiff(text), [text]);
  const [wrapped, setWrapped] = useState(wrap);
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  // One highlight request for the patch, once its frame is visible in the window that owns it.
  const colours = useDiffColours(diff.kind === "structured" ? diff : null, frame);
  const preamble = useMemo(() => {
    const first = diff.kind === "structured" ? diff.parts[0] : undefined;
    if (diff.kind !== "structured" || first?.kind !== "raw") return null;
    const [from, to] = first.source;
    return Array.from({ length: to - from }, (_, i): Line => ({
      kind: "line", id: `l${from + i}`, numbers: [], tone: "raw", text: diffLineText(diff, from + i),
    }));
  }, [diff]);
  const lines = useMemo(() => diff.kind === "lines" ? diff.changes.map((change, i): Line => ({
    kind: "line", id: `l${i}`, numbers: [],
    tone: change === "ctx" ? undefined : change, text: diffLineText(diff, i).slice(change === "ctx" ? 0 : 1),
  })) : null, [diff]);

  const banded = diff.kind === "structured" && !preamble;
  const corner = banded ? CODE_CORNER : cn(CODE_CORNER, "hover:bg-hover");
  const marks = <span data-diff-marks="" className={CODE_CORNERS}>
    <WrapToggle wrapped={wrapped} onWrap={setWrapped} className={corner} />
    <CodeCopy text={text} className={corner} />
  </span>;
  return <CodeFrame ref={setFrame} className={cn(className, "pane-menu overflow-hidden p-0 font-sans whitespace-normal")} data-diff-wrap={wrapped ? "" : undefined}>
    {!banded && !bare && <div className="flex items-center justify-end border-b border-line px-1 py-0.5">{marks}</div>}
    {preamble && <DiffCode><LineRows rows={preamble} wrap={wrapped} className={codeClassName} /></DiffCode>}
    {diff.kind === "structured" && diff.files.map((file, i) => <div key={file.id} data-diff-file="" className="border-t border-line first:border-t-0">
      {!bare && <DiffFileHeading layout="stacked" file={{
        path: (file.newPath ?? file.oldPath)!,
        oldPath: file.change === "rename" || file.change === "copy" ? file.oldPath : null,
        change: file.change, binary: false, ...file.stats,
      }} trailing={banded && i === 0 ? marks : undefined} />}
      <DiffCode>
        <StructuredDiffRows doc={diff} fileId={file.id} includeRaw colours={colours} signs={signs} wrap={wrapped} className={codeClassName} />
      </DiffCode>
    </div>)}
    {lines && <DiffCode><LineRows rows={lines} signs={signs} wrap={wrapped} className={codeClassName} /></DiffCode>}
    {diff.kind === "raw" && <DiffCode>
      <pre className={cn("m-0 px-pane py-2 font-mono text-sm", wrapped ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "w-max min-w-full whitespace-pre", codeClassName)}>{text}</pre>
    </DiffCode>}
  </CodeFrame>;
}

function DiffCode({ children }: { children: ReactNode }) {
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  return <div ref={setBox} data-diff-code="" data-more={useScrollMore(box)} className="overflow-x-auto scroll-more-x">{children}</div>;
}
