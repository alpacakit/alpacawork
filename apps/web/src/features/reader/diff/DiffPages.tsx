import { useQuery } from "@tanstack/react-query";
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { fileKind } from "@alpacawork/contract";
import { summarizeDiffFiles, type DiffSummary, commitTitle, parseReportDiff, pinnedDiffCommand, type ReportDiff, type ReportDiffCommits } from "@alpacawork/contract/report-diff";
import { CopyButton } from "@/components/ui/copy-button";
import { DisclosureChevron } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { Message, type MessageTone } from "@/components/ui/message";
import { useWorkspaceInfo } from "@/data/queries";
import { resources } from "@/data/resources";
import { taskFilesLink } from "@/data/task-file-url";
import type { TaskFile } from "@/domain/task-files";
import { textClip } from "@/lib/clipboard";
import { cn } from "@/lib/utils";
import { useViewStore } from "@/state/view-store";
import { CodeBlock } from "../CodeBlock";
import { ExternalLinkLine } from "../ExternalLinkLine";
import { lineMatchesEvidence, useEvidenceNeedles } from "../deliverable-data";
import { MarkdownFile } from "../files/MarkdownFile";
import { COLUMN } from "../reading-column";
import type { Look, ViewerDocument } from "../viewer/Viewer";
import { DiffBlock } from "./DiffBlock";
import { DIFF_FILE_HEAD, DiffFileHeading, DiffFileName, DiffFileStats, DiffLineCounts, StructuredDiffRows, type DiffTextHighlight } from "./DiffParts";
import { useDiffColours } from "./diff-colours";
import { diffLooks, diffSearchText, folderOf, proseChanges, proseRows, readDiffFile, hasDiffRows, readDiff, readsAsProse, sideText, type DiffEntry, type ReadDiff } from "./diff-files";
import { readDiffSelection, diffSelectionRange, scrollDiffSelection } from "./diff-selection";
import type { StructuredDiffDocument } from "./diff-types";
import type { ExcerptPiece } from "./word-changes";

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
  return <span data-diff-counts="" className={cn("inline-flex flex-wrap items-baseline gap-x-[0.4em] tabular-nums", className)}>{t("diffCard.files", { count: summary.files })}{" "}
    <span className={cn("inline-flex items-baseline gap-x-[0.4em]", quiet && "text-base font-normal")}>
      <DiffLineCounts added={summary.added} deleted={summary.deleted} /></span></span>;
}

const ignoreFollow = () => {};

/** A deliverable or comparison displays its saved file changes in patch order. */
export function UnifiedFileDiff({
  diff,
  parsedDiff,
  fileName,
  split,
  showSource,
  full = true,
  textHighlight,
  onFollow = ignoreFollow,
}: {
  diff: string;
  parsedDiff?: ReadDiff;
  fileName?: string;
  split: boolean;
  showSource: boolean;
  full?: boolean;
  textHighlight?: DiffTextHighlight | null;
  onFollow?: (taskId: string) => void;
}) {
  const parsed = useMemo(() => parsedDiff ?? readDiff(diff), [parsedDiff, diff]);
  const renderProse = useMemo(
    () => (words: string) => <MarkdownFile text={words} task={null} sourceFile={fileName ?? ""} onFollow={onFollow} />,
    [fileName, onFollow],
  );
  const look = useMemo<Look>(() => ({ split, source: showSource }), [split, showSource]);

  if (parsed.kind === "raw") {
    return (
      <div data-unified-diff="" className={cn(!full && "max-h-[min(70vh,32rem)] overflow-auto")}>
        {parsed.tooLarge ? <TooLarge name={(fileName ?? "diff").split("/").at(-1)!} /> : <DiffBlock text={parsed.text} signs="gutter" />}
      </div>
    );
  }

  return <UnifiedFiles files={parsed.files} sourceUrl={parsed.sourceUrl} look={look} full={full}
    renderProse={renderProse} textHighlight={textHighlight} />;
}

const FIRST_DIFF_FILES = 4;
const EMPTY_NEEDLES: readonly string[] = [];

function initialNavigation(files: readonly DiffEntry[]) {
  const first = typeof IntersectionObserver === "undefined" ? files : files.slice(0, FIRST_DIFF_FILES);
  return { files, mounted: new Set(first.map(file => file.key)), closed: new Set<string>(), listed: false };
}

function findDiffSection(container: HTMLElement | null, key: string) {
  return container?.querySelector<HTMLElement>(`[data-diff-section="${CSS.escape(key)}"]`);
}

/** Keep an explicit destination, a visible file heading, or the file spanning the scrollport. */
function diffScrollAnchor(container: HTMLElement, root: HTMLElement | null, preferred?: string) {
  if (preferred !== undefined) {
    const section = findDiffSection(container, preferred);
    if (section) return section;
  }
  const top = root?.getBoundingClientRect().top ?? 0;
  const bottom = top + (root ?? container.ownerDocument.documentElement).clientHeight;
  const sections = Array.from(container.children);
  const index = sections.findIndex(section => section.getBoundingClientRect().bottom > top);
  const first = sections[index];
  if (!first || first.getBoundingClientRect().top >= bottom) return;
  if (first.getBoundingClientRect().top >= top) return first;
  const next = sections[index + 1];
  return next && next.getBoundingClientRect().top < bottom ? next : first;
}

const UnifiedFiles = memo(function UnifiedFiles({ files, sourceUrl, look, full, renderProse, textHighlight }: {
  files: readonly DiffEntry[];
  sourceUrl?: string;
  look: Look;
  full: boolean;
  renderProse: (text: string) => ReactNode;
  textHighlight?: DiffTextHighlight | null;
}) {
  const { t } = useTranslation("reader");
  const listId = useId();
  const body = useRef<HTMLDivElement>(null);
  const destination = useRef<{ key: string; files: readonly DiffEntry[]; pending: "list" | null } | null>(null);
  const [navigation, setNavigation] = useState(() => initialNavigation(files));
  if (navigation.files !== files) setNavigation(initialNavigation(files));
  const { closed, listed, mounted } = navigation;
  const multiple = files.length > 1;
  const summary = useMemo(() => summarizeDiffFiles(files), [files]);
  const needles = useEvidenceNeedles(textHighlight?.excerptUrl);

  const openFile = useCallback((key: string) => {
    setNavigation(previous => {
      const closed = new Set(previous.closed);
      closed.delete(key);
      return { ...previous, closed, mounted: new Set(previous.mounted).add(key), listed: false };
    });
  }, []);

  const jump = useCallback((key: string) => {
    destination.current = { key, files, pending: "list" };
    openFile(key);
  }, [files, openFile]);

  useEffect(() => {
    const container = body.current;
    if (!container || files.length <= FIRST_DIFF_FILES) return;
    const document = container.ownerDocument;
    const view = document.defaultView;
    if (!view?.IntersectionObserver) return;
    // Observe whole sections so a scrollbar jump into the middle of a tall placeholder still brings in its text.
    let root: HTMLElement | null = full ? container.parentElement : container;
    while (root && !/^(auto|scroll)$/.test(view.getComputedStyle(root).overflowY)) root = root.parentElement;
    const input = root ?? document;
    const interactionEvents = ["wheel", "touchmove", "pointerdown", "keydown"];
    // Programmatic scrolls and scroll anchoring leave the chosen file in charge until the reader acts again.
    const release = () => { destination.current = null; };
    for (const type of interactionEvents) input.addEventListener(type, release, { passive: true });
    const revealMatch = () => {
      const selection = document.getSelection();
      if (!selection || selection.isCollapsed || !selection.rangeCount) return;
      const match = readDiffSelection(container, selection);
      if (match) {
        destination.current = { key: match.key, files, pending: null };
        flushSync(() => openFile(match.key));
        const rendered = match.section.lastElementChild;
        const range = rendered && diffSelectionRange(rendered, match);
        if (!range) return;
        selection.removeAllRanges();
        selection.addRange(range);
        scrollDiffSelection(range, root, true);
        return;
      }
      // A subsequent window.find can move the selection without scrolling the reading pane.
      const position = destination.current;
      if (position?.files !== files || position.pending) return;
      const section = findDiffSection(container, position.key);
      const range = selection.getRangeAt(0);
      if (section?.lastElementChild?.contains(range.commonAncestorContainer)) scrollDiffSelection(range, root);
    };
    document.addEventListener("selectionchange", revealMatch);
    const observer = new view.IntersectionObserver(entries => {
      const near = entries.filter(entry => entry.isIntersecting).map(entry => entry.target);
      for (const section of near) observer.unobserve(section);
      const placeholders = near.filter(section => section.lastElementChild?.hasAttribute("data-diff-placeholder"));
      if (!placeholders.length) return;
      const keys = placeholders.map(section => section.getAttribute("data-diff-section")!);
      const mount = () => setNavigation(previous => previous.files !== files ? previous : {
        ...previous, mounted: new Set([...previous.mounted, ...keys]),
      });

      const scroller = root ?? document.scrollingElement;
      const preferred = destination.current?.files === files ? destination.current.key : undefined;
      const anchor = scroller?.scrollTop ? diffScrollAnchor(container, root, preferred) : undefined;
      const earlier = anchor ? placeholders.filter(section => section.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING) : [];
      if (!scroller || !anchor || !earlier.length) {
        mount();
        return;
      }

      const top = anchor.getBoundingClientRect().top;
      flushSync(mount);
      // An offscreen body may still use its fallback size until the next paint.
      // Keep its measured height when restoring content-visibility before correcting the scroll offset.
      const bodies = earlier.map(section => section.lastElementChild as HTMLElement);
      for (const element of bodies) element.style.contentVisibility = "visible";
      const heights = bodies.map(element => {
        const { paddingBlockStart, paddingBlockEnd } = view.getComputedStyle(element);
        return element.offsetHeight - parseFloat(paddingBlockStart) - parseFloat(paddingBlockEnd);
      });
      bodies.forEach((element, index) => {
        element.style.containIntrinsicBlockSize = `auto ${heights[index]}px`;
        element.style.removeProperty("content-visibility");
      });
      const offset = anchor.getBoundingClientRect().top - top;
      if (offset) scroller.scrollTop += offset;
    }, { root, rootMargin: "800px 0px" });
    for (const section of Array.from(container.children).slice(FIRST_DIFF_FILES)) observer.observe(section);
    return () => {
      observer.disconnect();
      document.removeEventListener("selectionchange", revealMatch);
      for (const type of interactionEvents) input.removeEventListener(type, release);
    };
  }, [files, full, openFile]);

  // Focus and scroll after the chosen file's rows are mounted and the list no longer takes up space.
  useLayoutEffect(() => {
    const position = destination.current;
    if (!position?.pending || position.files !== files) return;
    const section = findDiffSection(body.current, position.key);
    section?.querySelector("button")?.focus({ preventScroll: true });
    section?.scrollIntoView({ block: "start" });
    position.pending = null;
  }, [files, navigation]);

  const toggle = useCallback((key: string) => {
    setNavigation(previous => {
      const closed = new Set(previous.closed);
      if (!closed.delete(key)) {
        closed.add(key);
        return { ...previous, closed };
      }
      return { ...previous, closed, mounted: new Set(previous.mounted).add(key) };
    });
  }, []);
  const counts = <SummaryCounts summary={summary} className="shrink-0 text-xs font-medium text-muted" />;

  if (files.length === 0) {
    return (
      <div className="flex min-w-0 flex-col gap-(--inbox-sp-2)">
        <div data-diff-header="" className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
          {sourceUrl && <ExternalLinkLine href={sourceUrl} />}
          {counts}
        </div>
      </div>
    );
  }

  const showHeader = Boolean(sourceUrl) || multiple;

  return (
    <div className="min-w-0 overflow-hidden rounded-(--inbox-r-sm) border border-line bg-lit">
      {showHeader && (
        <div
          data-diff-header=""
          className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-0.5 border-b border-line bg-well px-2.5 py-1.5 narrow:px-1.5"
        >
          {sourceUrl && <ExternalLinkLine href={sourceUrl} variant="plain" />}
          {multiple && (
            <button
              type="button"
              aria-label={t("diffCard.openFiles")}
              aria-expanded={listed}
              aria-controls={listed ? listId : undefined}
              onClick={() => setNavigation(previous => ({ ...previous, listed: !previous.listed }))}
              className="inline-flex min-h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-sm px-1.5 py-1 hover:bg-hover active:bg-press narrow:min-h-9"
            >
              {counts}
              <DisclosureChevron open={listed} />
            </button>
          )}
        </div>
      )}
      {listed && <FileJumpList id={listId} files={files} jump={jump} />}
      <div ref={body} data-unified-diff="" className={cn(
        "min-w-0",
        !full && "max-h-[min(70vh,32rem)] overflow-auto",
      )}>
        {files.map(file => {
          const expanded = !closed.has(file.key);
          const showBody = expanded && mounted.has(file.key);
          return <DiffFileSection key={file.key} file={file} multiple={multiple} expanded={expanded} toggle={toggle}
            renderProse={renderProse} look={showBody ? look : null} textHighlight={showBody ? textHighlight : undefined}
            needles={showBody ? needles : EMPTY_NEEDLES} />;
        })}
      </div>
    </div>
  );
});

const FileJumpList = memo(function FileJumpList({ id, files, jump }: {
  id: string;
  files: readonly DiffEntry[];
  jump: (key: string) => void;
}) {
  return <ul id={id} className="m-0 max-h-60 min-w-0 list-none overflow-y-auto border-b border-line bg-lit p-0">
    {files.map(file => <li key={file.key} className="border-b border-rule last:border-b-0">
      <button type="button" onClick={() => jump(file.key)}
        className="flex min-h-8 w-full min-w-0 cursor-pointer items-center gap-3 px-4 py-1.5 text-left text-sm hover:bg-hover active:bg-press narrow:min-h-10 narrow:px-3">
        <DiffFileHeading layout="inline" name={<DiffFileName file={file} line />} place={folderOf(file.path)} stats={<DiffFileStats file={file} />} />
      </button>
    </li>)}
  </ul>;
});

const DiffFileSection = memo(function DiffFileSection({ file, multiple, expanded, toggle, renderProse, look, textHighlight, needles }: {
  file: DiffEntry;
  multiple: boolean;
  expanded: boolean;
  toggle: (key: string) => void;
  renderProse: (text: string) => ReactNode;
  look: Look | null;
  textHighlight?: DiffTextHighlight | null;
  needles: readonly string[];
}) {
  const { name, place, stats } = diffFilePage(file);
  const heading = <DiffFileHeading layout="inline" name={name(true)} place={place} stats={stats} />;
  const headClass = cn(DIFF_FILE_HEAD, "flex min-h-(--diff-head-height) w-full min-w-0 items-center gap-3 px-4 py-1.5 text-left text-sm text-ink narrow:px-3");
  const placeholder = expanded && !look;
  return <section data-diff-section={file.key} className={cn(
    "border-t border-line first:border-t-0 [--diff-head-height:--spacing(9)]",
    multiple && "narrow:[--diff-head-height:--spacing(11)]",
    placeholder && "[content-visibility:auto] [contain-intrinsic-block-size:calc(var(--diff-head-height)+var(--diff-body-height))]",
  )} style={placeholder ? { "--diff-body-height": diffBodyEstimate(file) } as CSSProperties : undefined}>
    {multiple ? (
      <button type="button" data-diff-file-head="" aria-expanded={expanded} onClick={() => toggle(file.key)}
        className={cn(headClass, "cursor-pointer hover:bg-hover", !expanded && "border-b-0")}>
        <Icon name={expanded ? "down" : "right"} className="size-3.5 shrink-0 text-muted" />
        {heading}
      </button>
    ) : <div data-diff-file-head="" className={headClass}>{heading}</div>}
    {expanded && (look ? <div key="body" className={cn(
      "py-3 has-[>[data-line-rows]:first-child]:pt-0 has-[>[data-line-rows]:last-child]:pb-0",
      file.patch && OFFSCREEN_DIFF_BODY,
    )}>
      <FileChanges file={file} renderProse={renderProse} look={look} textHighlight={textHighlight} needles={needles} />
    </div> : (
      <div key="placeholder" data-diff-placeholder="" aria-hidden="true"
        className="pointer-events-none h-(--diff-body-height) overflow-clip whitespace-pre font-mono text-sm text-transparent [content-visibility:auto]">
        {diffSearchText(file)}
      </div>
    ))}
  </section>;
});

/** Approximate the unified row height, including context lines absent from the file's change counts. */
function diffBodyEstimate(file: DiffEntry) {
  const lines = file.patch?.match(/\n/g)?.length ?? 0;
  return `${Math.max(3, lines - 3) * 1.25}rem`;
}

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
  const note = (text: string, tone: MessageTone = "info") => <Message tone={tone} size="line" className="px-4 narrow:px-3" title={text} />;
  if (!file.kept) return <NotKept command={file.command} />;
  if (file.binary) return note(t("diffCard.binaryRows"));
  // A part the reader could not take is shown as written: its lines are not read as no change.
  if (doc && doc.kind !== "structured" && file.patch) return <div className="px-4 narrow:px-3"><CodeBlock text={file.patch} /></div>;
  if (!hasDiffRows(doc)) return file.change === "deleted" ? note(t("diffCard.deletedFile"))
    : file.oldPath ? note(t("diffCard.renamedOnly", { from: file.oldPath })) : note(t("diffCard.noRows"), "empty");
  // A document read by its lines, as code is (a computer's choice): the rows its patch holds.
  if (look.source && readsAsProse(file.path) && file.patch) {
    return <FileDiffRows doc={doc} split={look.split} textHighlight={textHighlight} needles={needles} />;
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
  if (!changes) return file.patch ? <FileDiffRows doc={doc} split={look.split} textHighlight={textHighlight} needles={needles} /> : note(t("diffCard.noRows"), "empty");
  if (!changes.length) return note(t("diffCard.blankOnly"));
  const proseFlagged = (pieces: readonly ExcerptPiece[]) => {
    if (!textHighlight || needles.length === 0) return false;
    const activeText = pieces.map(p => (p.kind === "same" || p.kind === "add" ? p.text : "")).join("");
    return lineMatchesEvidence(activeText, needles);
  };
  const flagBadge = textHighlight ? (
    <span
      className={cn(
        "ms-2 inline-block align-middle rounded-(--inbox-r-sm) px-1.5 py-0.5 font-sans text-micro font-semibold text-(--inbox-on-status,var(--lit))",
        textHighlight.tone === "ng" ? "bg-(--sent-back)" : "bg-done",
      )}
    >
      {textHighlight.label || t("deliverable.verdictNg")}
    </span>
  ) : null;
  // Side by side (a computer): each changed paragraph as it was at the left, its removed words marked, and as it is now
  // at the right, its added words marked; a paragraph only added or only removed stands on its own side, the other empty.
  if (look.split) return <ProseSides>
    {changes.map((change, i) => {
      const side = (drop: "add" | "del") => change.pieces.filter(piece => piece.kind !== drop);
      const has = (kind: "add" | "del") => change.pieces.some(piece => piece.kind === kind || piece.kind === "same");
      const flagged = proseFlagged(change.pieces);
      return [has("del") ? <p key={`${i}l`} className="m-0 text-base [overflow-wrap:anywhere]">{side("add").map((piece, j) => <Piece key={j} piece={piece} />)}</p> : <Empty key={`${i}l`} />,
        has("add") ? (
          <p
            key={`${i}r`}
            data-diff-flagged={flagged && textHighlight ? textHighlight.tone : undefined}
            className={cn(
              "m-0 -ms-3 border-s border-rule ps-3 text-base [overflow-wrap:anywhere]",
              flagged && textHighlight && (textHighlight.tone === "ng"
                ? "rounded-r-(--inbox-r-sm) border-s-2 border-(--sent-back) bg-verdict-ng-wash py-1 pe-2"
                : "rounded-r-(--inbox-r-sm) border-s-2 border-done bg-verdict-ok-wash py-1 pe-2"),
            )}
          >
            {side("del").map((piece, j) => <Piece key={j} piece={piece} />)}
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
              ? "rounded-r-(--inbox-r-sm) border-l-2 border-(--sent-back) bg-verdict-ng-wash px-2 py-1"
              : "rounded-r-(--inbox-r-sm) border-l-2 border-done bg-verdict-ok-wash px-2 py-1"),
          )}
        >
          {change.pieces.map((piece, j) => <Piece key={j} piece={piece} />)}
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
  return <div className="@container px-4 narrow:px-3">
    <div data-diff-column="" className={cn(COLUMN.body, "[&_[data-table-frame]]:w-max [&_[data-table-frame]]:max-w-[calc(50cqw+50%-var(--inset,0px)/2)]")}>{children}</div>
  </div>;
}

/**
 * A document side by side: as it was at the left, as it is now at the right, each side at most 42em (about 42 Japanese
 * letters), the two in the middle of a page wider than both, as a document one above the other stands (ProseColumn).
 */
function ProseSides({ children }: { children: ReactNode }) {
  return <div data-diff-prose="split" className="grid grid-cols-[repeat(2,minmax(0,42em))] justify-center gap-x-6 gap-y-3 px-4 narrow:grid-cols-1 narrow:px-3">{children}</div>;
}

/** The side a change has nothing on (a new file's old side, a removed paragraph's new one): filled grey and square, as an empty code row's is. */
function Empty() {
  return <div aria-hidden="true" data-diff-empty="" className="bg-well" />;
}

/** Begin painting a file's rows when they enter the reading area. */
function FileDiffRows({ doc, split, textHighlight, needles }: {
  doc: StructuredDiffDocument;
  split: boolean;
  textHighlight?: DiffTextHighlight | null;
  needles: readonly string[];
}) {
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  const colours = useDiffColours(doc, frame);
  return <StructuredDiffRows doc={doc} split={split} textHighlight={textHighlight} needles={needles} colours={colours} frame={setFrame} />;
}

/**
 * A file whose lines the report diff did not keep: they are in no diff on the screen, so the note says so and gives the
 * git command that shows them (the header's repo, both versions and the file), to copy.
 */
function NotKept({ command }: { command: string | null }) {
  const { t } = useTranslation("reader");
  return <div className="flex flex-col gap-1 px-4 narrow:px-3">
    <Message tone="info" size="line" title={t("diffCard.notKept")} description={command ? t("diffCard.notKeptHint") : undefined} />
    {command && <div className="flex items-start gap-1">
      <code className="min-w-0 flex-1 font-mono text-sm [overflow-wrap:anywhere]">{command}</code>
      <CopyButton clip={() => textClip(command)} label={t("diffCard.copyCommand")} className="-my-1 size-7 min-h-7 shrink-0" />
    </div>}
  </div>;
}

/** A piece of a changed paragraph: shared words as they read, added ones on green with a line under, removed ones on red struck through. */
function Piece({ piece }: { piece: ExcerptPiece }) {
  if (piece.kind === "gap") return <span className="text-muted">…</span>;
  if (piece.kind === "same") return <>{piece.text}</>;
  return piece.kind === "add"
    ? <ins className="rounded-xs bg-diff-add-word px-0.5 underline decoration-done decoration-2 underline-offset-4 [text-decoration-skip-ink:none]">{piece.text}</ins>
    : <del className="rounded-xs bg-diff-del-word px-0.5 line-through decoration-error">{piece.text}</del>;
}

/** A path of a Task's folder opened as it opens (openTaskFile), in this tab. */
export function FilesLink({ owner, path, className, children }: { owner: string; path: string; className?: string; children: ReactNode }) {
  return <a href={taskFilesLink(owner, path)} className={className} onClick={event => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    useViewStore.getState().openTaskFile(owner, path);
  }}>{children}</a>;
}
