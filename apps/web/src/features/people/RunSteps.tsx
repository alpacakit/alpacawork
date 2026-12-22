import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { type RunStepDetail, type RunStepPreview, type RunStepEntry, type RunStepsPage, type RunStepText } from "@alpacawork/contract/run";
import { readRunStep, readRunSteps } from "@/data/run-steps";
import { ApiError } from "@/data/client";
import { Message } from "@/components/ui/message";
import { cn } from "@/lib/utils";
import { DisclosureBody, isDisclosureMoving, onArrival } from "@/components/ui/disclosure";
import { closingFoldSummary } from "@/components/ui/fold-motion";
import { PassingLight } from "@/components/ui/passing-light";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { useWaited } from "@/components/ui/loadable";
import { cancelFramedBox, duration, easing, glideFramedBox, isFramedBoxMoving, reducedMotion } from "@/lib/motion";
import { keepPressedRow } from "@/features/reader/reading-position";

/* Hallmark · component: an agent's work line and its steps · genre: modern-minimal · theme: the app's own tokens (ink,
 * soft, muted, error, working, line) · states: folded (one line: the moving mark and the agent's words for its step,
 * else what it runs) · open (every step so far, one line each) · a step opened (what it ran and what came back, in
 * full) · a step done (✓), failed (red ✗) or of an unknown outcome (?) · reading · not readable · reduced motion (the
 * mark's three dots stand still, no light passes over the words) */

/** Codex names its items by their type; said as the tool names other agents give. Any other tool keeps its own name. */
const ITEM_NAMES: Record<string, string> = { command_execution: "Bash", file_change: "Edit", web_search: "WebSearch", mcp_tool_call: "MCP", collab_tool_call: "Agent" };
const toolName = (tool: string) => ITEM_NAMES[tool] ?? tool;
/** A file's name is at the end of its path: cut short, these lose their start. */
const atEnd = (kind: string) => kind === "file" || kind === "edit";
/** What was run, on one line as written: its spaces kept, cut at the end, boxed to its capitals (cut across only). */
const ONE_LINE = "cap-box min-w-0 overflow-x-clip text-ellipsis whitespace-pre font-mono";
/** What it ran keeps at least a few letters in sight on one line, however long the tool's name and the agent's words. */
const TARGET = "flex-1 min-w-[8ch]";
/**
 * A step's one line, a line high whatever it holds. Its words are boxed to their capitals (cap-box, cap-truncate), so
 * centring its parts centres the letters as drawn: the agent's words, a command's monospace, the marks and the chevron
 * beside them stand on one middle, whichever fonts draw them and whatever their size.
 */
const LINE = "@container flex min-h-lh min-w-0 items-center gap-1.5";
/** A tool's name gives way before what it ran: it never takes more than this of the line (LINE, the container). */
const TOOL = "max-w-[40cqi] flex-none cap-truncate text-muted";

/**
 * An agent at work: three dots go once round, gather into one and part again. It says only that the agent is going,
 * where one agent's work is open to read; under reduced motion the three dots stand still. The dots are boxes of
 * their own moved by transforms alone, so the motion runs on the compositor and lays out or paints nothing while it
 * goes. It moves on the work beat (lib/work-beat.ts), in step with every other sign of work, and stands between beats.
 * At rest the three point sideways, as far over its middle as under it, so it stands level with the words beside it.
 * Drawn the same each time, it is not drawn again with what it stands beside.
 */
export const WorkMark = memo(function WorkMark({ className }: { className?: string }) {
  // Clipped to its own box (overflow: clip): its turned boxes' corners would otherwise count toward what it stands in
  // and change a disclosure's measured height; the dots stay well inside the box, so nothing seen is clipped.
  return <span aria-hidden data-work-mark className={cn("relative inline-block size-3.5 flex-none self-center overflow-clip text-working", className)}>
    <span className="absolute inset-0 motion-safe:animate-mark-weave-turn">
      {[0, 1, 2].map(arm => <span key={arm} className="absolute inset-0" style={{ rotate: `${90 + arm * 120}deg` }}>
        <span className="absolute top-[37.5%] left-[37.5%] size-1/4 rounded-full bg-current [translate:0_-133.333%] motion-safe:animate-mark-weave-dot" />
      </span>)}
    </span>
  </span>;
});

const sameLine = (a: { line: RunStepPreview }, b: { line: RunStepPreview }) => a.line.tool === b.line.tool && a.line.kind === b.line.kind &&
  a.line.about === b.line.about && a.line.text === b.line.text && a.line.more === b.line.more;
/**
 * A step on one line, the same in the chat and the detail: the agent's own words for it when it gave them, alone, as
 * what it does reads before how; else what it ran as its preview starts, a command after `$` and any other tool after
 * its name, with how many lines follow. Opened, the step shows what it ran in full. Drawn again only when
 * what it says changes, not each time the activity it comes from is read anew.
 */
const LineWords = memo(function LineWords({ line }: { line: RunStepPreview }) {
  const { t } = useTranslation("people");
  if (line.about) return <span dir="auto" className="min-w-0 flex-1 cap-truncate">{line.about}</span>;
  const command = line.kind === "command";
  return <>
    {command ? <span aria-hidden className="flex-none cap-box font-mono text-muted">$</span> : <span className={TOOL}>{toolName(line.tool)}</span>}
    {atEnd(line.kind)
      ? <span dir="rtl" className={cn(ONE_LINE, TARGET, "text-left")}><bdi>{line.text}</bdi></span>
      : <span dir="auto" className={cn(ONE_LINE, TARGET)}>{line.text}</span>}
    {line.more > 0 && <span className="flex-none cap-box text-muted">{t("now.step.moreLines", { count: line.more })}</span>}
  </>;
}, sameLine);

/**
 * What an agent is doing now, on one line that keeps its height: the moving mark, then its latest step, or `idle` (the
 * words for an agent that has run nothing yet), with a light passing over them (PassingLight). `label` takes the step's
 * place where the steps are listed under it (how many there are), without the light: it heads the list, it is not what
 * is being done. `end` closes the line (seconds, a chevron).
 */
export function WorkLine({ step, idle, label, end, className, ...data }: { step: RunStepPreview | undefined; idle?: ReactNode; label?: string; end?: ReactNode; className?: string;
  [data: `data-${string}`]: true | undefined }) {
  if (!step && !idle && !label) return null;
  // Centred, not on one baseline: words and a command's monospace sit on different baselines, which would make a line
  // with a command a pixel taller than one without; their capitals centre instead (LINE).
  return <div data-work-line {...data} className={cn(LINE, "text-soft", className)}>
    <WorkMark />
    {label !== undefined ? <span className="min-w-0 flex-1 cap-truncate">{label}</span>
      : <PassingLight className="mr-auto">{step ? <LineWords line={step} /> : <span className="min-w-0 flex-1 cap-truncate">{idle}</span>}</PassingLight>}
    {end}
  </div>;
}

/**
 * A Run's steps as far as they are listed: from step `from` (counted from the Run's first, 0) to the latest, of
 * `total`, of the index's `generation`, every change up to its `version` taken in. `known` is every step it has been
 * told of, those before where it starts too, so a page of earlier steps read before a change cannot undo it.
 */
export type ListedSteps = { from: number; total: number; version: number; generation: number; steps: readonly RunStepEntry[];
  known: ReadonlyMap<number, RunStepEntry> };
/** `again`: read the list anew from the Run's latest steps, as when an answer is of a newer generation than the list. */
export type StepsRead = { run?: string; listed: ListedSteps | null; failed: boolean; earlier: () => void; again: () => void };
/** How many steps a Run has taken, as far as they were read. */
export const stepCount = (read: StepsRead) => read.listed?.total;
/** The steps a list starts with, and how many more a press on "earlier" adds. */
const FIRST = 12, EARLIER = 24;
type Answer = Pick<RunStepsPage, "steps" | "total" | "generation">;
/**
 * The one way a list takes in an answer, whichever read it came from and in whatever order answers arrive: each step
 * keeps the newer of what it holds and what came (by the version it changed at), so an older answer never undoes a newer
 * one. The list shows from `from` (where it was gone back to; a page of earlier steps moves it up), new steps go at its
 * foot. Only a read of every change since the list's version (`caughtUp`) moves its version. An answer of another
 * generation (the output was replaced) is not this list's: null, to read the list again.
 */
export function takeIn(listed: ListedSteps | null, answer: Answer, at: { from?: number; caughtUp?: number } = {}): ListedSteps | null {
  if (listed && answer.generation !== listed.generation) return null;
  const from = Math.max(0, at.from ?? listed?.from ?? answer.steps[0]?.n ?? answer.total);
  const known = new Map(listed?.known);
  for (const step of answer.steps) {
    const before = known.get(step.n);
    if (!before || before.changed <= step.changed) known.set(step.n, step);
  }
  const steps: RunStepEntry[] = [];
  for (let n = from; known.has(n); n++) steps.push(known.get(n)!);
  return { from, steps, known, generation: answer.generation, total: Math.max(answer.total, listed?.total ?? 0, from + steps.length),
    version: at.caughtUp ?? listed?.version ?? 0 };
}
/** Every step that changed after `version`, a page at a time until the answer is the latest. */
async function readChanges(run: string, version: number, signal: AbortSignal): Promise<Answer & { version: number }> {
  const steps: RunStepEntry[] = [];
  for (let since = version; ;) {
    const page = await readRunSteps(run, { since }, signal);
    steps.push(...page.steps);
    since = page.version;
    if (page.complete) return { steps, total: page.total, generation: page.generation, version: page.version };
  }
}
/**
 * The steps of Run `run`, read while `shown`: the latest few first, and earlier ones a page at a time on `earlier`.
 * Whenever `signal` changes (a step of the Run started or ended, any of them), only what changed since the list's
 * version is read and taken in, so how far it was gone back and the steps opened in it stay as they are. Every answer
 * is taken in one way (takeIn). Nothing is read while they are not shown; what was read of this Run stays, so they
 * are shown at once when they are shown again, and read anew from the latest then.
 */
export function useRunSteps(run: string | undefined, shown: boolean, signal: string | number = ""): StepsRead {
  const [state, setState] = useState<{ run?: string; listed: ListedSteps | null; failed: boolean }>({ listed: null, failed: false });
  const current = useRef(state);
  current.current = state;
  // What was read is of this Run's list: kept while it is not shown, to be shown at once when it is again.
  const mine = !!run && state.run === run;
  // A list of a replaced output is read again from its latest steps.
  const [restart, setRestart] = useState(0);
  const take = useCallback((answer: Answer, at?: Parameters<typeof takeIn>[2]) => {
    const previous = current.current;
    if (previous.run !== run || !previous.listed) return;
    const listed = takeIn(previous.listed, answer, at);
    if (!listed) { setRestart(count => count + 1); return; }
    // Held at once, so an answer taken in right after builds on this one.
    current.current = { run, failed: false, listed };
    setState(current.current);
  }, [run]);
  // Opened again, a failure of the last time is not said again before this read answers: set before it is drawn.
  useLayoutEffect(() => {
    if (run && shown) setState(previous => previous.failed ? { ...previous, failed: false } : previous);
  }, [run, shown, restart]);
  // The signal the list is up to date with: a first read is, so only a later change reads what changed.
  const told = useRef(signal);
  useEffect(() => {
    told.current = signal;
    if (!run || !shown) return;
    const abort = new AbortController();
    readRunSteps(run, { limit: FIRST }, abort.signal).then(page =>
      setState({ run, failed: false, listed: takeIn(null, page, { caughtUp: page.version }) }),
    () => { if (!abort.signal.aborted) setState(previous => previous.run === run && previous.listed ? { ...previous, failed: true } : { run, listed: null, failed: true }); });
    return () => abort.abort();
  }, [run, shown, restart]);
  // Read again by what changed since the version held; a read under way finishes first, then the next takes its version.
  const reading = useRef<Promise<unknown>>(Promise.resolve());
  const loaded = shown && mine && !!state.listed;
  useEffect(() => {
    if (!run || !loaded || told.current === signal) return;
    told.current = signal;
    const abort = new AbortController();
    reading.current = reading.current.then(async () => {
      const held = current.current.listed;
      if (abort.signal.aborted || !held || current.current.run !== run) return;
      try {
        const changes = await readChanges(run, held.version, abort.signal);
        take(changes, { caughtUp: changes.version });
      } catch { if (!abort.signal.aborted) setState(previous => ({ ...previous, failed: true })); }
    });
    return () => abort.abort();
  }, [run, loaded, signal, take]);
  const earlier = useCallback(() => {
    const listed = current.current.listed;
    if (!run || !listed || listed.from === 0) return;
    const from = Math.max(0, listed.from - EARLIER);
    readRunSteps(run, { from, limit: listed.from - from }).then(page => take(page, { from }),
      () => setState(previous => ({ ...previous, failed: true })));
  }, [run, take]);
  const again = useCallback(() => setRestart(count => count + 1), []);
  // The same object while nothing in it changes, so what is drawn from it is not drawn again for nothing.
  return useMemo(() => mine ? { ...state, earlier, again } : { listed: null, failed: false, earlier, again }, [mine, state, earlier, again]);
}

const BLOCK = "m-0 px-2.5 py-2 font-mono whitespace-pre-wrap [overflow-wrap:anywhere]";
/** What a step ran or got back, as written, saying how much was left out past the limit. A command is said after `$`. */
function StepText({ text, tone, prompt, ...data }: { text: RunStepText; tone: string; prompt?: boolean; "data-run-step-input"?: true; "data-run-step-output"?: true }) {
  const { t } = useTranslation("people");
  // The prompt is drawn, not written: the block's words, copied or read, are the command alone.
  return <pre dir="auto" {...data} className={cn(BLOCK, tone, prompt && "before:text-muted before:content-['$_']")}>{text.text}
    {text.omitted > 0 && <span className="block font-sans text-muted">{t("now.step.omitted", { count: text.omitted })}</span>}
    {!!text.omittedFiles && <span data-run-step-more-files className="block font-sans text-muted">{t("now.step.omittedFiles", { count: text.omittedFiles })}</span>}</pre>;
}
/**
 * What one step ran and got back, read when it is opened and again when it changes, and held while it is closed: the
 * row is one step (its place and its ID), so what was read of it stays its text, drawn as it folds and at once when it
 * is opened again, until a newer read takes its place. An answer of another generation than the list is not taken; of a newer one, the
 * list is read anew (`again`), and this step is read again once the list holds it. Not found (the output it was read
 * from is no longer there), the list is read anew too.
 */
function useStepDetail(run: string, step: RunStepEntry, generation: number, open: boolean, again: () => void, onReady: (key: string) => void) {
  const [detail, setDetail] = useState<{ value: RunStepDetail | null; failed: boolean } | null>(null);
  const { n, id, changed } = step;
  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    const key = `${run}:${n}:${id}`;
    readRunStep(run, n, abort.signal).then(value => {
      if (abort.signal.aborted || value.generation < generation) return;
      if (value.generation > generation) { again(); return; }
      setDetail({ value, failed: false });
      onReady(key);
    }, error => {
      if (abort.signal.aborted) return;
      if (error instanceof ApiError && error.code === "not_found") { again(); return; }
      setDetail(held => held?.value ? held : { value: null, failed: true });
      onReady(key);
    });
    return () => abort.abort();
  }, [run, n, id, changed, open, generation, again, onReady]);
  return detail;
}
/** The fade over a scrolled box's top (LogBox's mask): a line brought into sight stays under it. */
const fadeHeight = (element: HTMLElement) => 2 * Number.parseFloat(getComputedStyle(element.ownerDocument.documentElement).fontSize);
/**
 * One step of the list: its line, and on a press what it ran and what came back, in full. It unfolds as every
 * disclosure does (DisclosureBody), at once with what it shows when that is read soon, else with a placeholder of its
 * shape in its place; once unfolded, the box glides just so far that its first lines come into sight, the pressed line
 * staying in sight under the box's fade.
 */
const StepRow = memo(function StepRow({ run, step, generation, open, toggle, again, onReady }: { run: string; step: RunStepEntry; generation: number;
  open: boolean; toggle: (step: RunStepEntry, row: HTMLElement) => void; again: () => void; onReady: (key: string) => void }) {
  const { t } = useTranslation("people");
  const detail = useStepDetail(run, step, generation, open, again, onReady);
  const item = useRef<HTMLLIElement>(null);
  const waited = useWaited(open && !detail);
  const stepKey = `${run}:${step.n}:${step.id}`;
  useEffect(() => {
    if (open && (detail || waited)) onReady(stepKey);
  }, [open, detail, waited, onReady, stepKey]);
  const unfolded = open && (!!detail || waited);
  const shown = unfolded && !!detail?.value;
  useEffect(() => {
    const row = item.current, box = row?.closest<HTMLElement>("[data-run-log]"), body = row?.querySelector<HTMLElement>("[data-disclosure-body]");
    if (!shown || !row || !box || !body) return;
    const reveal = () => {
      const area = box.getBoundingClientRect(), place = row.getBoundingClientRect();
      const by = Math.min(place.bottom - area.bottom, place.top - area.top - fadeHeight(box));
      if (by > 0) box.scrollBy({ top: by, behavior: reducedMotion() ? "instant" : "smooth" });
    };
    if (!isDisclosureMoving(body)) { reveal(); return; }
    return onArrival(body, reveal);
  }, [shown]);
  return <li ref={item} data-run-step={step.state} className="min-w-0">
    <button type="button" aria-expanded={open} onClick={event => toggle(step, event.currentTarget)}
      className="@container box-content flex min-h-lh w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-sm py-0.5 text-left text-soft outline-none hover:text-ink focus-visible:outline-2 focus-visible:outline-ring narrow:py-1.5">
      <span data-run-step-mark className={cn("w-2.5 flex-none cap-box text-center font-sans", step.state === "failed" ? "text-error" : step.state === "running" ? "text-working motion-safe:animate-pulse" : "text-muted")}>
        {/* The running step's dot is drawn, not a character: a ● sits where its font puts it, the row centres a box. */}
        {step.state === "running" ? <span aria-hidden className="mx-auto block size-1.25 rounded-full bg-current" />
          : <span aria-hidden>{step.state === "failed" ? "✗" : step.state === "unknown" ? "?" : "✓"}</span>}
        <span className="sr-only">{step.state === "running" ? t("now.step.state.running") : step.state === "failed" ? t("now.step.state.failed")
          : step.state === "unknown" ? t("now.step.state.unknown") : t("now.step.state.done")}</span></span>
      <LineWords line={step} />
    </button>
    <DisclosureBody open={unfolded} swap={detail?.value ? `read ${detail.value.changed}` : detail ? "failed" : "wait"}><div data-run-step-open={unfolded || undefined} className="mt-1 mb-2 ml-4 flex min-w-0 flex-col gap-1">
      {detail?.value ? <>
        <div className={cn("min-w-0 overflow-hidden rounded-sm border border-line bg-bg", step.state === "failed" && "border-l-2 border-l-error")}>
          <StepText data-run-step-input text={detail.value.input} tone="text-ink" prompt={step.kind === "command"} />
          {detail.value.output && <StepText data-run-step-output text={detail.value.output} tone={cn("border-t border-line", step.state === "failed" ? "text-error" : "text-soft")} />}
        </div>
        {step.state === "unknown" && <Message tone="caution" size="line" quiet title={t("now.step.unknown")} className="text-xs" />}
        {detail.value.detailsDropped && <Message tone="caution" size="line" quiet data-run-step-dropped title={t("now.step.detailsDropped")} className="text-xs" />}</>
        : detail?.failed ? <Message tone="error" size="line" title={t("now.step.unreadableOne")} className="text-xs" />
        : <RegionSkeleton shape="runStep" />}
    </div></DisclosureBody>
  </li>;
});
const NOTE = "py-0.5 text-muted narrow:py-1.5";
/**
 * A Run's steps, oldest first, one line each, each opening to what it ran and what came back, under the line that
 * opens them (`open`). They unfold and fold as every disclosure does (DisclosureBody): at once with the steps when they
 * are read soon, else with a placeholder of their shape first. Folded, what was read stays drawn as it folds and is
 * shown at once when opened again, brought up to date under it (useRunSteps keeps it, and reads nothing while folded). It starts at the latest few; steps that come after are added under them, so what is being read stays
 * where it is, and a press at the top reads the ones before, a page at a time, back to the Run's first.
 */
export const StepList = memo(function StepList({ steps, open, className }: { steps: StepsRead; open: boolean; className?: string }) {
  const { t } = useTranslation("people");
  const { listed, run } = steps;
  const toggle = useCallback((step: RunStepEntry, row: HTMLElement) => {
    // What is under the box moves as the step opens or closes; the box (where it was pressed) stays where it is.
    const box = row.closest<HTMLElement>("[data-run-log]");
    if (box) keepPressedRow(box);
    setOpened(previous => {
      const next = new Map(previous);
      if (!next.delete(step.n)) next.set(step.n, step.id);
      return next;
    });
  }, []);
  // The steps opened, by their place in the Run (`n`) and the step there (its ID), and which ones have content ready to
  // unfold (`ready`). StepList owns both so LogBox expands in the same commit without child-to-parent layout callbacks.
  const [opened, setOpened] = useState<ReadonlyMap<number, string>>(new Map());
  const [ready, setReady] = useState<ReadonlySet<string>>(new Set());
  const markReady = useCallback((key: string) => {
    setReady(previous => previous.has(key) ? previous : new Set([...previous, key]));
  }, []);
  useEffect(() => {
    if (!listed) return;
    const at = new Map(listed.steps.map(step => [step.n, step.id]));
    setOpened(previous => [...previous].every(([n, id]) => at.get(n) === id) ? previous
      : new Map([...previous].filter(([n, id]) => at.get(n) === id)));
    setReady(previous => {
      if (!previous.size || !run) return previous;
      const prefix = `${run}:`;
      const keep = [...previous].filter(key => {
        if (!key.startsWith(prefix)) return false;
        const rest = key.slice(prefix.length);
        const colon = rest.indexOf(":");
        if (colon === -1) return false;
        return at.get(Number(rest.slice(0, colon))) === rest.slice(colon + 1);
      });
      return keep.length === previous.size ? previous : new Set(keep);
    });
  }, [listed?.generation, run]); // eslint-disable-line react-hooks/exhaustive-deps -- pruned only when a list is read anew or switches runs
  // Folded, the steps opened in it close with it: opened again, it stands at its foot as it first did.
  useEffect(() => {
    if (open) return;
    setOpened(previous => previous.size ? new Map() : previous);
    setReady(previous => previous.size ? new Set() : previous);
  }, [open]);
  const hasExpanded = !!run && [...opened].some(([n, id]) => ready.has(`${run}:${n}:${id}`));
  const waited = useWaited(open && !listed && !steps.failed);
  const unfolded = open && (!!listed || steps.failed || waited);
  return <DisclosureBody open={unfolded} swap={listed ? "read" : steps.failed ? "failed" : "wait"}>
    {listed && run ? (listed.steps.length
      ? <LogBox listed={listed} open={open} expanded={hasExpanded} className={className}><ol data-run-steps={open ? "open" : "folded"} className="m-0 flex list-none flex-col p-0 text-xs">
        {listed.from > 0 && <li><button type="button" data-run-steps-more onClick={steps.earlier}
          className={cn("cursor-pointer rounded-sm underline-offset-2 outline-none hover:text-ink hover:underline focus-visible:outline-2 focus-visible:outline-ring", NOTE)}>
          {t("now.step.older", { count: Math.min(EARLIER, listed.from), rest: listed.from })}</button></li>}
        {steps.failed && <li><Message tone="error" size="line" title={t("now.step.unreadable")} className={cn("text-xs", NOTE)} /></li>}
        {listed.steps.map(step => <StepRow key={`${step.n}:${step.id}`} run={run} step={step} generation={listed.generation}
          open={opened.get(step.n) === step.id} toggle={toggle} again={steps.again} onReady={markReady} />)}</ol></LogBox>
      : <Message tone="empty" size="line" quiet title={t("now.step.none")} className={cn("text-xs", NOTE, className)} />)
      : steps.failed ? <Message tone="error" size="line" title={t("now.step.unreadable")} className={cn("text-xs", NOTE, className)} />
      : <RegionSkeleton shape="runSteps" className={className} />}
  </DisclosureBody>;
});

/**
 * The steps' own framed box, as high as a dozen lines at most, so the words, the people and the History around it stay
 * in sight however long the Run worked. It opens at its foot (the latest step, as a terminal does), stays at its foot
 * while new steps come if it was there, and keeps the reader's place when earlier steps are added at its top.
 */
function LogBox({ listed, open, expanded, className, children }: { listed: ListedSteps; open: boolean; expanded: boolean; className?: string; children: ReactNode }) {
  const shell = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  // Where the reader was when the steps last changed or they last scrolled: at the foot, or how high the list was.
  const at = useRef<{ from: number; height: number; foot: boolean } | null>(null);
  const lastHeight = useRef<number | null>(null);
  const lastScrollTop = useRef(0);
  const wasExpanded = useRef(expanded);
  const from = useRef(listed.from);
  from.current = listed.from;
  const remember = useCallback(() => {
    const element = box.current;
    if (!element || isFramedBoxMoving(shell.current)) return;
    lastScrollTop.current = element.scrollTop;
    at.current = { from: from.current, height: element.scrollHeight, foot: element.scrollHeight - element.scrollTop - element.clientHeight < 8 };
    // Lines above what is shown fade in at the top, so a box opened at its foot says there is more before (no redraw).
    shell.current?.toggleAttribute("data-above", element.scrollTop > 4);
  }, []);
  useEffect(() => {
    const frame = shell.current;
    if (!frame) return;
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
      if (!isFramedBoxMoving(frame)) {
        lastHeight.current = frame.offsetHeight;
      }
    });
    observer?.observe(frame);
    return () => {
      observer?.disconnect();
      cancelFramedBox(frame);
    };
  }, []);
  // Opened again, it opens at its foot as it first did, with what was read before, before it is read anew.
  useLayoutEffect(() => {
    const frame = shell.current;
    const element = box.current;
    if (!open || !frame || !element) return;
    element.scrollTop = element.scrollHeight;
    wasExpanded.current = expanded;
    lastHeight.current = frame.offsetHeight;
    remember();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- only resets scroll/baseline when the LogBox itself opens
  }, [open, remember]);
  useLayoutEffect(() => {
    const frame = shell.current;
    const element = box.current;
    if (!frame || !element) return;
    const before = at.current;
    if (before && listed.from < before.from) element.scrollTop += element.scrollHeight - before.height;
    // Read anew from the latest (opened again), it opens at its foot as it first did.
    else if (!before || before.foot || listed.from > before.from) element.scrollTop = element.scrollHeight;
    lastHeight.current = frame.offsetHeight;
    remember();
  }, [listed, remember]);
  // Expand/collapse height changes glide through the shared compositor owner (`glideFramedBox`) on one clock.
  useLayoutEffect(() => {
    const frame = shell.current;
    const scroller = box.current;
    if (!frame || !scroller) return;
    if (!open) {
      cancelFramedBox(frame);
      wasExpanded.current = expanded;
      lastHeight.current = frame.offsetHeight;
      return;
    }
    if (expanded === wasExpanded.current) return;
    wasExpanded.current = expanded;
    const fromHeight = lastHeight.current;
    if (fromHeight === null) {
      lastHeight.current = frame.offsetHeight;
      return;
    }
    const closing = expanded ? { height: 0, duration: 0 } : closingFoldSummary(scroller);
    const { height } = glideFramedBox(frame, scroller, fromHeight, {
      duration: Math.max(duration("base"), closing.duration),
      easing: easing("in-out"),
      scrollTop: lastScrollTop.current,
      closingContentHeight: closing.height,
      onFinish: remember,
    });
    lastHeight.current = height;
  }, [expanded, open, remember]);
  return <div ref={shell}
    className={cn(
      "relative flex max-h-[min(19rem,45vh)] flex-col rounded-md border border-line bg-well narrow:max-h-[min(22rem,50vh)] data-above:[mask-image:linear-gradient(to_bottom,transparent,black_2rem)]",
      expanded && "max-h-[min(32rem,70vh)] narrow:max-h-[min(32rem,70vh)]",
      className,
    )}>
    <div ref={box} data-run-log onScroll={remember} className="relative z-1 min-h-0 flex-1 overflow-y-auto px-2.5 py-1.5 [scrollbar-width:thin]">
      {children}
    </div>
  </div>;
}
