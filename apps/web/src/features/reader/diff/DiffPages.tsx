import { useQuery } from "@tanstack/react-query";
import { memo, useCallback, useDeferredValue, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { fileKind } from "@alpacawork/contract";
import { summarizeDiffFiles, type DiffSummary, commitTitle, parseReportDiff, pinnedDiffCommand, type ReportDiff, type ReportDiffCommits } from "@alpacawork/contract/report-diff";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { DisclosureBody, DisclosureChevron, DisclosureRow, onArrival } from "@/components/ui/disclosure";
import { settleFolds } from "@/components/ui/fold-motion";
import { Message, type MessageTone } from "@/components/ui/message";
import { useWorkspaceInfo } from "@/data/queries";
import { resources } from "@/data/resources";
import { taskFilesLink } from "@/data/task-file-url";
import type { TaskFile } from "@/domain/task-files";
import { textClip } from "@/lib/clipboard";
import { bringToTop } from "@/lib/reading-scroll";
import { cn } from "@/lib/utils";
import { openTaskLink, type FollowLink } from "@/state/bootstrap";
import { useViewStore } from "@/state/view-store";
import { CodeBlock, SMALL_MARK } from "../CodeBlock";
import { ExternalLinkLine } from "../ExternalLinkLine";
import { lineMatchesEvidence, useEvidenceNeedles } from "../deliverable-data";
import { MarkdownFile } from "../files/MarkdownFile";
import { COLUMN } from "../reading-column";
import { VIEW_MARK_HEIGHT, VIEW_MARK_WIDTH, ViewMarks } from "../ViewMarks";
import { chooseLook, useLookChoice } from "../viewer/viewer-look";
import type { Look, ViewerDocument } from "../viewer/Viewer";
import { DiffBlock } from "./DiffBlock";
import { DiffFileHeading, DiffFileName, DiffFileStats, DiffFlagTag, DiffLineCounts, StructuredDiffRows, type DiffTextHighlight } from "./DiffParts";
import { DiffPieces } from "./DiffPieces";
import { useDiffColours } from "./diff-colours";
import { diffLooks, wrapOffer, folderOf, proseChanges, proseRows, readDiffFile, hasDiffRows, readDiff, readsAsProse, sideText, type DiffEntry, type ReadDiff } from "./diff-files";
import type { StructuredDiffDocument } from "./diff-types";
import type { ExcerptPiece } from "./word-changes";
import { DIFF_FILE_HEAD } from "@/components/ui/diff-look";

/**
 * What a diff adds to the viewer (Viewer.tsx), and only that: each of its files a page whose name says what was done
 * to the file and how many lines it adds and removes, whose body reads a document by the words that changed and code
 * by its rows (each hunk under the function it is in, a changed line's changed words marked), and its counts as the
 * viewer's title. How it opens is the viewer's, by its size (viewerLayout). A text that is no patch the viewer can list
 * is shown as written.
 */
export function diffDocument(text: string, path: string, renderProse: (text: string) => ReactNode): ViewerDocument {
  const diff = readDiff(text);
  if (diff.kind === "raw") return { kind: "whole", content: diff.tooLarge ? <TooLarge name={path.split("/").at(-1)!} /> : <DiffBlock text={diff.text} signs="gutter" /> };
  const summary = summarizeDiffFiles(diff.files);
  return { kind: "pages", counts: <SummaryCounts summary={summary} quiet />, lines: summary.added + summary.deleted, looks: diffLooks(diff.files),
    pages: diff.files.map(file => ({ key: file.key, path: file.path, ...diffFilePage(file),
      body: look => <FileChanges file={file} renderProse={renderProse} look={look} /> })) };
}

/** The name, place, and line counts a diff file's heading shows: its folder, or where a rename came from. */
function diffFilePage(file: DiffEntry) {
  return {
    place: file.oldPath ? `← ${file.oldPath}` : folderOf(file.path),
    name: (line: boolean) => <DiffFileName file={file} line={line} />,
    stats: <DiffFileStats file={file} />,
  };
}

/** Keep the file's last laid-out height when its rows are outside the reading area. */
export const OFFSCREEN_DIFF_BODY = "[contain-intrinsic-block-size:auto_480px] [content-visibility:auto]";
/** The same height for a body whose rows are not made yet, so nothing moves when they come. */
const UNDRAWN_DIFF_BODY = "h-[480px]";

function TooLarge({ name }: { name: string }) {
  const { t } = useTranslation("reader");
  return <Message tone="caution" icon="file" title={t("diffCard.tooLarge", { name })} />;
}

/**
 * What a Task's report diff says of itself for a person: its commits' title (null where its file names no commit: one
 * written before diffs named their commits, or a range with none between its versions), its commits, how much it
 * changes, and the git command that shows it again by the commits it compared (to copy). SHAs and branch names are
 * never shown: they say nothing to a person, and a branch moves.
 */
export type DiffNaming = { title: string | null; commits: ReportDiffCommits | null; summary: DiffSummary; command: string };
export const diffNaming = (report: Pick<ReportDiff, "source" | "commits" | "files">): DiffNaming => ({
  title: report.commits && commitTitle(report.commits.title), commits: report.commits, summary: summarizeDiffFiles(report.files),
  command: pinnedDiffCommand(report.source) });

/** A Task's diff file's naming (diffNaming), read from its header alone; null for any other file. */
export function useDiffNaming(owner: string, file: TaskFile | undefined): DiffNaming | null {
  const root = useWorkspaceInfo(info => info.root);
  const diff = !!file && fileKind(file.name) === "diff" && file.readable !== false;
  const head = useQuery({ ...resources.diffHead(root, owner, file?.name ?? "", file?.revision ?? ""), enabled: diff });
  const text = diff ? head.data : undefined;
  return useMemo(() => { const report = text ? parseReportDiff(text) : null; return report && diffNaming(report); }, [text]);
}

/**
 * How many files and lines a diff changes, the numbers in their colours. `quiet`: as a title, where the files lead and
 * the lines follow a step smaller, so it stands as plain as a task's title.
 */
export function SummaryCounts({ summary, className, quiet }: { summary: DiffSummary; className?: string; quiet?: boolean }) {
  const { t } = useTranslation("reader");
  return <span data-diff-counts="" className={cn("inline-flex flex-wrap items-baseline gap-x-1.5 tabular-nums", className)}>{t("diffCard.files", { count: summary.files })}{" "}
    <span className={cn("inline-flex items-baseline gap-x-1.5", quiet && "text-base font-normal")}>
      <DiffLineCounts added={summary.added} deleted={summary.deleted} /></span></span>;
}

/**
 * A diff's file changes in patch order, with how they are read chosen at its top right (ViewMarks), or beside the name of
 * the one file that has no row above it. `showSource` is given where the place holds that choice itself (a
 * deliverable's, which reads its whole files by it too, so not the device's one for diffs); else it is this panel's to
 * offer, kept on the device with the viewer's (viewer-look). Wrapping is this panel's own, while it is open.
 */
export function UnifiedFileDiff({
  diff,
  parsedDiff,
  fileName,
  split = false,
  showSource,
  full = true,
  textHighlight,
  onFollow = openTaskLink,
  collapseLabel,
  defaultOpen = true,
  renderFileBody,
  renderFileActions,
}: {
  diff: string;
  parsedDiff?: ReadDiff;
  fileName?: string;
  split?: boolean;
  showSource?: boolean;
  full?: boolean;
  textHighlight?: DiffTextHighlight | null;
  onFollow?: FollowLink;
  collapseLabel?: ReactNode;
  defaultOpen?: boolean;
  renderFileBody?: (file: DiffEntry) => ReactNode | undefined;
  renderFileActions?: (file: DiffEntry) => ReactNode;
}) {
  const parsed = useMemo(() => parsedDiff ?? readDiff(diff), [parsedDiff, diff]);
  const renderProse = useMemo(
    () => (words: string) => <MarkdownFile text={words} task={null} sourceFile={fileName ?? ""} onFollow={onFollow} />,
    [fileName, onFollow],
  );

  if (parsed.kind === "raw") {
    return (
      <div data-unified-diff="" className={cn(!full && "max-h-[min(70vh,32rem)] overflow-auto")}>
        {parsed.tooLarge ? <TooLarge name={(fileName ?? "diff").split("/").at(-1)!} /> : <DiffBlock text={parsed.text} signs="gutter" />}
      </div>
    );
  }

  return <UnifiedFiles files={parsed.files} sourceUrl={parsed.sourceUrl} scopeKey={fileName ?? parsed.sourceUrl ?? ""}
    split={split} showSource={showSource} full={full} renderProse={renderProse} textHighlight={textHighlight}
    collapseLabel={collapseLabel} defaultOpen={defaultOpen}
    renderFileBody={renderFileBody} renderFileActions={renderFileActions} />;
}

const EMPTY_NEEDLES: readonly string[] = [];

/** The lines of patch drawn with the diff itself: more than one screen holds. */
const FIRST_LINES = 120;

/** How many files, from the first, hold the lines the reader meets when the diff opens. */
function firstFiles(files: readonly DiffEntry[]): number {
  let lines = 0;
  const last = files.findIndex(file => (lines += file.patch?.split("\n").length ?? 0) >= FIRST_LINES);
  return last < 0 ? files.length : last + 1;
}

function initialNavigation(scopeKey: string, files: readonly DiffEntry[]) {
  return { scopeKey, files, closed: new Set<string>(), listed: false };
}

function preserveClosed(previous: { scopeKey: string; files: readonly DiffEntry[]; closed: ReadonlySet<string>; listed: boolean }, scopeKey: string, files: readonly DiffEntry[]) {
  if (previous.scopeKey !== scopeKey || previous.closed.size === 0) {
    return { scopeKey, files, closed: new Set<string>(), listed: previous.scopeKey === scopeKey ? previous.listed : false };
  }
  const closedPaths = new Set(previous.files.filter(file => previous.closed.has(file.key)).map(file => file.path));
  const closed = new Set<string>();
  for (const file of files) {
    if (previous.closed.has(file.key) || closedPaths.has(file.path)) closed.add(file.key);
  }
  return { scopeKey, files, closed, listed: previous.listed };
}

const UnifiedFiles = memo(function UnifiedFiles({
  files, sourceUrl, scopeKey, split, showSource, full, renderProse, textHighlight,
  collapseLabel, defaultOpen,
  renderFileBody, renderFileActions,
}: {
  files: readonly DiffEntry[];
  sourceUrl?: string;
  scopeKey: string;
  split: boolean;
  showSource?: boolean;
  full: boolean;
  renderProse: (text: string) => ReactNode;
  textHighlight?: DiffTextHighlight | null;
  collapseLabel?: ReactNode;
  defaultOpen?: boolean;
  renderFileBody?: (file: DiffEntry) => ReactNode | undefined;
  renderFileActions?: (file: DiffEntry) => ReactNode;
}) {
  const { t } = useTranslation("reader");
  const listId = useId();
  const root = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const pendingJump = useRef<string | null>(null);
  const [navigation, setNavigation] = useState(() => initialNavigation(scopeKey, files));
  const [open, setOpen] = useState(defaultOpen ?? true);
  if (navigation.scopeKey !== scopeKey || navigation.files !== files) {
    setNavigation(preserveClosed(navigation, scopeKey, files));
  }
  const { closed, listed } = navigation;
  const multiple = files.length > 1;
  const collapsible = collapseLabel !== undefined;
  const summary = useMemo(() => summarizeDiffFiles(files), [files]);
  const needles = useEvidenceNeedles(textHighlight?.excerptUrl);
  const looks = useMemo(() => diffLooks(files), [files]);
  const kept = useLookChoice().source;
  const source = showSource ?? kept;
  const [wrap, setWrap] = useState(true);
  const look = useMemo<Look>(() => ({ split, source, wrap }), [split, source, wrap]);
  const offersSource = showSource === undefined && looks.source;
  const anyOpen = files.some(file => !closed.has(file.key));

  // A file opened by itself, from its heading or the list, is laid out whole: its fold goes straight to the height it
  // has, not first to a guessed one. So is every file of a panel that folds as a whole.
  const [whole, setWhole] = useState<ReadonlySet<string>>(() => new Set());
  const layOutWhole = useCallback((key: string) => setWhole(previous => previous.has(key) ? previous : new Set(previous).add(key)), []);

  const jump = useCallback((key: string) => {
    layOutWhole(key);
    pendingJump.current = key;
    setOpen(true);
    setNavigation(previous => {
      const closed = new Set(previous.closed);
      closed.delete(key);
      return { ...previous, closed, listed: false };
    });
  }, [layOutWhole]);

  // Move focus after the file opens, and bring it up once the list and the file are where they end.
  useLayoutEffect(() => {
    const key = pendingJump.current;
    if (key === null) return;
    pendingJump.current = null;
    const heading = body.current?.querySelector<HTMLButtonElement>(
      `[data-diff-section="${CSS.escape(key)}"] > button[data-diff-file-head]`,
    );
    heading?.focus({ preventScroll: true });
    return onArrival(root.current, () => { if (heading) bringToTop(heading); });
  }, [navigation, open]);

  // Every file at once lands at once: each one's own fold, all at the same time, would carry the headings past one another.
  const turnedAll = useRef(false);
  const toggleAll = (opens: boolean) => {
    turnedAll.current = true;
    setNavigation(previous => ({ ...previous, closed: new Set(opens ? [] : previous.files.map(file => file.key)) }));
  };
  useLayoutEffect(() => {
    if (!turnedAll.current) return;
    turnedAll.current = false;
    if (body.current) settleFolds(body.current);
  }, [navigation]);

  const toggle = useCallback((key: string) => {
    layOutWhole(key);
    setNavigation(previous => {
      const closed = new Set(previous.closed);
      if (!closed.delete(key)) closed.add(key);
      return { ...previous, closed };
    });
  }, [layOutWhole]);
  const counts = <SummaryCounts summary={summary} className="shrink-0 text-xs font-medium text-muted" />;

  if (files.length === 0) {
    return (
      <div className="flex min-w-0 flex-col gap-2">
        <div data-diff-header="" className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2">
          {sourceUrl && <ExternalLinkLine href={sourceUrl} />}
          {counts}
        </div>
      </div>
    );
  }

  const expanded = !collapsible || open;
  const showHeader = Boolean(sourceUrl) || multiple || collapsible || offersSource;
  const wraps = wrapOffer(looks, source);
  const marks = <ViewMarks
    source={offersSource && { value: source, onChange: next => chooseLook({ source: next }) }}
    wrap={wraps && { value: wrap, onChange: setWrap, ...wraps }}
    open={multiple && { value: anyOpen, onChange: toggleAll }}
    className="ms-auto" />;
  const fileCountsControl = multiple && expanded ? (
    <Button
      variant="quiet"
      size="small"
      aria-label={t("diffCard.openFiles")}
      aria-expanded={listed}
      aria-controls={listed ? listId : undefined}
      onClick={() => setNavigation(previous => ({ ...previous, listed: !previous.listed }))}
      className={cn("touch-target-y shrink-0", VIEW_MARK_HEIGHT)}
    >
      {counts}
      <DisclosureChevron open={listed} />
    </Button>
  ) : !sourceUrl || collapsible ? (
    <span className="px-2">{counts}</span>
  ) : null;

  return (
    <div ref={root} className="pane-menu min-w-0 overflow-hidden rounded-box border border-line bg-surface">
      {showHeader && (
        <div
          data-diff-header=""
          className={cn(
            "relative flex min-w-0 flex-wrap items-center gap-1 bg-well p-1",
            expanded ? "border-b border-line" : "hover:bg-hover active:bg-press",
          )}
        >
          {collapsible && (
            <Button
              variant="quiet"
              size="small"
              data-diff-collapse=""
              aria-expanded={open}
              onClick={() => setOpen(current => !current)}
              className={cn(
                "shrink-0 text-xs text-ink",
                VIEW_MARK_HEIGHT,
                expanded
                  ? "touch-target-y"
                  : "static before:hidden hover:bg-transparent active:bg-transparent after:absolute after:inset-0 after:content-['']",
              )}
            >
              <DisclosureChevron open={open} />
              {collapseLabel}
            </Button>
          )}
          {!collapsible && sourceUrl && <ExternalLinkLine href={sourceUrl} variant="plain" />}
          {fileCountsControl}
          {expanded && marks}
        </div>
      )}
      <DisclosureBody open={expanded && listed} release>
        <FileJumpList id={listId} files={files} jump={jump} />
      </DisclosureBody>
      <DisclosureBody open={expanded} release>
        <div ref={body} data-unified-diff="" className={cn(
          "min-w-0",
          // Earlier bodies can grow after a jump. Let the browser anchor to the focused file.
          "[&>section:has(~section>[data-diff-file-head]:focus)]:[overflow-anchor:none]",
          !full && "max-h-[min(70vh,32rem)] overflow-auto",
        )}>
          <DiffFileSections files={files} closed={closed} whole={whole} multiple={multiple} toggle={toggle}
            allWhole={collapsible} renderProse={renderProse} look={look} textHighlight={textHighlight} needles={needles}
            marks={showHeader ? undefined : marks} renderFileBody={renderFileBody} renderFileActions={renderFileActions} />
        </div>
      </DisclosureBody>
    </div>
  );
});

const FileJumpList = memo(function FileJumpList({ id, files, jump }: {
  id: string;
  files: readonly DiffEntry[];
  jump: (key: string) => void;
}) {
  return <ul id={id} className="m-0 max-h-60 min-w-0 list-none overflow-y-auto border-b border-line bg-surface p-0">
    {files.map(file => <li key={file.key} className="border-b border-line last:border-b-0">
      <button type="button" onClick={() => jump(file.key)}
        className="focus-inset flex min-h-8 w-full min-w-0 cursor-pointer items-center gap-3 px-pane py-1 text-left text-sm hover:bg-hover active:bg-press narrow:min-h-10">
        <DiffFileHeading layout="inline" name={<DiffFileName file={file} line />} place={folderOf(file.path)} stats={<DiffFileStats file={file} />} />
      </button>
    </li>)}
  </ul>;
});

/**
 * Every file of an open diff. A long one makes thousands of rows: the first files come as it opens, the rest in a render
 * that gives way to input. Those first files are laid out at once too: what the diff is unfolded in then moves by the
 * height it will have, not by the one held for rows out of sight.
 */
function DiffFileSections({ files, closed, whole, allWhole, ...section }: {
  files: readonly DiffEntry[];
  closed: ReadonlySet<string>;
  whole: ReadonlySet<string>;
  allWhole: boolean;
} & Omit<ComponentProps<typeof DiffFileSection>, "file" | "expanded" | "drawn" | "whole">) {
  const first = useMemo(() => firstFiles(files), [files]);
  const drawn = useDeferredValue(files.length, first);
  return files.map((file, i) => <DiffFileSection key={file.key} file={file} expanded={!closed.has(file.key)} drawn={i < drawn} whole={allWhole || i < first || whole.has(file.key)} {...section} />);
}

const DiffFileSection = memo(function DiffFileSection({ file, multiple, expanded, drawn, whole, toggle, renderProse, look, textHighlight, needles, marks, renderFileBody, renderFileActions }: {
  file: DiffEntry;
  multiple: boolean;
  expanded: boolean;
  /** Whether its rows are made; until then their place is held. */
  drawn: boolean;
  /** Whether its rows are laid out even away from the reading area (OFFSCREEN_DIFF_BODY). */
  whole: boolean;
  toggle: (key: string) => void;
  renderProse: (text: string) => ReactNode;
  look: Look;
  textHighlight?: DiffTextHighlight | null;
  needles: readonly string[];
  /** How the one file is read, where no row above it offers that. */
  marks?: ReactNode;
  renderFileBody?: (file: DiffEntry) => ReactNode | undefined;
  renderFileActions?: (file: DiffEntry) => ReactNode;
}) {
  const { name, place, stats } = diffFilePage(file);
  const heading = <DiffFileHeading layout="inline" name={name(true)} place={place} stats={stats} />;
  const headClass = cn(DIFF_FILE_HEAD, "focus-inset flex min-h-(--diff-head-height) w-full min-w-0 items-center gap-3 py-1 ps-pane pe-1 text-left text-sm text-ink");
  const customBody = renderFileBody?.(file);
  const fileActions = renderFileActions?.(file);
  return <section data-diff-section={file.key} className={cn(
    "border-t border-line first:border-t-0 [--diff-head-height:--spacing(9)]",
    multiple && "narrow:[--diff-head-height:--spacing(11)]",
  )}>
    {multiple ? (
      <DisclosureRow data-diff-file-head="" open={expanded} onClick={() => toggle(file.key)} markBox={VIEW_MARK_WIDTH}
        className={cn(headClass, "rounded-none hover:bg-hover", !expanded && "border-b-0")}>
        {heading}
      </DisclosureRow>
    ) : <div data-diff-file-head="" className={headClass}>{heading}{marks}</div>}
    <DisclosureBody open={expanded} release>{!drawn && file.patch ? <div className={UNDRAWN_DIFF_BODY} /> : <div className={cn(
      "py-3 has-[>:is([data-line-rows],[data-diff-code]):first-child]:pt-0 has-[>:is([data-line-rows],[data-diff-code]):last-child]:pb-0",
      file.patch && !whole && OFFSCREEN_DIFF_BODY,
    )}>
      {fileActions && <div className="px-pane pb-2">{fileActions}</div>}
      {customBody !== undefined ? customBody : <FileChanges file={file} renderProse={renderProse} look={look} textHighlight={textHighlight} needles={needles} />}
    </div>}</DisclosureBody>
  </section>;
});

/** What changed in one file, read out whole. */
const FileChanges = memo(function FileChanges({
  file,
  renderProse,
  look,
  textHighlight,
  needles = EMPTY_NEEDLES,
}: {
  file: DiffEntry;
  renderProse: (text: string) => ReactNode;
  look: Look;
  textHighlight?: DiffTextHighlight | null;
  needles?: readonly string[];
}) {
  const { t } = useTranslation("reader");
  const whole = file.change === "new" || file.change === "deleted";
  const doc = useMemo(() => readDiffFile(file), [file]);
  const rows = useMemo(() => doc?.kind === "structured" && readsAsProse(file.path) ? proseRows(doc) : null, [doc, file.path]);
  const changes = useMemo(() => rows && !whole ? proseChanges(rows) : null, [rows, whole]);
  // Why the file shows no rows: nothing changed in its lines (empty), or what was done instead (info).
  const note = (text: string, tone: MessageTone = "info") => <Message tone={tone} size="line" className="px-pane" title={text} />;
  if (!file.kept) return <NotKept command={file.command} />;
  if (file.binary) return note(t("diffCard.binaryRows"));
  // A part the reader could not take is shown as written: its lines are not read as no change.
  if (doc && doc.kind !== "structured" && file.patch) return <div className="px-pane"><CodeBlock text={file.patch} /></div>;
  if (!hasDiffRows(doc)) return file.change === "deleted" ? note(t("diffCard.deletedFile"))
    : file.oldPath ? note(t("diffCard.renamedOnly", { from: file.oldPath })) : note(t("diffCard.noRows"), "empty");
  // A document read by its lines, as code is (a computer's choice): the rows its patch holds.
  if (look.source && readsAsProse(file.path) && file.patch) {
    return <FileDiffRows doc={doc} look={look} textHighlight={textHighlight} needles={needles} />;
  }
  // A new or deleted document as it reads, edged in its side's colour; side by side, on its own side, the other empty.
  if (readsAsProse(file.path) && whole) {
    const added = file.change === "new";
    const words = renderProse(sideText(rows!, added ? "add" : "del"));
    const text = (place?: string) => <div className={cn("border-s-4 ps-3", added ? "border-done" : "border-error", place)}>{words}</div>;
    if (look.split) return <ProseSides>{added ? <Empty /> : text()}{added ? text() : <Empty />}</ProseSides>;
    // One above the other, its edge and room (1rem) stand out in the column's side room where there is room for them
    // (the column's sides at least 2rem: a page 52rem wide), so its words start at the column's left as any document's
    // do; with less, they stand inside it, its words 1rem in, which a wide table's reach takes back (`--inset`).
    return <ProseColumn>{text("[--inset:1rem] @min-[52rem]:-ms-4 @min-[52rem]:[--inset:0px]")}</ProseColumn>;
  }
  if (!changes) return file.patch ? <FileDiffRows doc={doc} look={look} textHighlight={textHighlight} needles={needles} /> : note(t("diffCard.noRows"), "empty");
  if (!changes.length) return note(t("diffCard.blankOnly"));
  const proseFlagged = (pieces: readonly ExcerptPiece[]) => {
    if (!textHighlight || needles.length === 0) return false;
    const activeText = pieces.map(p => (p.kind === "same" || p.kind === "add" ? p.text : "")).join("");
    return lineMatchesEvidence(activeText, needles);
  };
  const flagBadge = textHighlight ? <DiffFlagTag tone={textHighlight.tone} label={textHighlight.label} /> : null;
  // Side by side (a computer): each changed paragraph as it was at the left, its removed words marked, and as it is now
  // at the right, its added words marked; a paragraph only added or only removed stands on its own side, the other empty.
  if (look.split) return <ProseSides>
    {changes.map((change, i) => {
      const side = (drop: "add" | "del") => change.pieces.filter(piece => piece.kind !== drop);
      const has = (kind: "add" | "del") => change.pieces.some(piece => piece.kind === kind || piece.kind === "same");
      const flagged = proseFlagged(change.pieces);
      return [has("del") ? <p key={`${i}l`} className="m-0 text-base [overflow-wrap:anywhere]"><DiffPieces pieces={side("add")} /></p> : <Empty key={`${i}l`} />,
        has("add") ? (
          <p
            key={`${i}r`}
            data-diff-flagged={flagged && textHighlight ? textHighlight.tone : undefined}
            className={cn(
              "m-0 -ms-3 border-s border-line ps-3 text-base [overflow-wrap:anywhere]",
              flagged && textHighlight && (textHighlight.tone === "ng"
                ? "rounded-r-control border-s-2 border-(--sent-back) bg-verdict-ng-wash py-1 pe-2"
                : "rounded-r-control border-s-2 border-done bg-verdict-ok-wash py-1 pe-2"),
            )}
          >
            <DiffPieces pieces={side("del")} />
            {flagged && flagBadge}
          </p>
        ) : <Empty key={`${i}r`} />];
    })}
  </ProseSides>;
  return <ProseColumn><div data-diff-prose="" className="flex flex-col gap-3">
    {changes.map((change, i) => {
      const flagged = proseFlagged(change.pieces);
      return (
        <p
          key={i}
          data-diff-flagged={flagged && textHighlight ? textHighlight.tone : undefined}
          className={cn(
            "m-0 text-base [overflow-wrap:anywhere]",
            flagged && textHighlight && (textHighlight.tone === "ng"
              ? "rounded-r-control border-l-2 border-(--sent-back) bg-verdict-ng-wash px-2 py-1"
              : "rounded-r-control border-l-2 border-done bg-verdict-ok-wash px-2 py-1"),
          )}
        >
          <DiffPieces pieces={change.pieces} />
          {flagged && flagBadge}
        </p>
      );
    })}
  </div></ProseColumn>;
});

/**
 * A document one above the other, as it reads: in the reader's column (reading-column.ts), the detail panel's measure,
 * in the middle of the page with even room at its sides. A table wider than the column keeps its left on the words' and
 * reaches right as far as the page's room (its width is its words', at most to the page's right edge), then scrolls in
 * its own frame (TableFrame): the eye comes back to one left edge, and a new or removed document's coloured edge runs
 * unbroken beside it. `--inset`: how far inside the column the words start (a whole document's edge and room), taken
 * back from that reach. Code is not here: its rows keep the page's whole width (FileDiffRows).
 */
function ProseColumn({ children }: { children: ReactNode }) {
  return <div className="@container px-pane">
    <div data-diff-column="" className={cn(COLUMN.body, "[&_[data-table-frame]]:w-max [&_[data-table-frame]]:max-w-[calc(50cqw+50%-var(--inset,0px)/2)]")}>{children}</div>
  </div>;
}

/**
 * A document side by side: as it was at the left, as it is now at the right, each side at most 42em (about 42 Japanese
 * letters), the two in the middle of a page wider than both, as a document one above the other stands (ProseColumn).
 */
function ProseSides({ children }: { children: ReactNode }) {
  return <div data-diff-prose="split" className="grid grid-cols-[repeat(2,minmax(0,42em))] justify-center gap-x-6 gap-y-3 px-pane narrow:grid-cols-1">{children}</div>;
}

/** The side a change has nothing on (a new file's old side, a removed paragraph's new one): filled grey and square, as an empty code row's is. */
function Empty() {
  return <div aria-hidden="true" data-diff-empty="" className="bg-well" />;
}

/** Begin painting a file's rows when they enter the reading area. */
function FileDiffRows({ doc, look, textHighlight, needles }: {
  doc: StructuredDiffDocument;
  look: Look;
  textHighlight?: DiffTextHighlight | null;
  needles: readonly string[];
}) {
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  const colours = useDiffColours(doc, frame);
  return <StructuredDiffRows doc={doc} split={look.split} wrap={look.wrap} textHighlight={textHighlight} needles={needles} colours={colours} frame={setFrame} />;
}

/**
 * A file whose lines the report diff did not keep: they are in no diff on the screen, so the note says so and gives the
 * git command that shows them (the header's repo, both versions and the file), to copy.
 */
function NotKept({ command }: { command: string | null }) {
  const { t } = useTranslation("reader");
  return <div className="flex flex-col gap-1 px-pane">
    <Message tone="info" size="line" title={t("diffCard.notKept")} description={command ? t("diffCard.notKeptHint") : undefined} />
    {command && <div className="flex items-start gap-1">
      <code className="min-w-0 flex-1 font-mono text-sm [overflow-wrap:anywhere]">{command}</code>
      <CopyButton clip={() => textClip(command)} label={t("diffCard.copyCommand")} className={cn(SMALL_MARK, "-my-1 shrink-0")} />
    </div>}
  </div>;
}

/** A path of a Task's folder opened as it opens (openTaskFile), in this tab. */
export function FilesLink({ owner, path, className, children }: { owner: string; path: string; className?: string; children: ReactNode }) {
  return <a href={taskFilesLink(owner, path)} className={className} onClick={event => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    useViewStore.getState().openTaskFile(owner, path);
  }}>{children}</a>;
}
