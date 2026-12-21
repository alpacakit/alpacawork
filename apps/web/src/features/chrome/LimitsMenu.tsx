import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { AgentMark } from "@/components/ui/agent-mark";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { isLimitSpent, isLimitWindowCurrent, type AgentLimits, type LimitWindow } from "@alpacawork/contract/agent-limits";
import { Button, HEAD_MARK, HEAD_MARK_GAP } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { useRefreshAgentLimits } from "@/data/queries";
import { notify } from "@/lib/notify";
import { Popup } from "@/components/ui/popup";
import { useFrameSelector } from "@/data/workspace-store";
import { resources } from "@/data/resources";
import { barLimit, barLimits, type BarLimit, besideModelWindow, limitsReadAt, limitTone, readWords, resetWords, resolveStoppedForm, staleWords, STOPPED_FORMS, stoppedWords, type StoppedForm, windowLabel } from "@/domain/limits";
import { AGENT_NAMES } from "@/domain/agent-names";
import { useNow } from "@/state/clock";
import { openSettings } from "@/state/dialog-store";
import { cn } from "@/lib/utils";
import { TONE_FILL, TONE_TEXT, UsageRing, percentText } from "@/components/ui/usage-ring";
import { contentWidth, useWidthBucket } from "@/lib/element-width";
import { projectHeaderLabelMin } from "./project-header-display";

/* Hallmark · component: plan limits in the bar · genre: modern-minimal · theme: the app's own tokens (working, warn, error, line) */

const identityWidth = (width: number) => width;
const px = (value: string) => { const size = parseFloat(value); return Number.isFinite(size) ? size : 0; };
const drawn = (element: Element | null): element is HTMLElement => !!element && element.getClientRects().length > 0;
interface StoppedCandidate {
  room: number;
  requireClock: boolean;
}
interface StoppedRooms {
  /** Candidate widths in order of layout compactness: one row with a heading label, one row with mark only,
   *  and — when the header allows wrapping — a wrapped row beside trailing buttons, then its own wrapped row. */
  candidates: readonly StoppedCandidate[];
}
const ROOMLESS: StoppedRooms = { candidates: [{ room: Infinity, requireClock: false }] };

/** The width the header has for the stopped words, with every other control at its own size. Single-row layouts
 *  share the row with the project heading first; when a wrapping desktop header cannot fit any reset time on one row,
 *  it tries the wrapped action row beside trailing controls before claiming a row of its own. */
function stoppedRoom(trigger: HTMLButtonElement): StoppedRooms {
  const header = trigger.closest<HTMLElement>("[data-inbox-left-head]");
  if (!header || !(header.getBoundingClientRect().width > 0)) return ROOMLESS;
  const triggerStyle = getComputedStyle(trigger);
  const stopped = trigger.querySelector<HTMLElement>("[data-limits-stopped]");
  const parts = [...trigger.children].filter((child): child is HTMLElement =>
    child !== stopped && child instanceof HTMLElement && getComputedStyle(child).position !== "absolute" && drawn(child));
  const triggerGap = px(triggerStyle.columnGap);
  const chrome = px(triggerStyle.paddingLeft) + px(triggerStyle.paddingRight)
    + parts.reduce((sum, part) => sum + part.getBoundingClientRect().width, 0) + triggerGap * parts.length;
  const history = header.querySelector<HTMLElement>("[data-history-buttons]");
  const offline = header.querySelector<HTMLElement>("[data-offline-mark]");
  const historyWidth = drawn(history) ? history.getBoundingClientRect().width : 0;
  const offlineWidth = drawn(offline) ? offline.getBoundingClientRect().width : 0;
  const headerStyle = getComputedStyle(header);
  const heading = header.querySelector<HTMLElement>("[data-project-heading]");
  const headingFloor = heading ? px(getComputedStyle(heading).minInlineSize) || heading.getBoundingClientRect().width : 0;
  const trailing = header.querySelector<HTMLElement>("[data-inbox-header-trailing]");
  const trailingItems = trailing ? [...trailing.children].filter((child): child is HTMLElement => drawn(child)) : [];
  const trailingWidth = trailingItems.reduce((sum, item) => sum + item.getBoundingClientRect().width, 0);
  const gap = px(headerStyle.columnGap);
  const count = 2 + (historyWidth > 0 ? 1 : 0) + (offlineWidth > 0 ? 1 : 0) + trailingItems.length;
  const gaps = gap * (count - 1) - (offlineWidth > 0 ? gap / 2 : 0);
  const headerWidth = contentWidth(header);
  const full = headerWidth - headingFloor - historyWidth - offlineWidth - trailingWidth - chrome - gaps;
  const preferred = full - (projectHeaderLabelMin(headingFloor) - headingFloor);
  if (headerStyle.flexWrap !== "wrap") {
    return { candidates: [{ room: preferred, requireClock: false }, { room: full, requireClock: false }] };
  }
  const actions = header.querySelector<HTMLElement>("[data-inbox-header-actions]");
  const status = trigger.closest<HTMLElement>("[data-inbox-header-status]");
  const actionGap = actions ? px(getComputedStyle(actions).columnGap) : gap;
  const statusGap = status ? px(getComputedStyle(status).columnGap) : gap / 2;
  const ownGaps = (historyWidth > 0 ? actionGap : 0) + (offlineWidth > 0 ? statusGap : 0);
  const wrappedOwn = headerWidth - historyWidth - offlineWidth - chrome - ownGaps;
  const trailingGaps = trailingItems.length > 0 ? actionGap + gap * (trailingItems.length - 1) : 0;
  const wrappedRow = wrappedOwn - trailingWidth - trailingGaps;
  return {
    candidates: [
      { room: preferred, requireClock: false },
      { room: full, requireClock: false },
      { room: wrappedRow, requireClock: true },
      { room: wrappedOwn, requireClock: true },
    ],
  };
}

/** Follows the header's layout, so a changed width, history or connection state picks a wording that still fits. */
function useStoppedRoom(trigger: RefObject<HTMLButtonElement | null>, active: boolean): StoppedRooms {
  const [room, setRoom] = useState(ROOMLESS);
  useLayoutEffect(() => {
    if (!active) return;
    const element = trigger.current;
    if (!element) return;
    const measure = () => {
      const next = stoppedRoom(element);
      setRoom(current => next.candidates.length === current.candidates.length
        && next.candidates.every((candidate, index) => {
          const prev = current.candidates[index]!;
          return candidate.requireClock === prev.requireClock
            && (candidate.room === prev.room || Math.abs(candidate.room - prev.room) < 0.25);
        })
        ? current : next);
    };
    measure();
    const header = element.closest<HTMLElement>("[data-inbox-left-head]");
    if (!header || typeof ResizeObserver === "undefined" || typeof MutationObserver === "undefined") return;
    const resized = new ResizeObserver(measure);
    const watched = new Set<Element>([header, element]);
    for (const node of header.querySelectorAll("[data-project-heading], [data-history-buttons], [data-offline-mark], [data-inbox-header-trailing], [data-search-toggle], [data-inbox-views]")) watched.add(node);
    for (const node of watched) resized.observe(node);
    const changed = new MutationObserver(measure);
    changed.observe(header, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "data-project-marked"] });
    return () => { resized.disconnect(); changed.disconnect(); };
  });
  return room;
}

/** A rounded label must not show 100% while the provider still reports room. */
const limitPercentText = (value: number) => percentText(isLimitSpent(value) ? 100 : Math.min(value, 99));

const LIMIT_COLUMNS = "grid grid-cols-[minmax(0,1.15fr)_minmax(0,1.35fr)_minmax(0,1.05fr)] items-center gap-x-4 narrow:grid-cols-[minmax(0,8rem)_minmax(0,1fr)] narrow:gap-x-3";
const LIMIT_USAGE = "grid grid-cols-[minmax(0,1fr)_2.5rem] items-center gap-x-2";

/** Align usage and the reset across agents. On a phone, place the reset beneath the metric line so spacing stays uniform. */
function WindowRow({ window, now, scoped, shown }: { window: LimitWindow; now: number; scoped: boolean; shown: boolean }) {
  const { t, i18n } = useTranslation("chrome");
  const current = isLimitWindowCurrent(window, now);
  const tone = current ? limitTone(window.usedPercent) : "normal";
  const reset = current ? resetWords(window.resetsAt, now, i18n.language, t) : null;
  const compactReset = current ? resetWords(window.resetsAt, now, i18n.language, t, true) : null;
  const width = Math.min(100, window.usedPercent);
  return <li data-limit-window={window.kind} data-limit-shown={shown || undefined} className="flex flex-col gap-1">
    <div className={cn(LIMIT_COLUMNS, "min-h-4")}>
      <span className="grid grid-cols-[0.125rem_minmax(0,1fr)] items-center gap-x-1.5">
        {shown && <span aria-hidden className={cn("col-start-1 row-start-1 h-3.5 rounded-full", TONE_FILL[tone])} />}
        <span className={cn("col-start-2 row-start-1 cap-box wrap-anywhere", shown && "font-semibold")}>
          {windowLabel(window, t, scoped)}</span>
      </span>
      <div className={LIMIT_USAGE}>
        <span aria-hidden className="h-1.5 overflow-hidden rounded-full bg-line">
          {current && width > 0 && <span className={cn("block h-full min-w-1.5 rounded-full", TONE_FILL[tone])} style={{ width: `${width}%` }} />}
        </span>
        <span className={cn("text-right font-medium tabular-nums cap-box", current ? TONE_TEXT[tone] : "text-soft")}>
          {current ? limitPercentText(window.usedPercent) : "—"}</span>
      </div>
      <span className="cap-box text-right text-xs text-muted tabular-nums narrow:hidden">
        {compactReset && <>
          <span aria-hidden>{compactReset}</span>
          <span className="sr-only">{reset}</span>
        </>}
      </span>
    </div>
    {current
      ? reset && <p className="m-0 hidden pl-2 text-xs text-muted narrow:block">{reset}</p>
      : <p className="m-0 pl-2 text-xs text-muted">{t("limits.reset.done")}</p>}
  </li>;
}

/** An agent's windows under its name, and the account it is signed in as beside the name, or under it when the two do not
 *  fit on one line: the address is shown whole, as the part that tells two accounts apart may be anywhere in it. Its place
 *  in the stack and its models are the settings' to show (the gear opens them); the list is already in their order. One
 *  with no windows to show says why under its heading, and one whose latest read failed says from when its windows are. */
function AgentBlock({ agent, now, shown }: { agent: AgentLimits; now: number; shown: LimitWindow | null }) {
  const { t, i18n } = useTranslation("chrome");
  const name = AGENT_NAMES[agent.adapter].short;
  const note = agent.state === "unsupported" ? t("limits.unsupported") : agent.state === "unavailable" ? t("limits.unavailable")
    : agent.windows.length === 0 ? t("limits.none") : null;
  return <section data-limit-agent={agent.adapter} aria-label={name}
    className="flex flex-col gap-2 border-t border-rule py-3 last:pb-0.5 narrow:gap-3 narrow:py-3.5 narrow:last:pb-0">
    {/* A line that wraps starts under the name: the row is inset by the mark and its gap (size-5 + gap-2), and the
        heading is pulled back out by as much. */}
    <div className="flex min-h-5 flex-wrap items-center gap-x-3 gap-y-0.5 ps-7">
      <h3 className="m-0 -ms-7 flex flex-none items-center gap-2 text-sm font-semibold">
        <span className="grid size-5 flex-none place-items-center"><AgentMark name={agent.adapter} kind={agent.adapter} roomy /></span>
        <span className="cap-box">{name}</span></h3>
      {agent.account && <span data-limit-account className="max-w-full min-w-0 wrap-anywhere text-xs text-muted">{agent.account}</span>}
    </div>
    {note && <p className="m-0 text-xs text-muted">{note}</p>}
    {/* The latest read failed: the windows are the older ones, and say from when. */}
    {agent.failedAt && agent.observedAt && <p data-limit-stale className="m-0 text-xs text-warn">{staleWords(agent.observedAt, now, i18n.language, t)}</p>}
    {!note && <ul className="m-0 flex list-none flex-col gap-2 p-0 text-sm narrow:gap-2.5">{agent.windows.map((window, at) =>
      <WindowRow key={at} window={window} now={now} scoped={besideModelWindow(window, agent.windows)} shown={window === shown} />)}</ul>}
  </section>;
}

/** The bar's words for a screen reader (and its tooltip): what the ring and the name say, with the window and the percent. */
function barWords(shown: BarLimit, name: string, now: number, locale: string, t: (key: string, options?: Record<string, unknown>) => string): string {
  if (shown.kind === "stopped") return t("limits.barStopped", { agent: name, state: stoppedWords(shown.window, now, locale, t) });
  if (shown.kind === "limited") return t("limits.barLabel", { agent: name, window: windowLabel(shown.window, t), percent: limitPercentText(shown.window.usedPercent) });
  return t(shown.kind === "reset" ? "limits.barReset" : shown.kind === "unknown" ? "limits.barUnknown" : "limits.barUnlimited", { agent: name });
}

/**
 * One agent in the bar: its mark inside an integrated usage ring as full as the window that holds it. One nothing holds
 * draws four open arcs; one whose limits are unknown draws a dashed ring so it never reads as 0%. A stopped agent fades
 * only its ring while keeping the agent mark crisp, since a spent ring and one past 80% share a colour.
 */
function BarAgent({ limit }: { limit: BarLimit }) {
  const percent = "window" in limit ? limit.window.usedPercent : 0;
  return <span data-limits-agent={limit.agent.adapter} data-limit-kind={limit.kind} className="flex flex-none items-center">
    <UsageRing
      percent={percent}
      tone={limitTone(percent)}
      open={limit.kind === "unlimited"}
      unknown={limit.kind === "unknown"}
      dimRing={limit.kind === "stopped"}
      round={<AgentMark name={limit.agent.adapter} kind={limit.agent.adapter} className="size-3" />}
    />
  </span>;
}

/**
 * The bar's plan limits: up to two agents tasks run on (`barLimits`), each as a ring and its mark, with no names: the
 * marks say whose they are. While every agent is stopped, it shows only the one that works again first, and until when,
 * so the time reads as that agent's. The windows, percents and reset times are in the label and the menu.
 * A press opens every agent's windows with when each resets and the account each is signed in as. Nothing shows until
 * some agent's limits are known.
 */
export function LimitsMenu() {
  const { t, i18n } = useTranslation("chrome");
  // The bar is drawn before the first index: the limits are read once it names the workspace.
  const root = useFrameSelector(data => data?.info.root ?? null);
  const limits = useQuery({ ...resources.agentLimits(root ?? ""), enabled: !!root });
  // A refresh asks every agent again now: no model is called, so it costs no tokens, only a second or two.
  const { refresh, refreshing } = useRefreshAgentLimits();
  useNow();
  const now = Date.now();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const agents = limits.data?.agents ?? [];
  const shown = limits.data ? barLimit(limits.data, now) : null;
  const stopped = shown?.kind === "stopped" ? shown.window : null;
  const stoppedLabels = stopped ? Object.fromEntries(STOPPED_FORMS.map(form =>
    [form, stoppedWords(stopped, now, i18n.language, t, form)])) as Record<StoppedForm, string> : null;
  const probes = {
    full: useRef<HTMLSpanElement>(null),
    compact: useRef<HTMLSpanElement>(null),
    short: useRef<HTMLSpanElement>(null),
    brief: useRef<HTMLSpanElement>(null),
    word: useRef<HTMLSpanElement>(null),
  };
  const widths: Record<StoppedForm, number> = {
    full: useWidthBucket(probes.full, identityWidth, { active: !!stopped, initialWidth: Infinity, ignoreZero: true }),
    compact: useWidthBucket(probes.compact, identityWidth, { active: !!stopped, initialWidth: Infinity, ignoreZero: true }),
    short: useWidthBucket(probes.short, identityWidth, { active: !!stopped, initialWidth: Infinity, ignoreZero: true }),
    brief: useWidthBucket(probes.brief, identityWidth, { active: !!stopped, initialWidth: Infinity, ignoreZero: true }),
    word: useWidthBucket(probes.word, identityWidth, { active: !!stopped, initialWidth: Infinity, ignoreZero: true }),
  };
  const rooms = useStoppedRoom(trigger, !!stopped);
  const fitForm = (room: number, requireClock: boolean): StoppedForm | null => {
    const form = resolveStoppedForm(room, widths);
    if (!form || form === "word") return null;
    return requireClock && form === "brief" ? null : form;
  };
  // Prefer keeping one row (any dated wording); once wrapping is needed, keep the clock time on the wrapped row.
  const stoppedForm: StoppedForm | null = stoppedLabels
    ? rooms.candidates.map(candidate => fitForm(candidate.room, candidate.requireClock)).find(form => form !== null)
      ?? resolveStoppedForm(rooms.candidates.at(-1)?.room ?? Infinity, widths)
    : null;
  const stoppedLabel = stoppedLabels && stoppedForm ? stoppedLabels[stoppedForm] : null;
  if (!shown || !limits.data) return null;
  // The menu marks the window the bar's agent of now shows, so its figure is found there.
  const shownWindow = "window" in shown ? shown.window : null;
  const bar = stopped ? [shown] : barLimits(limits.data, now);
  const label = bar.map(limit => barWords(limit, AGENT_NAMES[limit.agent.adapter].short, now, i18n.language, t)).join("\n");
  const stackLabel = t("limits.openStack", { title: t("panels:agentSettings.aiStack.title") });
  const read = readWords(limitsReadAt(agents), now, t);
  const status = refreshing ? t("limits.refreshing") : read;
  return <>
    <Button ref={trigger} variant="ghost" size="bar" data-limits-trigger
      style={{ "--limits-ring-count": bar.length } as CSSProperties}
      aria-haspopup="dialog" aria-expanded={open} aria-label={label} title={label} onClick={() => setOpen(value => !value)}
      className={cn("relative w-auto min-w-0 gap-1.5 px-1.5 narrow:w-auto narrow:min-w-9", stopped && "pr-2.5")}>
      {/* Words end flush with their box, while a mark or a ring has air inside its own: a button ending in the time keeps
          a wider right edge, so the time does not sit against it. */}
      {bar.map(limit => <BarAgent key={limit.agent.adapter} limit={limit} />)}
      {stoppedLabel && <span data-limits-stopped className="shrink-0 whitespace-nowrap text-sm text-error">{stoppedLabel}</span>}
      {/* Every wording is measured in the bar's own lettering, so the header can pick the fullest one that fits it. */}
      {stoppedLabels && <span aria-hidden="true" className="pointer-events-none invisible absolute top-0 start-0 h-0 overflow-clip whitespace-nowrap text-sm">
        {STOPPED_FORMS.map(form => <span key={form} ref={probes[form]} className="inline-block whitespace-nowrap">{stoppedLabels[form]}</span>)}
      </span>}
    </Button>
    {/* The heading's line is as high as its button, so the box is shorter over it: the title stands as far from the top
        edge as from the side. The button's box is wider than its mark, so it is pulled out to end the mark where the
        percents under it end (a phone's sheet closes with × beside it, and keeps it in). */}
    {open && <Popup open onOpenChange={setOpen} label={t("limits.title")} align="end" className="w-lg p-4 pt-3" anchorRef={trigger}
      heading={<span className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-2 narrow:grid-cols-[minmax(0,1fr)_auto] narrow:gap-y-0.5 narrow:py-1.5">
        <span>{t("limits.title")}</span>
        <span aria-live="polite"
          className="text-right text-xs font-normal text-muted empty:sr-only narrow:col-start-1 narrow:row-start-2 narrow:text-left">{status}</span>
        <span className={cn("col-start-3 row-start-1 flex items-center narrow:col-start-2 narrow:row-span-2", HEAD_MARK_GAP)}>
          <Button variant="ghost" size="icon" data-limits-refresh aria-label={t("limits.refresh")} title={t("limits.refresh")}
            disabled={refreshing} onClick={() => void refresh().catch(error =>
              notify.failure(error, { about: "limits", text: t("limits.refreshFailed"), from: trigger.current }))} className={cn(HEAD_MARK, "text-muted hover:text-ink")}>
            <Icon name="reload" className={cn("size-3.5", refreshing && "animate-spin")} /></Button>
          {/* The order that decides the agent the bar shows is set in the settings: the gear opens them onto it. */}
          <Button variant="ghost" size="icon" data-limits-settings aria-label={stackLabel} title={stackLabel}
            onClick={() => { setOpen(false); openSettings("models", "tasksAi"); }} className={cn(HEAD_MARK, "-mr-2 text-muted hover:text-ink narrow:mr-1")}>
            <Icon name="settings" className="size-3.5" /></Button>
        </span></span>}>
      <div data-limits-menu lang={i18n.language}>
        <div aria-hidden className={cn(LIMIT_COLUMNS, "pb-2 text-xs text-soft narrow:hidden")}>
          <span className="pl-2">{t("limits.columns.window")}</span>
          <span>{t("limits.columns.usage")}</span>
          <span className="text-right">{t("limits.columns.reset")}</span>
        </div>
        {agents.map(agent => <AgentBlock key={agent.adapter} agent={agent} now={now}
          shown={agent.adapter === shown.agent.adapter ? shownWindow : null} />)}
      </div>
    </Popup>}
  </>;
}
