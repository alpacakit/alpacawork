import { useLayoutEffect, useRef, useState } from "react";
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
import { barLimit, barLimits, type BarLimit, besideModelWindow, limitsReadAt, limitTone, readWords, resetWords, staleWords, stoppedWords, windowLabel } from "@/domain/limits";
import { HEADER_STOPPED_FORMS, type HeaderPopupHandle, type HeaderStoppedForm } from "./header-layout";
import { AGENT_NAMES } from "@/domain/agent-names";
import { useNow } from "@/state/clock";
import { openSettings } from "@/state/dialog-store";
import { cn } from "@/lib/utils";
import { TONE_FILL, TONE_TEXT, UsageRing, percentText } from "@/components/ui/usage-ring";

/* Hallmark · component: plan limits in the bar · genre: modern-minimal · theme: the app's own tokens (working, warn, error, line) */

/** Shared bar-limits query and derived display state read by `ListHeader` (for layout) and `LimitsMenu`. */
export function useBarLimitsData() {
  const { t, i18n } = useTranslation("chrome");
  // The bar is drawn before the first index: the limits are read once it names the workspace.
  const root = useFrameSelector(data => data?.info.root ?? null);
  const limits = useQuery({ ...resources.agentLimits(root ?? ""), enabled: !!root });
  useNow();
  const now = Date.now();
  const data = limits.data ?? null;
  const agents = data?.agents ?? [];
  const shown = data ? barLimit(data, now) : null;
  const stopped = shown?.kind === "stopped" ? shown.window : null;
  const bar = data && shown ? (stopped ? [shown] : barLimits(data, now)) : [];
  const stoppedLabels = stopped
    ? Object.fromEntries(HEADER_STOPPED_FORMS.map(form =>
      [form, stoppedWords(stopped, now, i18n.language, t, form)])) as Record<HeaderStoppedForm, string>
    : null;
  return { data, agents, shown, bar, stopped, stoppedLabels, now };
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
 * marks say whose they are. While every agent is stopped, it shows only the one that works again first, with a reset
 * time beside the ring only when the header layout Owner (`stoppedForm`) grants surplus room; otherwise the full time
 * stays in `aria-label` and opens in the popup. Nothing shows until some agent's limits are known.
 */
export function LimitsMenu({ stoppedForm, maxRings, onPopupHandle }: {
  stoppedForm?: HeaderStoppedForm | null;
  maxRings?: 1 | 2;
  onPopupHandle?: (handle: HeaderPopupHandle | null) => void;
}) {
  const { t, i18n } = useTranslation("chrome");
  const { data, agents, shown, bar, stoppedLabels, now } = useBarLimitsData();
  // A refresh asks every agent again now: no model is called, so it costs no tokens, only a second or two.
  const { refresh, refreshing } = useRefreshAgentLimits();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLSpanElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!onPopupHandle) return;
    onPopupHandle({
      contains: (node) => {
        if (!node) return false;
        const dialog = menuRef.current?.closest('[role="dialog"]') ?? headingRef.current?.closest('[role="dialog"]');
        return Boolean(dialog?.contains(node) || menuRef.current?.contains(node) || headingRef.current?.contains(node));
      },
      actionFor: () => "limits",
      close: () => setOpen(false),
    });
    return () => onPopupHandle(null);
  }, [onPopupHandle]);

  if (!shown || !data) return null;
  const resolvedForm = stoppedForm === undefined ? "full" : stoppedForm;
  const stoppedLabel = stoppedLabels && resolvedForm ? stoppedLabels[resolvedForm] : null;
  const visibleBar = maxRings === 1 ? [shown] : maxRings === 2 ? bar.slice(0, 2) : bar;
  // The menu marks the window the bar's agent of now shows, so its figure is found there.
  const shownWindow = "window" in shown ? shown.window : null;
  const label = bar.map(limit => barWords(limit, AGENT_NAMES[limit.agent.adapter].short, now, i18n.language, t)).join("\n");
  const stackLabel = t("limits.openStack", { title: t("panels:agentSettings.aiStack.title") });
  const read = readWords(limitsReadAt(agents), now, t);
  const status = refreshing ? t("limits.refreshing") : read;
  return <>
    <Button ref={trigger} variant="ghost" size="bar" data-limits-trigger data-header-action="limits"
      data-limits-has-stopped={stoppedLabel ? "" : undefined}
      aria-haspopup="dialog" aria-expanded={open} aria-label={label} title={label} onClick={() => setOpen(value => !value)}
      className={cn("relative w-auto min-w-0 gap-1 px-1 narrow:w-auto narrow:min-w-9", stoppedLabel && "gap-1.5 pr-2.5")}>
      {/* Words end flush with their box, while a mark or a ring has air inside its own: a button ending in the time keeps
          a wider right edge, so the time does not sit against it. */}
      {visibleBar.map(limit => <BarAgent key={limit.agent.adapter} limit={limit} />)}
      {stoppedLabel && <span data-limits-stopped className="shrink-0 whitespace-nowrap text-sm text-error">{stoppedLabel}</span>}
    </Button>
    {/* The heading's line is as high as its button, so the box is shorter over it: the title stands as far from the top
        edge as from the side. The button's box is wider than its mark, so it is pulled out to end the mark where the
        percents under it end (a phone's sheet closes with × beside it, and keeps it in). */}
    {open && <Popup open onOpenChange={setOpen} label={t("limits.title")} align="end" className="w-lg p-4 pt-3" anchorRef={trigger}
      heading={<span ref={headingRef} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-2 narrow:grid-cols-[minmax(0,1fr)_auto] narrow:gap-y-0.5 narrow:py-1.5">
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
      <div ref={menuRef} data-limits-menu lang={i18n.language}>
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
